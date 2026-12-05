//! `turboux intake check` (`tux/commands/intake.mjs`).

use std::io::Write;
use std::path::Path;
use std::process::ExitCode;
use std::time::Duration;

use serde_json::Value;
use turboux_core::model::project::ProjectManifest;
use turboux_core::model::Document;

use super::args::parse_args;
use super::{cwd, runtime, say, CliError, CliResult};
use crate::golden::config::absolute;
use crate::intake::{check, normalize_grid, CheckOptions};

/// One-line description for the command list.
pub const DESCRIBE: &str = "Intake check of an outside one-shot HTML page: grid, double navigation, raw values against the tokens, fonts";

/// Usage text.
pub const USAGE: &str = "turboux intake check --project <dir> --name <name> [--file <page.html>] [--http-port N[,N]] [--cdp-port N] [--settle 800]
  Reads <project>/intake/<name>/page.html (or --file), opens it alone in a headless browser with no network
  (a CSP allows only the page itself; every other request fails in the browser), captures the design size
  (default 1920 x 1080) and writes <project>/intake/<name>/report.json, report.md, capture.png and spec.md
  (skeleton, only when absent). Hard time limit: 90 s plus the settle time.";

/// Runs `intake <sub> ...`.
pub fn run(args: &[String], out: &mut dyn Write) -> Result<ExitCode, CliError> {
    run_code(args, out).map(ExitCode::from)
}

fn name_ok(n: &str) -> bool {
    let b = n.as_bytes();
    !b.is_empty()
        && b.len() <= 80
        && b.first().is_some_and(u8::is_ascii_alphanumeric)
        && b.iter()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(c))
}

fn read_json(p: &Path) -> Option<Value> {
    let meta = std::fs::metadata(p).ok()?;
    if meta.len() > 16 << 20 {
        return None;
    }
    serde_json::from_slice(&std::fs::read(p).ok()?).ok()
}

/// [`run`] with the exit code as a number.
pub fn run_code(args: &[String], out: &mut dyn Write) -> CliResult {
    let a = parse_args(args);
    let f = &a.flags;
    match a.positional.first().map(String::as_str) {
        Some("check") => {}
        other => {
            say(out, USAGE);
            return Err(CliError(match other {
                Some(s) => format!("unknown subcommand \"{s}\""),
                None => "missing subcommand".to_owned(),
            }));
        }
    }
    let Some(project) = f.string("project") else {
        return Err(CliError("--project <dir> is required".to_owned()));
    };
    let name = match f.string("name") {
        Some(n) if name_ok(n) => n.to_owned(),
        _ => {
            return Err(CliError(
                "--name <name> is required (letters, digits, . _ -)".to_owned(),
            ))
        }
    };
    let cwd = cwd()?;
    let pdir = absolute(&cwd, project);
    let manifest_file = pdir.join("project.json");
    if !manifest_file.is_file() {
        return Err(CliError(format!("no project.json in {}", pdir.display())));
    }
    let bytes =
        std::fs::read(&manifest_file).map_err(|e| CliError(format!("project.json: {e}")))?;
    let manifest = Document::<ProjectManifest>::load(&bytes)
        .map_err(|e| CliError(format!("project.json is not valid: {e}")))?
        .value;
    let dir = pdir.join("intake").join(&name);
    let file = match f.string("file") {
        Some(p) => absolute(&cwd, p),
        None => dir.join("page.html"),
    };
    if !file.is_file() {
        return Err(CliError(format!("page not found: {}", file.display())));
    }
    let rules = pdir.join(manifest.rules.as_deref().unwrap_or("rules"));
    let grid = normalize_grid(read_json(&rules.join("grid.json")).as_ref());
    let nav = read_json(&rules.join("navigation.json"));
    let registry = read_json(&pdir.join("tokens").join("tokens.json"));
    let dim = |v: Option<f64>, d: u32| {
        v.filter(|x| *x > 0.0 && *x <= 16384.0)
            .map_or(d, |x| x as u32)
    };
    let size = [
        dim(manifest.stage.design_width, 1920),
        dim(manifest.stage.design_height, 1080),
    ];
    let settle = match f.string("settle") {
        Some(s) => s
            .trim()
            .parse::<f64>()
            .map_err(|_| CliError(format!("bad --settle \"{s}\"")))?
            .clamp(0.0, 60_000.0) as u64,
        None => 800,
    };
    let opts = CheckOptions {
        name: name.clone(),
        file,
        out_dir: dir.clone(),
        size,
        settle_ms: settle,
        http_ports: f.ports("http-port", &[0]).map_err(CliError)?,
        cdp_port: f
            .ports("cdp-port", &[0])
            .map_err(CliError)?
            .first()
            .copied()
            .unwrap_or(0),
        grid,
        nav,
        registry,
        time_limit: Duration::from_secs(90) + Duration::from_millis(settle),
        memory_limit: 2 << 30,
        executable: f.string("browser").map(std::path::PathBuf::from),
    };
    let rt = runtime()?;
    let r = {
        let mut log = |l: &str| say(out, l);
        rt.block_on(check(&opts, &mut log))?
    };
    let rep = &r.report;
    let g = &rep.grid;
    say(out, &format!("intake {name}: {}", dir.display()));
    say(
        out,
        &format!(
            "  page \"{}\", {} elements, {} blocks",
            rep.page.title, rep.page.elements, r.block_count
        ),
    );
    say(
        out,
        &format!(
            "  grid: {}",
            if g.configured {
                format!(
                    "{} edges, {} on a line, {} near miss, {} off",
                    g.edges, g.on, g.near, g.off
                )
            } else {
                "not configured".to_owned()
            }
        ),
    );
    let axes = rep
        .navigation
        .axes
        .iter()
        .map(|a| a.axis.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    say(
        out,
        &format!(
            "  navigation: {}{}",
            if axes.is_empty() {
                "no tab axis"
            } else {
                &axes
            },
            if rep.navigation.tab_axes > 1 {
                " (DOUBLE NAVIGATION)"
            } else {
                ""
            }
        ),
    );
    let computed = rep
        .tokens
        .computed
        .iter()
        .map(|(k, v)| format!("{k} {}", v.len()))
        .collect::<Vec<_>>()
        .join(", ");
    let src: usize = rep.tokens.source.values().map(Vec::len).sum();
    say(
        out,
        &format!("  raw values: {computed} distinct computed off-token; page text {src}"),
    );
    let dash = |v: Vec<String>| {
        if v.is_empty() {
            "-".to_owned()
        } else {
            v.join(", ")
        }
    };
    let mut failed: Vec<String> = Vec::new();
    for x in &rep.fonts.failed {
        if !failed.contains(x) {
            failed.push(x.clone());
        }
    }
    say(
        out,
        &format!(
            "  fonts: used {}; not in registry {}; failed {}",
            dash(rep.fonts.used.clone()),
            dash(rep.fonts.not_in_registry.clone()),
            dash(failed)
        ),
    );
    say(
        out,
        &format!(
            "  network: {} requests, {} blocked, {} missing files; page errors {}; spec.md {}",
            rep.network.requests,
            rep.network.blocked.len(),
            rep.network.missing.len(),
            rep.errors.len(),
            if r.wrote_spec {
                "written"
            } else {
                "kept (exists)"
            }
        ),
    );
    Ok(0)
}
