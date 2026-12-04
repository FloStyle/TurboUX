//! `feedback`: import overlay feedback files into a project, list the open comments.

use std::io::Write;

use super::{fail, log, write_out, Args, CliResult, Context, ExitCode};
use crate::feedback::{
    feedback_markdown, import, merge_feedback, read_feedback_files, skipped_files, Imported,
    MAX_FEEDBACK_FILE,
};
use crate::project::Project;

const USAGE: &str = "usage:\n  tux feedback import <file.json> --project <dir> [--force]\n  tux feedback list --project <dir> [--all] [--out file.md]";

/// Runs `feedback` with the process context.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult {
    run_in(&Context::process(), args, out)
}

fn project(ctx: &Context<'_>, a: &Args) -> Result<Project, super::CliError> {
    let Some(p) = a.text("project").filter(|p| !p.is_empty()) else {
        return fail("--project <dir> is required");
    };
    let dir = ctx.path(p);
    if !dir.exists() {
        return fail(format!("project folder not found: {}", dir.display()));
    }
    Ok(Project::open(&dir)?)
}

/// Runs `feedback` in a context.
pub fn run_in(ctx: &Context<'_>, args: &[String], out: &mut dyn Write) -> CliResult {
    let a = Args::parse(args);
    match a.arg(0) {
        Some("import") => {
            let Some(src) = a.arg(1) else {
                return fail("usage: tux feedback import <file.json> --project <dir>");
            };
            let p = project(ctx, &a)?;
            let file = ctx.path(src);
            if !file.is_file() {
                return fail(format!("file not found: {}", file.display()));
            }
            let raw = read_bounded(&file)?;
            let name = file
                .file_name()
                .map_or_else(String::new, |n| n.to_string_lossy().into_owned());
            match import(&p, &raw, &name, a.truthy("force"), &ctx.now())? {
                Imported::Duplicate(f) => log(out, &format!("already imported as feedback/{f}"))?,
                Imported::New {
                    file,
                    comments,
                    open,
                    author,
                } => log(
                    out,
                    &format!(
                        "imported {comments} comment(s) ({open} open) from {author} as feedback/{file}"
                    ),
                )?,
            }
            Ok(ExitCode(0))
        }
        Some("list") => {
            let p = project(ctx, &a)?;
            let files = read_feedback_files(&p)?;
            let skipped = skipped_files(&files);
            let merged = merge_feedback(&files);
            let md = feedback_markdown(&merged, p.id(), a.truthy("all"), &skipped);
            if let Some(o) = a.text("out") {
                write_out(&ctx.path(o), md.as_bytes())?;
                log(out, &format!("written {o}"))?;
            } else {
                log(out, &md)?;
            }
            Ok(ExitCode(0))
        }
        other => {
            log(out, USAGE)?;
            Ok(ExitCode(if other.is_some() { 2 } else { 0 }))
        }
    }
}

fn read_bounded(path: &std::path::Path) -> Result<Vec<u8>, super::CliError> {
    use std::io::Read;
    let f = std::fs::File::open(path).map_err(|e| crate::Error::io("read", path, e))?;
    let mut raw = Vec::new();
    f.take(MAX_FEEDBACK_FILE as u64 + 1)
        .read_to_end(&mut raw)
        .map_err(|e| crate::Error::io("read", path, e))?;
    if raw.len() > MAX_FEEDBACK_FILE {
        return fail(format!(
            "{} exceeds {MAX_FEEDBACK_FILE} bytes",
            path.display()
        ));
    }
    Ok(raw)
}
