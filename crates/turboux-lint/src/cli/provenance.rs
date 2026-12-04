//! `provenance`: list the asset files with no rule, add `unknown` rules with a hint (`fill`).

use std::io::Write;
use std::process::ExitCode;

use super::{say, usage_fail, Args, CliError, CliResult};
use crate::js;
use crate::project::{exists, Project};
use crate::provenance::{coverage, fill};

/// Usage text of the reference.
pub const USAGE: &str = "tux provenance fill --project <dir> [--dry-run]
tux provenance list --project <dir>        files with no rule, grouped
  Folders: the asset folders of project.json and embedded/ (rules/provenance.json \"folders\" replaces them).";

/// Runs `provenance` and gives its exit code.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult<ExitCode> {
    run_code(args, out).map(super::exit)
}

/// Runs `provenance` and gives its exit code as a number.
pub fn run_code(argv: &[String], out: &mut dyn Write) -> CliResult<u8> {
    let args = Args::parse(argv);
    let sub = args.positional.first().cloned();
    let Some(dir) = args.path("project") else {
        return Err(usage_fail(out, USAGE, "--project <dir> is required"));
    };
    let project = Project::open(&dir)?;
    let cov = coverage(&project).map_err(|e| match e {
        crate::error::LintError::Data(m) => CliError::Fail(m),
        other => CliError::Lint(other),
    })?;
    let total = cov.total();
    if sub.as_deref() == Some("list") {
        for g in &cov.groups {
            say(
                out,
                &format!("{} {} file(s)", js::pad_end(&g.glob, 28), g.files.len()),
            )?;
        }
        say(
            out,
            &format!(
                "{total} file(s) with no rule in {} group(s)",
                cov.groups.len()
            ),
        )?;
        return Ok(0);
    }
    if sub.as_deref() != Some("fill") {
        let msg = sub.map_or_else(
            || "missing subcommand".to_owned(),
            |s| format!("unknown subcommand \"{s}\""),
        );
        return Err(usage_fail(out, USAGE, &msg));
    }
    if cov.groups.is_empty() {
        say(out, "every asset file matches a rule: nothing to add")?;
        return Ok(0);
    }
    let dry = args.on("dry-run");
    let r = fill(&project, &cov, dry)?;
    for a in &r.added {
        let short = js::prefix(&a.hint, 150);
        say(
            out,
            &format!(
                "add {} unknown  {short}{}",
                js::pad_end(&a.glob, 28),
                if js::len(&a.hint) > 150 { "..." } else { "" }
            ),
        )?;
    }
    match r.revision {
        Some(rev) => say(
            out,
            &format!(
                "{}: revision {rev}, {} rule(s) added for {total} file(s)",
                cov.file,
                r.added.len()
            ),
        )?,
        None => say(
            out,
            &format!("[dry run] {} rule(s) for {total} file(s)", r.added.len()),
        )?,
    }
    Ok(if exists(&project.store, &cov.file) {
        0
    } else {
        1
    })
}
