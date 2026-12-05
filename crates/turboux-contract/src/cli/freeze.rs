//! `freeze`: freeze the measured contract of a screen, diff revisions, list, compare.

use std::io::Write;

use turboux_core::validate::MAX_TOOL_FILE;

use super::{fail, log, project_of, write_out, Args, CliResult, Context, ExitCode};
use crate::contract::{compare_markdown, compare_native};
use crate::freeze::{
    diff_revisions, freeze, list_lines, read_outside, screen_ok, FreezeOptions, FreezeOutcome,
    LintReport, LintSource, NoLint,
};
use crate::project::Golden;

/// Usage text of the command.
pub const USAGE: &str = "tux freeze --project <dir> --screen <screen id> --golden <golden dir with element IDs> [--note \"text\"]
  Writes <project>/screens/<screen>/rev-<N>/ (contract.json, pack.md, <state>.png, diff.md from N-1)
  and latest.json. Refuses (exit 1) when nothing changed since the last revision.
  Contract version 2 adds: spec (Data, Input intents, Focus from screens/<screen>/screen.json, intents
  measured from the action bar with rules/navigation.json), bindings (bindings/unreal.json, resolved)
  and tokens (token name of each style value, tokens/tokens.json). screen.json is updated when the
  measured intents change (authored fields are kept).
tux freeze diff --project <dir> --screen <screen id> [--from N] [--to M] [--out file.md]
tux freeze list --project <dir>
tux freeze compare --contract <contract.json> --native <geom.json> --bindings <file> [--state <id>] [--tolerance 1] [--out file.md]";

/// Runs `freeze` with the process context.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult {
    run_in(&Context::process(), args, out)
}

/// Runs `freeze` in a context.
pub fn run_in(ctx: &Context<'_>, args: &[String], out: &mut dyn Write) -> CliResult {
    let a = Args::parse(args);
    let sub = a.arg(0);
    if sub == Some("compare") {
        return compare(ctx, &a, out);
    }
    if a.text("project").is_none() {
        log(out, USAGE)?;
        return fail("--project <dir> is required");
    }
    let project = project_of(ctx, &a)?;
    match sub {
        Some("list") => {
            for l in list_lines(&project)? {
                log(out, &l)?;
            }
            Ok(ExitCode(0))
        }
        Some("diff") => {
            let Some(screen) = a.text("screen") else {
                return fail("--screen <screen id> is required");
            };
            let (changes, md) = diff_revisions(&project, screen, a.number("from"), a.number("to"))?;
            if let Some(o) = a.text("out") {
                let p = ctx.path(o);
                write_out(&p, md.as_bytes())?;
                log(
                    out,
                    &format!("{} change(s) -> {}", changes.len(), p.display()),
                )?;
            } else {
                log(out, &md)?;
            }
            Ok(ExitCode(0))
        }
        Some(other) => {
            log(out, USAGE)?;
            fail(format!("unknown subcommand \"{other}\""))
        }
        None => {
            let Some(screen) = a.text("screen").filter(|s| screen_ok(s)) else {
                return fail("--screen <screen id> is required (letters, digits, . _ -)");
            };
            let Some(gdir) = a.text("golden") else {
                return fail("--golden <dir> is required: capture it first with \"tux golden capture\" (the project ID maps add the element IDs)");
            };
            let golden = Golden::open(&ctx.path(gdir))?;
            let report;
            let lint: &dyn LintSource = match (ctx.lint, a.text("lint-json")) {
                (Some(l), _) => l,
                (None, Some(f)) => {
                    report = LintReport(ctx.path(f));
                    &report
                }
                (None, None) => &NoLint,
            };
            let date = ctx.now();
            let mut lines: Vec<String> = Vec::new();
            let r = freeze(
                &project,
                &FreezeOptions {
                    screen,
                    golden: &golden,
                    note: a.text("note"),
                    dry_run: a.truthy("dry-run"),
                    tool: &ctx.tool,
                    date: &date,
                    lint,
                },
                &mut |l| lines.push(l.to_owned()),
            );
            for l in &lines {
                log(out, l)?;
            }
            match r? {
                FreezeOutcome::Unchanged(_) => Ok(ExitCode(1)),
                FreezeOutcome::Frozen { .. } => Ok(ExitCode(0)),
            }
        }
    }
}

fn compare(ctx: &Context<'_>, a: &Args, out: &mut dyn Write) -> CliResult {
    for k in ["contract", "native", "bindings"] {
        if a.text(k).is_none() {
            return fail(format!("--{k} <file> is required"));
        }
    }
    let arg = |k: &str| a.text(k).unwrap_or("");
    let contract = read_outside(&ctx.path(arg("contract")), MAX_TOOL_FILE)?;
    let native = read_outside(&ctx.path(arg("native")), MAX_TOOL_FILE)?;
    let bindings = read_outside(&ctx.path(arg("bindings")), MAX_TOOL_FILE)?;
    let tol = a.number("tolerance").unwrap_or(1.0);
    let r = compare_native(&contract, &native, &bindings, a.text("state"), tol);
    let md = compare_markdown(&contract, &r, arg("native"), arg("bindings"));
    if let Some(o) = a.text("out") {
        write_out(&ctx.path(o), md.as_bytes())?;
    }
    log(out, &md)?;
    Ok(ExitCode(0))
}
