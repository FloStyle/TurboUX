//! Override verify (`verify` of `tux/commands/overrides.mjs`): prove that the edited source now
//! gives what the override records asked for, with no regression.
//!
//! 1. (A) capture the states of the records from a build WITH the records;
//! 2. (B) capture the same states, plus the regression states, from a build WITHOUT records
//!    (the edited source);
//! 3. A and B must be equal (geometry and pixels) on the affected states;
//! 4. B must be equal to the golden set on the other states;
//! 5. with `close`, the records are removed (revision + 1, journal line).
//!
//! The build and the records belong to other crates (the build tooling, the override list). This
//! module depends on two small traits, [`Builder`] and [`RecordSource`], so the real ones plug
//! in when their crates are merged; the tests use fakes.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use turboux_core::json::{to_text, JsonStyle};
use turboux_core::model::flow::{Flow, StatesFile};
use turboux_core::model::records::OverrideRecord;
use turboux_core::model::Document;
use turboux_core::storage::path::ProjectPath;
use turboux_core::storage::FolderStore;

use crate::error::{CaptureError, CaptureResult};
use crate::golden::capture::{capture, CaptureOptions, Source};
use crate::golden::compare::{compare_dirs, CompareOptions, CompareResult, CompareSummary};
use crate::golden::config::{load_states, resolve_config, select_states, State};
use crate::templates::serve_page;

/// Builds the pages of a verify.
pub trait Builder {
    /// The dev build of the project with NO override record (B: the edited source), with the
    /// golden set `golden` as the build reads it. Fails with a message.
    fn build_without_records(&self, project_dir: &Path, golden: &Path) -> Result<Vec<u8>, String>;
    /// The page B with `records` applied (A). The override CSS must win by construction over
    /// any page rule (defect 1 of `phase-contract.md` section 7). Fails with a message.
    fn with_records(
        &self,
        page_b: &[u8],
        project_dir: &Path,
        records: &[OverrideRecord],
    ) -> Result<Vec<u8>, String>;
}

/// Reads and closes override records.
pub trait RecordSource {
    /// The valid records of the project and the revision of the list.
    fn records(&self, project_dir: &Path) -> Result<(Vec<OverrideRecord>, u64), String>;
    /// Removes the records `ids` when the list is still at `expected_revision`; returns the new
    /// revision. Fails on a revision conflict or a write error.
    fn close(
        &self,
        project_dir: &Path,
        ids: &[String],
        expected_revision: u64,
    ) -> Result<u64, String>;
}

/// Options of [`verify`].
#[derive(Clone, Debug)]
pub struct VerifyOptions {
    /// Project folder.
    pub project_dir: PathBuf,
    /// Record IDs.
    pub records: Vec<String>,
    /// Golden folder (default `<project>/golden`).
    pub golden: Option<PathBuf>,
    /// `all`, `none`, or a list of state IDs and prefixes.
    pub regression: String,
    /// Output folder (default `<project>/.turboux/verify/<ids>`).
    pub out: Option<PathBuf>,
    /// Remove the records when the verify passes.
    pub close: bool,
    /// HTTP ports.
    pub http_ports: Vec<u16>,
    /// `DevTools` port.
    pub cdp_port: u16,
    /// Browser executable.
    pub executable: Option<PathBuf>,
}

/// One failing state of `verify.json`.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Detail {
    /// State ID.
    pub id: String,
    /// Notes.
    pub notes: Vec<String>,
    /// Different pixels, or null.
    pub pixels: Option<u64>,
    /// The first 8 geometry differences as text.
    pub diffs: Vec<String>,
}

/// Summary of the regression part: empty (`{ states: 0, ok: 0 }`) when no state is checked.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum RegressionSummary {
    /// No regression state.
    Empty {
        /// 0.
        states: u32,
        /// 0.
        ok: u32,
    },
    /// The compare summary.
    Full(CompareSummary),
}

/// `verify.json` (key order of the reference).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct VerifyReport {
    /// 1.
    pub version: u32,
    /// Pass.
    pub ok: bool,
    /// Record IDs.
    pub records: Vec<String>,
    /// Affected states.
    pub affected: Vec<String>,
    /// Count of regression states.
    pub others: usize,
    /// A against B.
    pub ab: CompareSummary,
    /// B against the golden set.
    pub regression: RegressionSummary,
    /// Failing affected states (40 at most).
    pub mismatches: Vec<Detail>,
    /// Failing regression states (40 at most).
    pub regressions: Vec<Detail>,
}

/// Result of [`verify`].
pub struct VerifyResult {
    /// The report written to `verify.json`.
    pub report: VerifyReport,
    /// Output folder.
    pub out: PathBuf,
    /// New revision when the records were closed.
    pub closed_revision: Option<u64>,
}

/// The golden state IDs (index order, with a geometry file) and a geometry reader.
struct Golden {
    dir: PathBuf,
    ids: Vec<String>,
    cache: HashMap<String, Value>,
}

impl Golden {
    fn open(dir: &Path) -> CaptureResult<Golden> {
        let (idx, _) = crate::golden::compare::list_states(dir)?;
        let idx = idx
            .ok_or_else(|| CaptureError::Invalid(format!("no index.json in {}", dir.display())))?;
        let ids = idx
            .get("states")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|s| s.get("id").and_then(Value::as_str))
                    .filter(|id| dir.join(format!("{id}.geom.json")).is_file())
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        Ok(Golden {
            dir: dir.to_path_buf(),
            ids,
            cache: HashMap::new(),
        })
    }

    fn has_target(&mut self, id: &str, target: &str) -> CaptureResult<bool> {
        if !self.cache.contains_key(id) {
            let p = self.dir.join(format!("{id}.geom.json"));
            let len = std::fs::metadata(&p)
                .map_err(|e| CaptureError::io("read", &p, e))?
                .len();
            if len > crate::golden::compare::MAX_GEOMETRY_FILE {
                return Err(CaptureError::Limit(format!("{} is too large", p.display())));
            }
            let v: Value = serde_json::from_slice(
                &std::fs::read(&p).map_err(|e| CaptureError::io("read", &p, e))?,
            )
            .map_err(|e| CaptureError::Invalid(format!("{}: {e}", p.display())))?;
            self.cache.insert(id.to_owned(), v);
        }
        Ok(self
            .cache
            .get(id)
            .and_then(|g| g.get("elements"))
            .and_then(Value::as_array)
            .is_some_and(|els| {
                els.iter()
                    .any(|e| e.get("id").and_then(Value::as_str) == Some(target))
            }))
    }
}

/// state ID -> screen ID: `flow.json` `screens[].states` first, then `states.json` `screen`.
pub fn state_screen_map(project_dir: &Path) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(flow) = std::fs::read(project_dir.join("flow.json"))
        .ok()
        .and_then(|b| Document::<Flow>::load(&b).ok())
    {
        for sc in &flow.value.screens {
            for id in sc.states.as_deref().unwrap_or(&[]) {
                out.entry(id.as_str().to_owned())
                    .or_insert_with(|| sc.id.as_str().to_owned());
            }
        }
    }
    if let Some(st) = std::fs::read(project_dir.join("states.json"))
        .ok()
        .and_then(|b| Document::<StatesFile>::load(&b).ok())
    {
        for s in &st.value.states {
            if let Some(screen) = &s.screen {
                out.entry(s.id.as_str().to_owned())
                    .or_insert_with(|| screen.as_str().to_owned());
            }
        }
    }
    out
}

/// States that a record changes: its state; else the states of its screen AND every state whose
/// geometry has the target ID (a shared tab row, for example).
fn affected_states(
    rec: &OverrideRecord,
    golden: &mut Golden,
    state_screen: &HashMap<String, String>,
) -> CaptureResult<Vec<String>> {
    if let Some(s) = &rec.state {
        return Ok(vec![s.as_str().to_owned()]);
    }
    let mut out: Vec<String> = Vec::new();
    if let Some(screen) = &rec.screen {
        out.extend(
            golden
                .ids
                .iter()
                .filter(|s| state_screen.get(*s).map(String::as_str) == Some(screen.as_str()))
                .cloned(),
        );
    }
    if let Some(t) = &rec.target.id {
        for s in golden.ids.clone() {
            if golden.has_target(&s, t.as_str())? && !out.contains(&s) {
                out.push(s);
            }
        }
    }
    Ok(out)
}

/// Copies a subset of a golden folder, so a compare sees the same state list on both sides.
fn subset_golden(src: &Path, ids: &[String], out: &Path) -> CaptureResult<()> {
    match std::fs::remove_dir_all(out) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(CaptureError::io("remove", out, e)),
    }
    std::fs::create_dir_all(out).map_err(|e| CaptureError::io("create folder", out, e))?;
    let (idx, _) = crate::golden::compare::list_states(src)?;
    let mut idx = idx.unwrap_or_else(|| serde_json::json!({ "states": [] }));
    if let Some(states) = idx.get_mut("states").and_then(Value::as_array_mut) {
        states.retain(|s| {
            s.get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| ids.iter().any(|x| x == id))
        });
    }
    let p = out.join("index.json");
    std::fs::write(&p, idx.to_string()).map_err(|e| CaptureError::io("write", &p, e))?;
    for id in ids {
        for ext in [".geom.json", ".png"] {
            let f = src.join(format!("{id}{ext}"));
            if f.is_file() {
                let to = out.join(format!("{id}{ext}"));
                std::fs::copy(&f, &to).map_err(|e| CaptureError::io("copy", &f, e))?;
            }
        }
    }
    Ok(())
}

fn details(r: &CompareResult) -> Vec<Detail> {
    r.results
        .iter()
        .filter(|x| !x.ok)
        .take(40)
        .map(|x| Detail {
            id: x.id.clone(),
            notes: x.notes.clone(),
            pixels: x.pixels.as_ref().map(|p| p.different),
            diffs: x
                .geometry
                .as_ref()
                .map(|g| {
                    g.diffs
                        .iter()
                        .take(8)
                        .map(|d| diff_line(d, None))
                        .map(|s| s.chars().take(300).collect())
                        .collect()
                })
                .unwrap_or_default(),
        })
        .collect()
}

fn diff_line(d: &crate::golden::compare::GeomDiff, id: Option<&str>) -> String {
    let js = |v: &Option<Value>| {
        v.as_ref()
            .map_or_else(|| "undefined".to_owned(), crate::golden::compare::js_text)
    };
    let path = d
        .path
        .as_ref()
        .map(|p| p.as_str().map_or_else(|| p.to_string(), str::to_owned))
        .unwrap_or_default();
    format!(
        "{}{} {}{}: {} -> {}",
        d.kind,
        d.prop.as_ref().map(|p| format!(" {p}")).unwrap_or_default(),
        path,
        id.map(|i| format!(" ({i})")).unwrap_or_default(),
        js(&d.a),
        js(&d.b)
    )
}

/// Runs a verify. `log` gets the lines of the reference. Fails when a record is missing, no
/// golden set or no affected state exists, the build fails, or the browser cannot start; a
/// failed check is `report.ok == false`.
pub async fn verify(
    opts: &VerifyOptions,
    builder: &dyn Builder,
    source: &dyn RecordSource,
    log: &mut dyn FnMut(&str),
) -> CaptureResult<VerifyResult> {
    let ids = &opts.records;
    if ids.is_empty() {
        return Err(CaptureError::Invalid(
            "--records <id,id> is required".to_owned(),
        ));
    }
    let pdir = &opts.project_dir;
    let (all_records, revision) = source.records(pdir).map_err(CaptureError::Invalid)?;
    let missing: Vec<&str> = ids
        .iter()
        .filter(|id| !all_records.iter().any(|r| r.id.as_str() == id.as_str()))
        .map(String::as_str)
        .collect();
    if !missing.is_empty() {
        return Err(CaptureError::Invalid(format!(
            "no valid record {} in overrides.json",
            missing.join(", ")
        )));
    }
    let recs: Vec<OverrideRecord> = ids
        .iter()
        .filter_map(|id| {
            all_records
                .iter()
                .find(|r| r.id.as_str() == id.as_str())
                .cloned()
        })
        .collect();
    let gdir = opts.golden.clone().unwrap_or_else(|| pdir.join("golden"));
    if !gdir.join("index.json").is_file() {
        return Err(CaptureError::Invalid(format!(
            "no golden set in {}",
            gdir.display()
        )));
    }
    let mut golden = Golden::open(&gdir)?;
    let state_screen = state_screen_map(pdir);
    let mut affected: Vec<String> = Vec::new();
    for r in &recs {
        for s in affected_states(r, &mut golden, &state_screen)? {
            if !affected.contains(&s) {
                affected.push(s);
            }
        }
    }
    if affected.is_empty() {
        return Err(CaptureError::Invalid(
            "no golden state shows the records".to_owned(),
        ));
    }
    let mut flags = crate::cli::args::Flags::default();
    flags.0.insert(
        "project".to_owned(),
        crate::cli::args::FlagValue::Str(pdir.display().to_string()),
    );
    let cfg = resolve_config(&flags, pdir)?;
    let all = load_states(cfg.states_file.as_deref())?;
    let reg_list: Vec<State> = match opts.regression.as_str() {
        "none" => Vec::new(),
        "all" => all.clone(),
        other => select_states(&all, &crate::cli::args::parse_list(other))?,
    };
    let others: Vec<String> = reg_list
        .iter()
        .map(|s| s.id.clone())
        .filter(|id| !affected.contains(id) && golden.ids.contains(id))
        .collect();
    let out = if let Some(o) = &opts.out {
        o.clone()
    } else {
        let store = FolderStore::open(pdir)?;
        let name: String = ids.join("_").chars().take(60).collect();
        let rel = ProjectPath::join(&[".turboux", "verify", &name])?;
        // The check refuses a name or a link that leaves the project; the folder keeps the
        // path form of the project folder (no `\\?\` prefix in logs and reports).
        store.resolve(&rel)?;
        rel.segments().fold(pdir.clone(), |p, s| p.join(s))
    };
    match std::fs::remove_dir_all(&out) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(CaptureError::io("remove", &out, e)),
    }
    std::fs::create_dir_all(&out).map_err(|e| CaptureError::io("create folder", &out, e))?;
    let page_b = builder
        .build_without_records(pdir, &gdir)
        .map_err(|e| CaptureError::Invalid(format!("build: {e}")))?;
    let page_a = builder
        .with_records(&page_b, pdir, &recs)
        .map_err(|e| CaptureError::Invalid(format!("build with records: {e}")))?;
    let shown: Vec<&str> = affected.iter().take(6).map(String::as_str).collect();
    log(&format!(
        "verify {}: {} affected state(s) ({}{}), regression {} state(s)",
        ids.join(", "),
        affected.len(),
        shown.join(", "),
        if affected.len() > 6 { ", ..." } else { "" },
        others.len()
    ));
    let asset_dirs = read_asset_dirs(pdir);
    let states_of = |list: &[String]| -> Vec<State> {
        all.iter()
            .filter(|s| list.contains(&s.id))
            .cloned()
            .collect()
    };
    let t0 = std::time::Instant::now();
    let run_capture = |html: Vec<u8>, list: Vec<State>, dir: PathBuf| {
        let cfg = cfg.clone();
        let asset_dirs = asset_dirs.clone();
        async move {
            let srv = serve_page(pdir, html, &asset_dirs, &opts.http_ports, false).await?;
            let url = format!("{}index.html", srv.url());
            let r = capture(
                CaptureOptions {
                    cfg,
                    states: list,
                    src: Source::Url(url),
                    out_dir: dir,
                    http_ports: vec![0],
                    cdp_port: opts.cdp_port,
                    headless: true,
                    executable: opts.executable.clone(),
                    extra_args: Vec::new(),
                    id_maps: None,
                },
                &mut |_| {},
            )
            .await;
            srv.close().await;
            r
        }
    };
    let pass_a = run_capture(page_a, states_of(&affected), out.join("A")).await?;
    let mut b_list = affected.clone();
    b_list.extend(others.iter().cloned());
    let pass_b = run_capture(page_b, states_of(&b_list), out.join("B")).await?;
    let sum = |i: &turboux_core::model::capture::GoldenIndex| {
        i.summary.as_ref().map_or((0, 0), |s| (s.ok, s.states))
    };
    let (ao, at) = sum(&pass_a);
    let (bo, bt) = sum(&pass_b);
    log(&format!(
        "  captures: A {ao}/{at}, B {bo}/{bt} in {} s",
        (t0.elapsed().as_millis() as f64 / 1000.0).round()
    ));
    subset_golden(&out.join("B"), &affected, &out.join("B-affected"))?;
    let ab = compare_dirs(
        &out.join("A"),
        &out.join("B-affected"),
        &CompareOptions {
            report: Some(out.join("a-vs-b.html")),
            ..CompareOptions::default()
        },
        &mut |_| {},
    )?;
    let reg2 = if others.is_empty() {
        None
    } else {
        subset_golden(&gdir, &others, &out.join("golden-others"))?;
        subset_golden(&out.join("B"), &others, &out.join("B-others"))?;
        Some(compare_dirs(
            &out.join("golden-others"),
            &out.join("B-others"),
            &CompareOptions {
                report: Some(out.join("regression.html")),
                ..CompareOptions::default()
            },
            &mut |_| {},
        )?)
    };
    let id_of_path = |state: &str, path: &str| -> Option<String> {
        let p = out.join("B").join(format!("{state}.geom.json"));
        let v: Value = serde_json::from_slice(&std::fs::read(p).ok()?).ok()?;
        v.get("elements")?
            .as_array()?
            .iter()
            .find(|e| e.get("path").and_then(Value::as_str) == Some(path))?
            .get("id")?
            .as_str()
            .map(str::to_owned)
    };
    let mut show = |r: &CompareResult, label: &str| {
        for x in r.results.iter().filter(|y| !y.ok) {
            let geo = x
                .geometry
                .as_ref()
                .filter(|g| !g.equal)
                .map(|g| format!(" geometry {} diff", g.count))
                .unwrap_or_default();
            let px = x
                .pixels
                .as_ref()
                .map(|p| format!(", pixels {}", p.different))
                .unwrap_or_default();
            log(&format!(
                "  {label} {}: {}{geo}{px}",
                x.id,
                x.notes.join("; ")
            ));
            for d in x
                .geometry
                .as_ref()
                .map(|g| g.diffs.iter().take(8).collect::<Vec<_>>())
                .unwrap_or_default()
            {
                let id = d
                    .path
                    .as_ref()
                    .and_then(Value::as_str)
                    .and_then(|p| id_of_path(&x.id, p));
                log(&format!("      {}", diff_line(d, id.as_deref())));
            }
        }
    };
    show(&ab, "A != B");
    if let Some(r) = &reg2 {
        show(r, "REGRESSION");
    }
    let ok = ab.ok && reg2.as_ref().is_none_or(|r| r.ok);
    let report = VerifyReport {
        version: 1,
        ok,
        records: ids.clone(),
        affected: affected.clone(),
        others: others.len(),
        ab: ab.summary.clone(),
        regression: reg2
            .as_ref()
            .map_or(RegressionSummary::Empty { states: 0, ok: 0 }, |r| {
                RegressionSummary::Full(r.summary.clone())
            }),
        mismatches: details(&ab),
        regressions: reg2.as_ref().map(details).unwrap_or_default(),
    };
    let vj = out.join("verify.json");
    std::fs::write(&vj, to_text(&report, JsonStyle::CONTRACT)?)
        .map_err(|e| CaptureError::io("write", &vj, e))?;
    let (rs, ro) = reg2
        .as_ref()
        .map_or((0, 0), |r| (r.summary.states, r.summary.ok));
    log(&format!(
        "{}: A = B on {}/{} affected state(s); {ro}/{rs} other state(s) equal to the golden set. Reports: {}{}",
        if ok { "PASS" } else { "FAIL" },
        ab.summary.ok,
        ab.summary.states,
        out.join("a-vs-b.html").display(),
        if others.is_empty() { String::new() } else { format!(", {}", out.join("regression.html").display()) }
    ));
    let mut closed_revision = None;
    if ok && opts.close {
        let rev = source
            .close(pdir, ids, revision)
            .map_err(CaptureError::Invalid)?;
        log(&format!(
            "closed: {} record(s) removed, overrides revision {rev}",
            ids.len()
        ));
        closed_revision = Some(rev);
    }
    Ok(VerifyResult {
        report,
        out,
        closed_revision,
    })
}

fn read_asset_dirs(pdir: &Path) -> Vec<String> {
    std::fs::read(pdir.join("project.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| {
            v.get("assetDirs").and_then(Value::as_array).map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
        })
        .unwrap_or_default()
}

/// [`RecordSource`] on `overrides.json` through the core storage: typed read, revision-checked
/// write with a journal line (`writeRevisioned` of the reference).
pub struct CoreRecordSource;

impl RecordSource for CoreRecordSource {
    fn records(&self, project_dir: &Path) -> Result<(Vec<OverrideRecord>, u64), String> {
        let store = FolderStore::open(project_dir).map_err(|e| e.to_string())?;
        let file =
            ProjectPath::new(turboux_core::storage::files::OVERRIDES).map_err(|e| e.to_string())?;
        let doc =
            turboux_core::storage::read_document::<turboux_core::model::records::OverridesFile>(
                &store, &file,
            )
            .map_err(|e| e.to_string())?;
        Ok(doc.map_or((Vec::new(), 0), |d| {
            (d.value.records, d.value.revision.get())
        }))
    }

    fn close(
        &self,
        project_dir: &Path,
        ids: &[String],
        expected_revision: u64,
    ) -> Result<u64, String> {
        use turboux_core::model::records::OverridesFile;
        let store = FolderStore::open(project_dir).map_err(|e| e.to_string())?;
        let file =
            ProjectPath::new(turboux_core::storage::files::OVERRIDES).map_err(|e| e.to_string())?;
        let expected =
            turboux_core::ids::Revision::new(expected_revision).map_err(|e| e.to_string())?;
        let req = turboux_core::storage::UpdateRequest {
            expected: Some(expected),
            actor: "turboux overrides verify",
            op: "overrides.close",
            style: JsonStyle::TOOL,
            max_bytes: turboux_core::validate::MAX_SERVICE_FILE,
        };
        let summary = format!("verified and removed {}", ids.join(", "));
        let out = turboux_core::storage::update_document::<OverridesFile>(
            &store,
            &file,
            &req,
            &|| OverridesFile {
                format: None,
                version: 1,
                revision: turboux_core::ids::Revision::default(),
                records: Vec::new(),
            },
            &mut |doc: &mut OverridesFile| {
                doc.records
                    .retain(|r| !ids.iter().any(|id| id == r.id.as_str()));
                Ok(summary.clone())
            },
        )
        .map_err(|e| e.to_string())?;
        Ok(out.revision.get())
    }
}

/// [`Builder`] from two page files built elsewhere (`--page-b`, `--page-a`), until the build
/// crate is merged. It does no build: it reads the files.
pub struct PageFiles {
    /// The page with no record.
    pub page_b: PathBuf,
    /// The page with the records applied.
    pub page_a: PathBuf,
}

impl Builder for PageFiles {
    fn build_without_records(
        &self,
        _project_dir: &Path,
        _golden: &Path,
    ) -> Result<Vec<u8>, String> {
        std::fs::read(&self.page_b).map_err(|e| format!("{}: {e}", self.page_b.display()))
    }
    fn with_records(
        &self,
        _page_b: &[u8],
        _project_dir: &Path,
        _records: &[OverrideRecord],
    ) -> Result<Vec<u8>, String> {
        std::fs::read(&self.page_a).map_err(|e| format!("{}: {e}", self.page_a.display()))
    }
}

/// [`Builder`] of the build crate: B is the dev build with no override (no overlay, as the
/// reference verify), A is B with the records in the page config and their override style
/// (`withRecords` of `tux/lib/override-source.mjs`): one cascade layer of important
/// declarations, so the override CSS wins by construction.
pub struct BuildCrate;

impl Builder for BuildCrate {
    fn build_without_records(&self, project_dir: &Path, golden: &Path) -> Result<Vec<u8>, String> {
        let project = turboux_build::load_project(project_dir).map_err(|e| e.to_string())?;
        let runtime = turboux_build::Runtime::embedded();
        let mut opts = turboux_build::BuildOptions::new(turboux_build::Mode::Dev, &runtime);
        opts.overlay = false;
        opts.overrides = false;
        opts.golden = Some(golden.to_path_buf());
        Ok(turboux_build::build_html(&project, &opts)
            .map_err(|e| e.to_string())?
            .html)
    }

    fn with_records(
        &self,
        page_b: &[u8],
        project_dir: &Path,
        records: &[OverrideRecord],
    ) -> Result<Vec<u8>, String> {
        use turboux_build::js::{self, JsObject, JsValue};
        const OPEN: &[u8] = b"<script id=\"tux-config\">window.__TUX__ = ";
        const CLOSE: &[u8] = b";</script>";
        let find = |hay: &[u8], needle: &[u8], from: usize| {
            hay.get(from..)
                .and_then(|h| h.windows(needle.len()).position(|w| w == needle))
                .map(|i| i + from)
        };
        let start = find(page_b, OPEN, 0)
            .ok_or("the build has no tux-config script: cannot add the records")?;
        let body = start + OPEN.len();
        let end = find(page_b, CLOSE, body)
            .ok_or("the build has no tux-config script: cannot add the records")?;
        let cfg_bytes = page_b.get(body..end).ok_or("tux-config")?;
        let JsValue::Obj(mut cfg) =
            js::parse(cfg_bytes, 64 << 20, "tux-config").map_err(|e| e.to_string())?
        else {
            return Err("tux-config is not an object".to_owned());
        };
        let mut tree = Vec::with_capacity(records.len());
        for r in records {
            tree.push(js::from_core(
                &turboux_core::json::to_tree(r).map_err(|e| e.to_string())?,
            ));
        }
        let mut doc = JsObject::new();
        doc.push("version", 1.0.into());
        doc.push("revision", 0.0.into());
        doc.push("records", JsValue::Arr(tree));
        cfg.set("overrides", JsValue::Obj(doc));
        let project = turboux_build::load_project(project_dir).map_err(|e| e.to_string())?;
        let side = turboux_build::project::load_side_data(&project).map_err(|e| e.to_string())?;
        let css = turboux_build::config::overrides_css(records, &side.ids, &project.stage_selector);
        let mut out = Vec::with_capacity(page_b.len() + css.len() + 4096);
        out.extend_from_slice(page_b.get(..start).unwrap_or(&[]));
        out.extend_from_slice(OPEN);
        out.extend_from_slice(turboux_build::build::json_for_script(&JsValue::Obj(cfg)).as_bytes());
        out.extend_from_slice(CLOSE);
        if !css.is_empty() {
            out.extend_from_slice(b"<style id=\"tux-overrides\">");
            // A `<` can come only from the stage selector of the manifest: the CSS escape keeps
            // the style element closed (the rule of the build).
            out.extend_from_slice(css.replace('<', r"\3c ").as_bytes());
            out.extend_from_slice(b"</style>");
        }
        out.extend_from_slice(page_b.get(end + CLOSE.len()..).unwrap_or(&[]));
        Ok(out)
    }
}
