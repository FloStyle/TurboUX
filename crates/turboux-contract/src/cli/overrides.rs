//! `overrides list`: override records with their source hints. `verify` needs a browser and
//! is a command of the capture crate.

use std::io::Write;

use super::{fail, log, project_of, write_out, Args, CliResult, Context, ExitCode};
use crate::jsonv;
use crate::overrides::{list_markdown, list_rows, load_records, row_lines, rows_json};
use crate::project::{load_id_maps, Golden};

/// Usage text of the command.
pub const USAGE: &str = "tux overrides list --project <dir> [--status pending|requested|proposed|...] [--golden <dir>] [--md <file>] [--json <file>]
  Per record: target, selector, screen, state, change, and the files and lines of styles/ and modules/
  that hold the classes or the text of the target (source hints).
tux overrides verify --project <dir> --records <id,id> [--golden <dir>] [--regression all|none|<state,prefix*>]
    [--out <dir>] [--close] [--http-port N] [--cdp-port N]
  (A) captures the states of the records from a build WITH these records, (B) the same states from a
  build with --no-overrides (the edited source). A and B must be equal (geometry and pixels).
  (C) the other states of B against the golden set (default <project>/golden): a difference is a regression.
  Exit 0 only when both hold. --close then removes the records (revision + 1, journal line).";

/// Runs `overrides` with the process context.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult {
    run_in(&Context::process(), args, out)
}

/// Runs `overrides` in a context.
pub fn run_in(ctx: &Context<'_>, args: &[String], out: &mut dyn Write) -> CliResult {
    let a = Args::parse(args);
    if a.text("project").is_none() {
        log(out, USAGE)?;
        return fail("--project <dir> is required");
    }
    let project = project_of(ctx, &a)?;
    match a.arg(0) {
        Some("list") => {}
        Some("verify") => {
            return fail("verify needs a browser: run it with the capture tools");
        }
        Some(other) => {
            log(out, USAGE)?;
            return fail(format!("unknown subcommand \"{other}\""));
        }
        None => {
            log(out, USAGE)?;
            return fail("missing subcommand");
        }
    }
    let loaded = load_records(&project, &ctx.now())?;
    let maps = load_id_maps(&project)?;
    let gdir = a
        .text("golden")
        .map_or_else(|| project.dir.join("golden"), |g| ctx.path(g));
    let golden = if gdir.join("index.json").is_file() {
        Some(Golden::open(&gdir)?)
    } else {
        None
    };
    let status = a.text("status").filter(|s| !s.is_empty());
    let rows = list_rows(&project, &loaded, &maps, golden.as_ref(), status)?;
    for e in &loaded.errors {
        log(out, &format!("warning: overrides.json {e}"))?;
    }
    for l in row_lines(&rows) {
        log(out, &l)?;
    }
    log(
        out,
        &format!(
            "{} record(s){} of {}, overrides revision {}",
            rows.len(),
            status.map_or_else(String::new, |s| format!(" with status {s}")),
            loaded.records.len(),
            loaded.revision
        ),
    )?;
    if let Some(j) = a.text("json") {
        write_out(
            &ctx.path(j),
            jsonv::pretty(&rows_json(&rows, loaded.revision), 1).as_bytes(),
        )?;
    }
    if let Some(m) = a.text("md") {
        write_out(
            &ctx.path(m),
            list_markdown(&project, loaded.revision, &rows).as_bytes(),
        )?;
    }
    Ok(ExitCode(0))
}
