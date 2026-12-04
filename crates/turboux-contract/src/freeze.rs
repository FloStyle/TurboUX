//! Frozen contracts on disk (`commands/freeze.mjs` of the reference): a numbered revision per
//! screen (`screens/<screen>/rev-<N>/` with `contract.json`, `pack.md`, one PNG per state and
//! `diff.md`), `latest.json`, the diff between two revisions and the list.
//!
//! A revision is never changed after its creation. A freeze with no change since the last
//! revision writes nothing (except the measured intents of `screen.json`, as the reference).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use turboux_core::ids::Revision;
use turboux_core::json::{Json, JsonStyle};
use turboux_core::model::flow::StatesFile;
use turboux_core::storage::{Change as StoreChange, ProjectPath, ProjectStore, UpdateRequest};
use turboux_core::validate::{MAX_AUTHORED_FILE, MAX_SERVICE_FILE, MAX_TOOL_FILE};

use crate::contract::{
    self, build_contract, contract_bindings, contract_spec, diff_contracts, diff_markdown,
    element_tokens, lint_counts, measure_intents, merge_spec, pack_markdown, states_of_screen,
    BuildInput, Change, PackInput, SPEC_FILE,
};
use crate::jsonv::{self, get_list, truthy, Obj};
use crate::project::{
    build_asset_index, elements_for_screen, load_id_maps, provenance_rules, Golden, Project,
};
use crate::{unreal, Error, Result};

/// Source of the lint findings of a freeze (`lintProject` of the reference).
///
/// The lint engine is another crate of the workspace; the `turboux` binary passes it here.
pub trait LintSource {
    /// Every finding of the project lint over a golden folder, as the JSON records of the
    /// lint report (`rule`, `severity`, `state`, `message`, ...).
    fn findings(&self, project: &Project, golden: &Golden) -> Result<Vec<Json>>;
}

/// No lint engine: no finding.
pub struct NoLint;

impl LintSource for NoLint {
    fn findings(&self, _: &Project, _: &Golden) -> Result<Vec<Json>> {
        Ok(Vec::new())
    }
}

/// The findings of a lint report file (`tux lint --json <file>`).
pub struct LintReport(pub PathBuf);

impl LintSource for LintReport {
    fn findings(&self, _: &Project, _: &Golden) -> Result<Vec<Json>> {
        let doc = read_outside(&self.0, MAX_TOOL_FILE)?;
        Ok(match &doc {
            Json::Array(a) => a.clone(),
            other => get_list(other, "findings").to_vec(),
        })
    }
}

/// Reads and parses a JSON file named on the command line (read only, size bounded).
pub fn read_outside(path: &Path, limit: usize) -> Result<Json> {
    use std::io::Read;
    let file = std::fs::File::open(path).map_err(|e| Error::io("read", path, e))?;
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| Error::io("read", path, e))?;
    if bytes.len() > limit {
        return Err(Error::fail(format!(
            "{} exceeds {limit} bytes",
            path.display()
        )));
    }
    let name = path
        .file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned());
    jsonv::parse(&bytes, limit, &name)
}

fn screen_rel(screen: &str) -> String {
    format!("screens/{screen}")
}

/// Revisions of a screen on disk, ascending (`rev-<N>` folders).
pub fn revisions(project: &Project, screen: &str) -> Result<Vec<u64>> {
    let mut out: Vec<u64> = project
        .dirs(&screen_rel(screen))?
        .iter()
        .filter_map(|n| {
            let d = n.strip_prefix("rev-")?;
            if d.is_empty() || d.len() > 15 || !d.bytes().all(|c| c.is_ascii_digit()) {
                return None;
            }
            d.parse().ok()
        })
        .collect();
    out.sort_unstable();
    Ok(out)
}

/// Reads `contract.json` of a revision.
pub fn load_rev(project: &Project, screen: &str, n: u64) -> Result<Json> {
    let rel = format!("{}/rev-{n}/contract.json", screen_rel(screen));
    project
        .read_json(&rel, MAX_TOOL_FILE)?
        .ok_or_else(|| Error::fail(format!("no contract {rel}")))
}

/// Options of [`freeze`].
pub struct FreezeOptions<'a> {
    /// Screen ID.
    pub screen: &'a str,
    /// The golden set with element IDs.
    pub golden: &'a Golden,
    /// Freeze note.
    pub note: Option<&'a str>,
    /// Do not write `screen.json`.
    pub dry_run: bool,
    /// Tool name and version.
    pub tool: &'a str,
    /// Freeze date (ISO).
    pub date: &'a str,
    /// Lint findings.
    pub lint: &'a dyn LintSource,
}

/// Result of a freeze.
#[derive(Debug)]
pub enum FreezeOutcome {
    /// Nothing changed since this revision: nothing written.
    Unchanged(u64),
    /// A new revision.
    Frozen {
        /// Project-relative folder of the revision.
        dir: String,
        /// The contract.
        contract: Json,
        /// Changes since the previous revision, when there is one.
        changes: Option<Vec<Change>>,
    },
}

/// Checks a screen ID of the command line (letters, digits, `.`, `_`, `-`).
pub fn screen_ok(screen: &str) -> bool {
    !screen.is_empty()
        && screen
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

/// Freezes the measured contract of one screen as a new revision.
///
/// `log` receives the lines of the reference. Fails when the screen has no ID map, no state
/// of the golden set shows it, a revision folder exists, or a write fails.
#[allow(clippy::too_many_lines)]
pub fn freeze(
    project: &Project,
    opts: &FreezeOptions<'_>,
    log: &mut dyn FnMut(&str),
) -> Result<FreezeOutcome> {
    let screen = opts.screen;
    let golden = opts.golden;
    let maps = load_id_maps(project)?;
    if !maps.iter().any(|m| m.screen == screen && !m.shared) {
        let list: Vec<&str> = maps
            .iter()
            .filter(|m| !m.shared)
            .map(|m| m.screen.as_str())
            .collect();
        return Err(Error::fail(format!(
            "no ID map for screen \"{screen}\" (screens: {})",
            list.join(", ")
        )));
    }
    let state_ids = states_of_screen(golden, screen)?;
    if state_ids.is_empty() {
        return Err(Error::fail(format!(
            "no state of {} shows screen \"{screen}\" (geometry idScreens). Was the golden set captured with the ID maps?",
            golden.dir.display()
        )));
    }
    let titles = state_titles(project);
    let all_findings = opts.lint.findings(project, golden)?;
    let in_screen: HashSet<&str> = state_ids.iter().map(String::as_str).collect();
    let findings: Vec<Json> = all_findings
        .into_iter()
        .filter(|x| {
            x.get("state")
                .filter(|v| truthy(Some(v)))
                .is_some_and(|v| in_screen.contains(jsonv::js_string(Some(v)).as_str()))
        })
        .collect();
    let counts = lint_counts(&findings);
    let revs = revisions(project, screen)?;
    let prev_n = revs.last().copied().unwrap_or(0);
    let asset_index = build_asset_index(project)?;
    let provenance = project
        .read_json(project.provenance_file(), MAX_AUTHORED_FILE)
        .ok()
        .flatten();
    let rules = provenance_rules(provenance.as_ref());
    let mut c = build_contract(&BuildInput {
        screen,
        maps: &maps,
        golden,
        state_ids: &state_ids,
        state_titles: &titles,
        provenance: &rules,
        asset_index: &asset_index,
        lint_counts: &counts,
        revision: prev_n + 1,
        date: opts.date,
        tool: opts.tool,
    })?;
    let set = |c: &mut Json, k: &str, v: Json| {
        if let Some(m) = c.as_object_mut() {
            m.insert(k.into(), v);
        }
    };
    if let Some(note) = opts.note {
        set(&mut c, "note", jsonv::s(note));
    }
    let spec = spec_for(
        project,
        screen,
        golden,
        &state_ids,
        &asset_index,
        opts.dry_run,
        log,
    )?;
    set(&mut c, "version", Json::from(2u64));
    set(&mut c, "spec", contract_spec(&spec));
    let bindings = project.read_json("bindings/unreal.json", MAX_SERVICE_FILE * 4)?;
    let resolved = match &bindings {
        None => None,
        Some(b) => match unreal::load_index(project) {
            Ok(index) => Some(unreal::resolve_bindings(
                project,
                index.as_ref(),
                Some(b),
                None,
            )),
            Err(e) => {
                log(&format!("  warning: bindings not resolved: {e}"));
                None
            }
        },
    };
    let section = contract_bindings(&c, resolved.as_ref(), bindings.as_ref());
    set(&mut c, "bindings", section.unwrap_or(Json::Null));
    let registry = project.read_json_quiet("tokens/tokens.json");
    let tokens = element_tokens(&c, registry.as_ref());
    set(&mut c, "tokens", tokens.unwrap_or(Json::Null));
    let mut prev = None;
    let mut changes = None;
    if prev_n > 0 {
        let p = load_rev(project, screen, prev_n)?;
        let list = diff_contracts(&p, &c);
        if list.is_empty() {
            log(&format!(
                "nothing changed since rev-{prev_n}: no new revision"
            ));
            return Ok(FreezeOutcome::Unchanged(prev_n));
        }
        prev = Some(p);
        changes = Some(list);
    }
    let rev = prev_n + 1;
    let dir = format!("{}/rev-{rev}", screen_rel(screen));
    let dir_path = ProjectPath::new(&dir)?;
    if project.store.resolve(&dir_path)?.exists() {
        return Err(Error::fail(format!(
            "{} exists: a revision is never changed",
            project.store.resolve(&dir_path)?.display()
        )));
    }
    for st in &state_ids {
        if let Some(png) = golden.png(st)? {
            write_file(project, &format!("{dir}/{st}.png"), &png)?;
        }
    }
    write_file(
        project,
        &format!("{dir}/contract.json"),
        jsonv::ascii_json(&c, 1).as_bytes(),
    )?;
    let ids: HashSet<String> = elements_for_screen(&maps, screen)
        .into_iter()
        .filter(|e| !e.shared)
        .map(|e| e.id)
        .collect();
    let prefix = format!("{screen}.");
    let feedback: Vec<Json> = read_feedback(project)?
        .into_iter()
        .filter(|x| {
            let id = jsonv::js_string(x.get("elementId"));
            jsonv::get_str(x, "status") == Some("open")
                && (ids.contains(&id) || id.starts_with(&prefix))
        })
        .collect();
    if let (Some(list), Some(p)) = (&changes, &prev) {
        write_file(
            project,
            &format!("{dir}/diff.md"),
            diff_markdown(list, p, &c).as_bytes(),
        )?;
    }
    let pack = pack_markdown(
        &c,
        &PackInput {
            findings: &findings,
            feedback: &feedback,
            diff: changes.as_ref().map(Vec::len),
            project_title: project.title(),
        },
    );
    write_file(project, &format!("{dir}/pack.md"), pack.as_bytes())?;
    let latest = Obj::new()
        .set("screen", jsonv::s(screen))
        .set("revision", Json::from(rev))
        .set("date", jsonv::s(opts.date))
        .set("path", jsonv::s(&format!("rev-{rev}")))
        .build();
    write_file(
        project,
        &format!("{}/latest.json", screen_rel(screen)),
        jsonv::ascii_json(&latest, 1).as_bytes(),
    )?;
    let abs_dir = project
        .dir
        .join(dir.replace('/', std::path::MAIN_SEPARATOR_STR));
    log(&freeze_line(
        screen,
        rev,
        &state_ids,
        &c,
        &counts,
        changes.as_ref(),
        prev_n,
        &abs_dir,
    ));
    Ok(FreezeOutcome::Frozen {
        dir,
        contract: c,
        changes,
    })
}

#[allow(clippy::too_many_arguments)]
fn freeze_line(
    screen: &str,
    rev: u64,
    state_ids: &[String],
    c: &Json,
    counts: &[(String, u64)],
    changes: Option<&Vec<Change>>,
    prev_n: u64,
    dir: &Path,
) -> String {
    let intents = c.get("spec").map_or(0, |s| get_list(s, "intents").len());
    let bindings = c.get("bindings").filter(|v| truthy(Some(v))).map_or_else(
        || "no bindings".to_owned(),
        |b| {
            format!(
                "{} bound",
                jsonv::js_string(b.get("coverage").and_then(|x| x.get("bound")))
            )
        },
    );
    let tokens = c.get("tokens").filter(|v| truthy(Some(v))).map_or_else(
        || "-".to_owned(),
        |t| {
            format!(
                "{} on / {} off",
                jsonv::js_string(t.get("onToken")),
                jsonv::js_string(t.get("offToken"))
            )
        },
    );
    let lint: turboux_core::json::ObjectMap = counts
        .iter()
        .map(|(k, v)| (k.as_str().into(), Json::from(*v)))
        .collect();
    let changed = changes.map_or_else(String::new, |l| {
        format!(", {} changes since rev-{prev_n}", l.len())
    });
    format!(
        "frozen {screen} rev-{rev}: {} states, {} element IDs, {} assets, {intents} intents, {bindings}, tokens {tokens}, lint {}{changed} -> {}",
        state_ids.len(),
        get_list(c, "elements").len(),
        get_list(c, "assets").len(),
        jsonv::compact(&Json::Object(lint)),
        dir.display()
    )
}

fn write_file(project: &Project, rel: &str, bytes: &[u8]) -> Result<()> {
    let path = ProjectPath::new(rel)?;
    project.store.write_blob(&path, bytes, MAX_TOOL_FILE)?;
    Ok(())
}

/// State titles of `states.json` (none when the file is missing or not valid).
pub fn state_titles(project: &Project) -> HashMap<String, String> {
    let Ok(Some(bytes)) = project.read(project.states_file(), MAX_AUTHORED_FILE) else {
        return HashMap::new();
    };
    let Ok(doc) =
        turboux_core::json::parse_typed::<StatesFile>(&bytes, MAX_AUTHORED_FILE, "states.json")
    else {
        return HashMap::new();
    };
    doc.states
        .into_iter()
        .map(|s| (s.id.to_string(), s.title.unwrap_or_default()))
        .collect()
}

/// Measured intents of the action bar merged with `screen.json`. The file is written (revision
/// + 1, journal line) only when its measured intents changed, so the authored fields are never
/// touched.
fn spec_for(
    project: &Project,
    screen: &str,
    golden: &Golden,
    state_ids: &[String],
    index: &crate::project::AssetIndex,
    dry: bool,
    log: &mut dyn FnMut(&str),
) -> Result<Json> {
    let rules = project.rules_dir();
    let nav = project.read_json(&format!("{rules}/navigation.json"), MAX_AUTHORED_FILE)?;
    // A translated state (second state of a rules/strings.json pair) shows the same prompts
    // with other labels: it would give a second intent for each action, so it is not measured.
    let translated: HashSet<String> = project
        .read_json(&format!("{rules}/strings.json"), MAX_AUTHORED_FILE)?
        .map(|doc| {
            get_list(&doc, "pairs")
                .iter()
                .filter_map(|p| p.as_array().and_then(|a| a.get(1)))
                .filter(|v| truthy(Some(v)))
                .map(|v| jsonv::js_string(Some(v)))
                .collect()
        })
        .unwrap_or_default();
    let measured = match &nav {
        Some(nav) => {
            let kept: Vec<String> = state_ids
                .iter()
                .filter(|s| !translated.contains(*s))
                .cloned()
                .collect();
            measure_intents(golden, &kept, nav, index)?
        }
        None => Vec::new(),
    };
    let rel = format!("{}/{SPEC_FILE}", screen_rel(screen));
    let cur = project.read_json(&rel, MAX_SERVICE_FILE)?;
    let merged = merge_spec(cur.as_ref(), &measured);
    let before = jsonv::compact(
        cur.as_ref()
            .and_then(|c| c.get("intents"))
            .filter(|v| truthy(Some(v)))
            .unwrap_or(&Json::Array(Vec::new())),
    );
    let after = jsonv::compact(merged.get("intents").unwrap_or(&Json::Null));
    if dry || before == after {
        return Ok(merged);
    }
    let expected = cur
        .as_ref()
        .and_then(|c| jsonv::integer(c.get("revision")))
        .unwrap_or(0.0);
    // Integer check above; a revision is a safe integer.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let expected = Revision::new(expected.max(0.0) as u64)?;
    let summary = format!("{screen}: {} measured intent(s)", measured.len());
    let path = ProjectPath::new(&rel)?;
    let doc = merged.clone();
    let outcome = project.store.update(
        &path,
        &UpdateRequest {
            expected: Some(expected),
            actor: "tux freeze",
            op: "spec.intents",
            style: JsonStyle::TOOL,
            max_bytes: MAX_SERVICE_FILE,
        },
        &mut |_| Ok(StoreChange::doc(doc.clone(), summary.clone())),
    )?;
    let revision = outcome.revision.get();
    log(&format!(
        "  {SPEC_FILE}: revision {revision}, {} intent(s) ({} measured)",
        get_list(&merged, "intents").len(),
        measured.len()
    ));
    let mut out = merged;
    if let Some(m) = out.as_object_mut() {
        m.insert("revision".into(), Json::from(revision));
    }
    Ok(out)
}

/// Every comment of the `feedback/*.json` files, with the author of the file as a fallback
/// (`readFeedback`). A broken file is skipped.
pub fn read_feedback(project: &Project) -> Result<Vec<Json>> {
    let mut out = Vec::new();
    for f in project.files("feedback")? {
        if !f.ends_with(".json") {
            continue;
        }
        let Some(doc) = project.read_json_quiet(&format!("feedback/{f}")) else {
            continue;
        };
        let file_author = doc.get("author").filter(|v| truthy(Some(v))).cloned();
        for c in get_list(&doc, "comments") {
            let author = c
                .get("author")
                .filter(|v| truthy(Some(v)))
                .cloned()
                .or_else(|| file_author.clone())
                .unwrap_or_else(|| jsonv::s("anonymous"));
            out.push(contract::spread(
                c,
                Some(&Obj::new().set("author", author).build()),
            ));
        }
    }
    Ok(out)
}

/// The diff page between two revisions (`tux freeze diff`). `from` defaults to the revision
/// before `to`; `to` defaults to the last one.
pub fn diff_revisions(
    project: &Project,
    screen: &str,
    from: Option<f64>,
    to: Option<f64>,
) -> Result<(Vec<Change>, String)> {
    let revs = revisions(project, screen)?;
    if revs.is_empty() {
        return Err(Error::fail(format!("no revision for {screen}")));
    }
    #[allow(clippy::cast_precision_loss)]
    let to = to.unwrap_or_else(|| revs.last().copied().unwrap_or(0) as f64);
    #[allow(clippy::cast_precision_loss)]
    let from = from.or_else(|| {
        revs.iter()
            .copied()
            .filter(|&n| (n as f64) < to)
            .next_back()
            .map(|n| n as f64)
    });
    let has = |v: f64| {
        revs.iter().any(|&n| {
            #[allow(clippy::cast_precision_loss)]
            let x = n as f64;
            x == v
        })
    };
    let need = || {
        let list: Vec<String> = revs.iter().map(u64::to_string).collect();
        Error::fail(format!("need two revisions (have: {})", list.join(", ")))
    };
    let Some(from) = from.filter(|f| *f != 0.0 && !f.is_nan()) else {
        return Err(need());
    };
    if !has(from) || !has(to) {
        return Err(need());
    }
    // Both values are revisions of the list above.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let (fa, tb) = (from as u64, to as u64);
    let a = load_rev(project, screen, fa)?;
    let b = load_rev(project, screen, tb)?;
    let changes = diff_contracts(&a, &b);
    let md = diff_markdown(&changes, &a, &b);
    Ok((changes, md))
}

/// The lines of `tux freeze list`.
pub fn list_lines(project: &Project) -> Result<Vec<String>> {
    let mut lines = Vec::new();
    let mut screens = Vec::new();
    for s in project.dirs("screens")? {
        if project
            .read(&format!("screens/{s}/latest.json"), MAX_AUTHORED_FILE)?
            .is_some()
        {
            screens.push(s);
        }
    }
    for s in &screens {
        let latest = project
            .read_json(&format!("screens/{s}/latest.json"), MAX_AUTHORED_FILE)?
            .unwrap_or(Json::Null);
        let rev = jsonv::integer(latest.get("revision"))
            .ok_or_else(|| Error::fail(format!("screens/{s}/latest.json: no revision")))?;
        // A checked integer revision.
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let c = load_rev(project, s, rev.max(0.0) as u64)?;
        let revs: Vec<String> = revisions(project, s)?.iter().map(u64::to_string).collect();
        lines.push(format!(
            "{} rev {} ({})  {}  {} states, {} IDs, {} assets",
            crate::js::pad_end(s, 20),
            jsonv::js_string(latest.get("revision")),
            revs.join(","),
            jsonv::js_string(latest.get("date")),
            get_list(&c, "states").len(),
            get_list(&c, "elements").len(),
            get_list(&c, "assets").len()
        ));
    }
    lines.push(format!("{} frozen screen(s)", screens.len()));
    Ok(lines)
}

/// The tool name of this port, written in the contracts.
pub fn tool_name() -> String {
    format!("turboux {}", env!("CARGO_PKG_VERSION"))
}

/// `contract.json` of the latest revision of a screen, or of revision `rev` (`loadContract` of
/// `commands/scene.mjs`).
pub fn load_contract(project: &Project, screen: &str, rev: Option<f64>) -> Result<Json> {
    let n = match rev {
        Some(n) => crate::js::num(n),
        None => {
            let latest = project
                .read_json(&format!("screens/{screen}/latest.json"), MAX_AUTHORED_FILE)?
                .ok_or_else(|| {
                    Error::fail(format!(
                        "no frozen contract for screen \"{screen}\" (run tux freeze)"
                    ))
                })?;
            jsonv::js_string(latest.get("revision"))
        }
    };
    let rel = format!("screens/{screen}/rev-{n}/contract.json");
    let missing = || {
        Error::fail(format!(
            "no contract {}",
            project
                .dir
                .join(rel.replace('/', std::path::MAIN_SEPARATOR_STR))
                .display()
        ))
    };
    match project.read_json(&rel, MAX_TOOL_FILE) {
        Ok(Some(c)) => Ok(c),
        Ok(None) => Err(missing()),
        Err(Error::Core(turboux_core::CoreError::PathRefused(_))) => Err(missing()),
        Err(e) => Err(e),
    }
}
