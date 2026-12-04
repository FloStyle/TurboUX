//! `tokens`: derive the token registry of a project from its sources.

use std::io::Write;
use std::process::ExitCode;

use turboux_core::json::{self, Json, JsonStyle};
use turboux_core::validate::MAX_SERVICE_FILE;

use super::{now, say, usage_fail, Args, CliError, CliResult};
use crate::golden::Golden;
use crate::js::{self, Obj};
use crate::project::{
    exists, read_bytes, read_json, read_json_lenient, walk_files, write_text, Project,
    MAX_RULE_FILE, MAX_SOURCE_FILE,
};
use crate::tokens::{
    exclude_globs as excludes_of, extract_tokens, is_source_file, Extract, ExtractInput, Group,
    TOKENS_FILE,
};

/// Usage text of the reference.
pub const USAGE: &str = "tux tokens extract --project <dir> [--golden <dir>] [--dry-run]
  Writes <project>/tokens/tokens.json: { version, revision, groups: { color, fontSize, radius, fontFamily }, near }.
  A value keeps its name on the next run. A new value gets a generated name (color.<family>.<n>, size.<n>).
  Folders and excluded files come from <project>/rules/tokens.json (folders, exclude). --golden adds a state count.
tux tokens list --project <dir> [--group color]";

/// Note of the registry document.
pub const NOTE: &str = "Derived by tux tokens extract from the project sources. A name is stable for its value; rename a token here or in the panel. near = merge candidates (report only).";

/// Runs `tokens` and gives its exit code.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult<ExitCode> {
    run_code(args, out).map(super::exit)
}

/// Result of a token extract.
#[derive(Debug)]
pub struct TokensRun {
    /// The registry document.
    pub doc: Json,
    /// True when the groups or the near pairs changed.
    pub changed: bool,
    /// The extract.
    pub extract: Extract,
    /// True when a golden set gave state counts.
    pub golden: bool,
}

/// The extract of a project: the sources of `rules/tokens.json` (`folders`, `exclude`), the
/// golden set (`golden_dir`, else `<project>/golden` when it has an index), the previous
/// registry. Builds the document of `tokens/tokens.json`; writes nothing.
pub fn extract_project(
    project: &Project,
    golden_dir: Option<&std::path::Path>,
    date: &str,
) -> CliResult<TokensRun> {
    let cfg = read_json(
        &project.store,
        &format!("{}/tokens.json", project.rules_dir()),
        MAX_RULE_FILE,
    )?
    .unwrap_or_default();
    let golden = match golden_dir {
        Some(d) => Some(Golden::open(d)?),
        None if exists(&project.store, "golden/index.json") => {
            Some(Golden::open(&project.display_path("golden"))?)
        }
        None => None,
    };
    if let Some(g) = &golden {
        g.preload(
            std::thread::available_parallelism()
                .map_or(4, std::num::NonZeroUsize::get)
                .min(8),
        );
    }
    let prev = read_json_lenient(&project.store, TOKENS_FILE, MAX_SERVICE_FILE);
    let folders: Vec<String> = match js::get(&cfg, "folders").and_then(Json::as_array) {
        Some(list) => list.iter().map(js::string_of).collect(),
        None => vec!["styles".to_owned(), "modules".to_owned()],
    };
    let exclude = excludes_of(&cfg)?;
    let mut sources = Vec::new();
    for rel in walk_files(&project.store, &folders, &is_source_file)? {
        if exclude.iter().any(|re| re.is_match(&rel)) {
            continue;
        }
        let text = read_bytes(&project.store, &rel, MAX_SOURCE_FILE)?.unwrap_or_default();
        sources.push((rel, text));
    }
    let extract = extract_tokens(&ExtractInput {
        sources,
        prev: prev.as_ref(),
        golden: golden.as_ref(),
    })?;
    let groups = extract.groups_json();
    let near = extract.near_json();
    let changed = match &prev {
        None => true,
        Some(p) => {
            p.get("groups").map(js::compact) != Some(js::compact(&groups))
                || p.get("near").map(js::compact) != Some(js::compact(&near))
        }
    };
    let prev_rev = prev
        .as_ref()
        .and_then(|p| p.get("revision"))
        .and_then(Json::as_f64)
        .filter(|r| r.fract() == 0.0)
        .unwrap_or(0.0);
    let mut doc = Obj::new().with("version", 1u64).with(
        "revision",
        js::num(prev_rev + if changed { 1.0 } else { 0.0 }),
    );
    if changed {
        doc.put("date", date);
    } else if let Some(d) = prev.as_ref().and_then(|p| p.get("date")) {
        doc.put("date", d.clone());
    }
    let doc = doc
        .with("note", NOTE)
        .with(
            "golden",
            golden
                .as_ref()
                .map_or(Json::Null, |g| Json::from(g.short_name())),
        )
        .with("groups", groups)
        .with("near", near)
        .build();
    Ok(TokensRun {
        doc,
        changed,
        extract,
        golden: golden.is_some(),
    })
}

/// Runs `tokens` and gives its exit code as a number.
#[allow(clippy::too_many_lines)] // The steps and messages of the reference command, in order.
pub fn run_code(raw: &[String], out: &mut dyn Write) -> CliResult<u8> {
    let args = Args::parse(raw);
    let sub = args.positional.first().cloned();
    let Some(dir) = args.path("project") else {
        return Err(usage_fail(out, USAGE, "--project <dir> is required"));
    };
    let project = Project::open(&dir)?;
    if sub.as_deref() == Some("list") {
        let Some(reg) = read_json_lenient(&project.store, TOKENS_FILE, MAX_SERVICE_FILE) else {
            return Err(CliError::Fail(format!(
                "no {TOKENS_FILE}: run \"tux tokens extract\" first"
            )));
        };
        let field = |t: &Json, k: &str| {
            t.get(k)
                .map_or_else(|| "undefined".to_owned(), js::string_of)
        };
        for g in Group::ALL {
            if args.text("group").is_some_and(|w| w != g.name()) {
                continue;
            }
            let list = reg
                .get("groups")
                .and_then(|gs| gs.get(g.name()))
                .and_then(Json::as_array);
            for t in list.into_iter().flatten() {
                say(
                    out,
                    &format!(
                        "{} {} uses {}, states {}",
                        js::pad_end(&field(t, "name"), 28),
                        js::pad_end(&field(t, "value"), 34),
                        field(t, "uses"),
                        field(t, "states")
                    ),
                )?;
            }
        }
        return Ok(0);
    }
    if sub.as_deref() != Some("extract") {
        let msg = sub.map_or_else(
            || "missing subcommand".to_owned(),
            |s| format!("unknown subcommand \"{s}\""),
        );
        return Err(usage_fail(out, USAGE, &msg));
    }
    let dry = args.on("dry-run");
    let r = extract_project(&project, args.path("golden").as_deref(), &now())?;
    let file = project.display_path(TOKENS_FILE);
    if !dry && r.changed {
        write_text(
            &project.store,
            TOKENS_FILE,
            &json::to_string(&r.doc, JsonStyle::CONTRACT),
        )?;
    }
    let revision = r.doc.get("revision").map(js::string_of).unwrap_or_default();
    say(
        out,
        &format!(
            "tokens {}{}{}: {} source files, revision {revision}",
            if dry { "[dry run] " } else { "" },
            file.display(),
            if r.changed { "" } else { " (unchanged)" },
            r.extract.files
        ),
    )?;
    for g in Group::ALL {
        let s = r.extract.stats_of(g);
        let list = r.extract.group(g);
        let uses: usize = list.iter().map(|t| t.uses).sum();
        let seen = if r.golden {
            format!(
                ", {} seen in a state",
                list.iter().filter(|t| t.states > 0).count()
            )
        } else {
            String::new()
        };
        say(
            out,
            &format!(
                "  {} {} values ({} kept, {} new, {} dropped), uses {uses}{seen}",
                js::pad_end(g.name(), 10),
                js::pad_start(&s.values.to_string(), 4),
                s.kept,
                s.added,
                s.dropped
            ),
        )?;
    }
    let mut per: Vec<(&str, usize)> = Vec::new();
    for p in &r.extract.near {
        match per.iter_mut().find(|x| x.0 == p.group.name()) {
            Some(slot) => slot.1 += 1,
            None => per.push((p.group.name(), 1)),
        }
    }
    let detail = if per.is_empty() {
        String::new()
    } else {
        format!(
            " ({})",
            per.iter()
                .map(|(k, v)| format!("{k} {v}"))
                .collect::<Vec<_>>()
                .join(", ")
        )
    };
    say(
        out,
        &format!("  near pairs: {}{detail}", r.extract.near.len()),
    )?;
    Ok(0)
}
