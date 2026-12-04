//! `turboux overrides verify` (the `verify` part of `tux/commands/overrides.mjs`). The `list`
//! part has no browser and belongs to the override list tooling.

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;

use super::args::parse_args;
use super::{cwd, runtime, say, CliError, CliResult};
use crate::golden::config::absolute;
use crate::verify::{
    verify, BuildCrate, Builder, CoreRecordSource, PageFiles, RecordSource, VerifyOptions,
};

/// Usage text.
pub const USAGE: &str = "turboux overrides verify --project <dir> --records <id,id> [--golden <dir>] [--regression all|none|<state,prefix*>]
    [--out <dir>] [--close] [--http-port N] [--cdp-port N] [--page-b <html> --page-a <html>]
  (A) captures the states of the records from a build WITH these records, (B) the same states from a
  build with no override (the edited source). A and B must be equal (geometry and pixels).
  (C) the other states of B against the golden set (default <project>/golden): a difference is a regression.
  Exit 0 only when both hold. --close then removes the records (revision + 1, journal line).
  The pages are built in process (dev build, no overlay); --page-b / --page-a use pages built elsewhere.";

/// Runs `overrides <sub> ...` with the page files of `--page-b` / `--page-a` and the records of
/// `overrides.json`.
pub fn run(args: &[String], out: &mut dyn Write) -> Result<ExitCode, CliError> {
    run_code(args, out).map(ExitCode::from)
}

/// [`run`] with the exit code as a number.
pub fn run_code(args: &[String], out: &mut dyn Write) -> CliResult {
    let a = parse_args(args);
    let cwd = cwd()?;
    let builder = match (a.flags.string("page-b"), a.flags.string("page-a")) {
        (Some(b), Some(p)) => Some(PageFiles {
            page_b: absolute(&cwd, b),
            page_a: absolute(&cwd, p),
        }),
        _ => None,
    };
    let build = BuildCrate;
    let chosen: &dyn Builder = match &builder {
        Some(b) => b,
        None => &build,
    };
    run_with(args, out, Some(chosen), &CoreRecordSource)
}

/// Runs `overrides <sub> ...` with a builder and a record source (the `turboux` binary passes
/// the real build). `builder` `None` fails with a message.
pub fn run_with(
    args: &[String],
    out: &mut dyn Write,
    builder: Option<&dyn Builder>,
    source: &dyn RecordSource,
) -> CliResult {
    let a = parse_args(args);
    let f = &a.flags;
    let Some(project) = f.string("project") else {
        say(out, USAGE);
        return Err(CliError("--project <dir> is required".to_owned()));
    };
    match a.positional.first().map(String::as_str) {
        Some("verify") => {}
        other => {
            say(out, USAGE);
            return Err(CliError(match other {
                Some(s) => format!("unknown subcommand \"{s}\""),
                None => "missing subcommand".to_owned(),
            }));
        }
    }
    let records = f.list("records");
    if records.is_empty() {
        return Err(CliError("--records <id,id> is required".to_owned()));
    }
    let Some(builder) = builder else {
        return Err(CliError("no page build: pass --page-b and --page-a (the build tooling is not part of this command yet)".to_owned()));
    };
    let cwd = cwd()?;
    let pdir = absolute(&cwd, project);
    if !pdir.join("project.json").is_file() {
        return Err(CliError(format!("no project.json in {}", pdir.display())));
    }
    let opts = VerifyOptions {
        project_dir: pdir,
        records,
        golden: f.string("golden").map(|g| absolute(&cwd, g)),
        regression: f.string("regression").unwrap_or("all").to_owned(),
        out: f.string("out").map(|o| absolute(&cwd, o)),
        close: f.has("close") && !f.is_false("close"),
        http_ports: f.ports("http-port", &[0]).map_err(CliError)?,
        cdp_port: f
            .ports("cdp-port", &[0])
            .map_err(CliError)?
            .first()
            .copied()
            .unwrap_or(0),
        executable: f.string("browser").map(PathBuf::from),
    };
    let rt = runtime()?;
    let r = {
        let mut log = |l: &str| say(out, l);
        rt.block_on(verify(&opts, builder, source, &mut log))?
    };
    Ok(u8::from(!r.report.ok))
}
