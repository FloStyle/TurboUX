//! `turboux components capture`: the browser part of `components extract`
//! (`tux/commands/components.mjs`). The data part (mapped components, clusters, the registry
//! file) belongs to the components tooling; it writes the jobs file and reads the result.

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;

use serde_json::Value;

use super::args::parse_args;
use super::{cwd, runtime, say, CliError, CliResult};
use crate::golden::config::absolute;
use crate::templates::{capture_templates, TemplateJob, TemplateOptions};

/// Usage text.
pub const USAGE: &str = "turboux components capture --project <dir> --page <html> --jobs <jobs.json> --out <templates.json> [--http-port N] [--cdp-port N]
  Opens the exact page (asset folders of the project served next to it) with the golden harness, enters
  the state of each job and writes, per job ID, the sanitized outer HTML of the first match under the
  stage with its props, classes, tag and rectangle. jobs.json: [{ \"id\", \"selectors\": [..], \"state\" }].";

/// Runs `components <sub> ...`.
pub fn run(args: &[String], out: &mut dyn Write) -> Result<ExitCode, CliError> {
    run_code(args, out).map(ExitCode::from)
}

/// [`run`] with the exit code as a number.
pub fn run_code(args: &[String], out: &mut dyn Write) -> CliResult {
    let a = parse_args(args);
    let f = &a.flags;
    match a.positional.first().map(String::as_str) {
        Some("capture") => {}
        other => {
            say(out, USAGE);
            return Err(CliError(match other {
                Some(s) => format!("unknown subcommand \"{s}\""),
                None => "missing subcommand".to_owned(),
            }));
        }
    }
    let need = |k: &str| {
        f.string(k)
            .ok_or_else(|| CliError(format!("--{k} is required")))
    };
    let cwd = cwd()?;
    let pdir = absolute(&cwd, need("project")?);
    let page = absolute(&cwd, need("page")?);
    let jobs_file = absolute(&cwd, need("jobs")?);
    let out_file = absolute(&cwd, need("out")?);
    let read = |p: &PathBuf, limit: u64| -> Result<Vec<u8>, CliError> {
        let len = std::fs::metadata(p)
            .map_err(|e| CliError(format!("{}: {e}", p.display())))?
            .len();
        if len > limit {
            return Err(CliError(format!(
                "{} is larger than {} MB",
                p.display(),
                limit >> 20
            )));
        }
        std::fs::read(p).map_err(|e| CliError(format!("{}: {e}", p.display())))
    };
    let html = read(&page, 64 << 20)?;
    let jobs: Vec<TemplateJob> = serde_json::from_slice(&read(&jobs_file, 16 << 20)?)
        .map_err(|e| CliError(format!("jobs file: {e}")))?;
    let manifest: Value = serde_json::from_slice(&read(&pdir.join("project.json"), 16 << 20)?)
        .map_err(|e| CliError(format!("project.json: {e}")))?;
    let asset_dirs = manifest
        .get("assetDirs")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let opts = TemplateOptions {
        asset_dirs,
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
    let t0 = std::time::Instant::now();
    let r = {
        let mut log = |l: &str| say(out, l);
        rt.block_on(capture_templates(&pdir, html, &jobs, &opts, &mut log))?
    };
    let text = turboux_core::json::to_text(&r.templates, turboux_core::json::JsonStyle::CONTRACT)?;
    std::fs::write(&out_file, text)
        .map_err(|e| CliError(format!("{}: {e}", out_file.display())))?;
    say(
        out,
        &format!(
            "  templates {} of {} jobs; browser pass {} states, {} ms -> {}",
            r.templates.len(),
            jobs.len(),
            r.visited,
            t0.elapsed().as_millis(),
            out_file.display()
        ),
    );
    Ok(0)
}
