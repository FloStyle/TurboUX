//! `lint`: run the project rules on a golden set and the project sources.

use std::io::Write;
use std::process::ExitCode;

use turboux_core::json::{self, Json, JsonStyle};

use super::{now, say, usage_fail, Args, CliResult};
use crate::engine::{exit_code, lint_project, make_baseline, LintOptions, Status};
use crate::js::{self, JsObject};
use crate::project::{write_outside, write_text};

/// Usage text of the reference.
pub const USAGE: &str = "tux lint --project <dir> [--golden <golden dir>] [--report <html>] [--json <file>]
    [--update-baseline] [--strict] [--only rule,rule] [--quiet]
  Rules: tux/lint/<rule-id>.mjs. Project data: <project>/rules/*.json. A rule with no data says \"not configured\".
  Baseline: <project>/rules/lint-baseline.json holds the accepted finding keys (and counts).
  Exit 1 when a finding is not in the baseline or its count grew (--strict: also for each error).
  Decisions: <project>/rules/decisions.json { decisions: { <finding key or rule|screen>: { decision, owner, reason, date } } }.
  A finding with the decision \"exception\" is not an error and never fails the run; findings carry their decision.
  --update-baseline writes the baseline from this run (with --only, the keys of the other rules are kept).";

/// Runs `lint` and gives its exit code.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult<ExitCode> {
    run_code(args, out).map(super::exit)
}

/// Runs `lint` and gives its exit code as a number.
#[allow(clippy::too_many_lines)] // The steps and messages of the reference command, in order.
pub fn run_code(raw: &[String], out: &mut dyn Write) -> CliResult<u8> {
    let args = Args::parse(raw);
    let Some(project_dir) = args.path("project") else {
        return Err(usage_fail(out, USAGE, "--project <dir> is required"));
    };
    let only = args.list("only");
    let golden_dir = args.path("golden");
    let run = lint_project(&LintOptions {
        project_dir: &project_dir,
        golden_dir: golden_dir.as_deref(),
        only: only.clone(),
        baseline_file: None,
        threads: 0,
    })?;
    let date = now();
    let quiet = args.on("quiet");
    for s in &run.summary {
        if !quiet {
            say(
                out,
                &format!(
                    "{} {}errors {}, warnings {}, info {}, new {}",
                    js::pad_end(&s.id, 22),
                    if s.configured {
                        ""
                    } else {
                        "[not configured] "
                    },
                    s.counts.error,
                    s.counts.warning,
                    s.counts.info,
                    run.new_of(&s.id)
                ),
            )?;
            for note in &s.notes {
                say(out, &format!("    {note}"))?;
            }
            if !s.stats.is_empty() {
                say(
                    out,
                    &format!("    stats {}", js::compact(&s.stats.clone().into_json())),
                )?;
            }
        }
    }
    if !quiet {
        for f in run
            .findings
            .iter()
            .filter(|f| f.status == Some(Status::New))
            .take(30)
        {
            say(
                out,
                &format!(
                    "NEW {} {} {} {}",
                    f.severity,
                    f.rule,
                    f.where_text(),
                    f.message
                ),
            )?;
        }
    }
    if let Some(file) = args.path("json") {
        write_outside(&file, &run.output_text(&date))?;
        if !quiet {
            say(out, &format!("json: {}", file.display()))?;
        }
    }
    if let Some(file) = args.path("report") {
        write_outside(&file, &run.report(&date))?;
        if !quiet {
            say(out, &format!("report: {}", file.display()))?;
        }
    }
    if args.on("update-baseline") {
        let mut keep = JsObject::new();
        if !only.is_empty() {
            if let Some(keys) = run
                .baseline
                .as_ref()
                .and_then(|b| b.get("keys"))
                .and_then(Json::as_object)
            {
                for (k, v) in keys.iter() {
                    let rule = k.split('|').next().unwrap_or("");
                    if !only.iter().any(|o| o == rule) {
                        keep.set(k, v.clone());
                    }
                }
            }
        }
        let (head, keys) = make_baseline(&run.findings, &date, Some(run.project.id()));
        for (k, v) in keys {
            keep.set(&k, v);
        }
        let mut merged = keep.into_entries();
        merged.sort_by(|a, b| js::cmp(&a.0, &b.0));
        let mut keys_obj = JsObject::new();
        for (k, v) in merged {
            keys_obj.set(&k, v);
        }
        let n = keys_obj.len();
        let mut doc = head;
        if let Some(map) = doc.as_object_mut() {
            map.insert("keys".into(), keys_obj.into_json());
        }
        write_text(
            &run.project.store,
            &run.baseline_file,
            &json::to_string(&doc, JsonStyle::CONTRACT),
        )?;
        say(
            out,
            &format!(
                "baseline: {n} keys -> {}",
                run.project.display_path(&run.baseline_file).display()
            ),
        )?;
        return Ok(0);
    }
    let code = exit_code(&run.findings, args.on("strict"));
    say(
        out,
        &format!(
            "{}: {} findings, {} new, {} baseline keys fixed, {} exceptions{}",
            if code == 0 { "PASS" } else { "FAIL" },
            run.findings.len(),
            run.ratchet.new_count,
            run.ratchet.fixed.len(),
            run.ratchet.exceptions,
            if run.baseline.is_some() {
                ""
            } else {
                " (no baseline file)"
            }
        ),
    )?;
    Ok(code)
}
