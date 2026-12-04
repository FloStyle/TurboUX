//! `turboux golden capture | compare | list` (`tux/commands/golden.mjs`).

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;

use turboux_core::model::capture::{CaptureStatus, GoldenIndex, GoldenSummary};
use turboux_core::model::load_fast;

use super::args::{parse_args, Args};
use super::{cwd, runtime, say, CliError, CliResult};
use crate::golden::capture::{capture, write_index, CaptureOptions, Source};
use crate::golden::compare::{compare_dirs, CompareOptions};
use crate::golden::config::{absolute, load_states, resolve_config, select_states};

/// One-line description for the command list.
pub const DESCRIBE: &str = "Golden set: capture pictures + geometry per state, compare two sets";

/// Usage text.
pub const USAGE: &str = "turboux golden capture --project <dir> (--url <url> | --file <html> [--file-protocol]) --out <dir> [--only id,id,prefix*]
    [--states <file>] [--stage \"#S\"] [--design 1920x1080] [--viewport WxH] [--no-fit]
    [--ready \"<expr>\"] [--state-key \"<expr>\"] [--clock <iso>] [--seed N] [--locale en-US] [--timezone UTC]
    [--http-port N] [--cdp-port N] [--headed] [--browser <exe>] [--browser-args \"<flags>\"]
  Writes <out>/<id>.png (stage only, design pixels), <out>/<id>.geom.json and <out>/index.json.
  --file serves the folder of the file over http (use --file-protocol to open it as file://).
  Ports default to a free port chosen by the system.
  Exit 1 when a state fails to set up or capture. Page errors are listed in index.json.

turboux golden compare <dirA> <dirB> [--report <html>] [--tolerance 0] [--max-pixels 0] [--ignore backgroundImage,src]
  Geometry must be equal (strict). Pixels: different = one channel differs by more than --tolerance;
  a state fails when more than --max-pixels pixels differ (mask rects ignored). Exit 1 on a difference.

turboux golden list --project <dir> [--states <file>]
  Prints the states (id, title, flags).";

/// Runs `golden <sub> ...` (args without the word `golden`).
pub fn run(args: &[String], out: &mut dyn Write) -> Result<ExitCode, CliError> {
    run_code(args, out).map(ExitCode::from)
}

/// [`run`] with the exit code as a number.
pub fn run_code(args: &[String], out: &mut dyn Write) -> CliResult {
    let a = parse_args(args);
    match a.positional.first().map(String::as_str) {
        Some("capture") => capture_cmd(&a, out),
        Some("compare") => compare_cmd(&a, out),
        Some("list") => list_cmd(&a, out),
        Some(sub) => {
            say(out, USAGE);
            Err(CliError(format!("unknown subcommand \"{sub}\"")))
        }
        None => {
            say(out, USAGE);
            Ok(2)
        }
    }
}

fn num_flag(a: &Args, name: &str) -> Result<f64, CliError> {
    match a.flags.0.get(name) {
        None => Ok(0.0),
        Some(super::args::FlagValue::True) => Ok(1.0),
        Some(super::args::FlagValue::False) => Ok(0.0),
        Some(super::args::FlagValue::Str(s)) => s
            .trim()
            .parse::<f64>()
            .map_err(|_| CliError(format!("bad --{name} \"{s}\""))),
    }
}

fn compare_cmd(a: &Args, out: &mut dyn Write) -> CliResult {
    let (Some(da), Some(db)) = (a.positional.get(1), a.positional.get(2)) else {
        return Err(CliError(
            "usage: turboux golden compare <dirA> <dirB> [--report <html>]".to_owned(),
        ));
    };
    let cwd = cwd()?;
    for d in [da, db] {
        if !absolute(&cwd, d).exists() {
            return Err(CliError(format!("folder not found: {d}")));
        }
    }
    let report = a.flags.string("report").map(|r| absolute(&cwd, r));
    let opts = CompareOptions {
        tolerance: num_flag(a, "tolerance")?,
        max_pixels: num_flag(a, "max-pixels")?,
        ignore: a.flags.list("ignore"),
        report: report.clone(),
    };
    let quiet = a.flags.has("quiet");
    let r = {
        let mut log = |l: &str| {
            if !quiet {
                say(out, l);
            }
        };
        compare_dirs(&absolute(&cwd, da), &absolute(&cwd, db), &opts, &mut log)?
    };
    let s = &r.summary;
    say(
        out,
        &format!(
            "\n{}: {}/{} states ok; geometry equal {}/{}; pixels equal {}/{} compared; geometry only {}; with masks {}",
            if r.ok { "PASS" } else { "FAIL" },
            s.ok,
            s.states,
            s.geometry_equal,
            s.states,
            s.pixel_equal,
            s.pixel_compared,
            s.geometry_only,
            s.masked
        ),
    );
    if let Some(rep) = report {
        say(out, &format!("report: {}", rep.display()));
    }
    Ok(u8::from(!r.ok))
}

fn list_cmd(a: &Args, out: &mut dyn Write) -> CliResult {
    let cfg = resolve_config(&a.flags, &cwd()?)?;
    let states = load_states(cfg.states_file.as_deref())?;
    for s in &states {
        say(
            out,
            &format!(
                "{:<34} {}{}{}",
                s.id,
                if s.pixel { "" } else { "[geometry only] " },
                if s.mask.is_empty() { "" } else { "[mask] " },
                s.title
            ),
        );
    }
    say(out, &format!("{} states", states.len()));
    Ok(0)
}

fn capture_cmd(a: &Args, out: &mut dyn Write) -> CliResult {
    let f = &a.flags;
    let Some(out_flag) = f.string("out") else {
        return Err(CliError("--out <dir> is required".to_owned()));
    };
    if f.string("url").is_none() && f.string("file").is_none() {
        return Err(CliError(
            "--url <url> or --file <html> is required".to_owned(),
        ));
    }
    let cwd = cwd()?;
    let cfg = resolve_config(f, &cwd)?;
    let all = load_states(cfg.states_file.as_deref())?;
    let only = f.list("only");
    let states = select_states(&all, &only)?;
    if states.is_empty() {
        return Err(CliError("no state to capture".to_owned()));
    }
    let out_dir = absolute(&cwd, out_flag);
    let idx_file = out_dir.join("index.json");
    let prev: Option<GoldenIndex> = if !only.is_empty() && idx_file.is_file() {
        let bytes = std::fs::read(&idx_file)
            .map_err(|e| CliError(format!("{}: {e}", idx_file.display())))?;
        Some(load_fast::<GoldenIndex>(&bytes)?)
    } else {
        None
    };
    let src = match f.string("url") {
        Some(u) => Source::Url(u.to_owned()),
        None => Source::File {
            path: absolute(&cwd, f.string("file").unwrap_or("")),
            file_protocol: f.has("file-protocol") && !f.is_false("file-protocol"),
        },
    };
    let opts = CaptureOptions {
        cfg,
        states,
        src,
        out_dir: out_dir.clone(),
        http_ports: f.ports("http-port", &[0]).map_err(CliError)?,
        cdp_port: f
            .ports("cdp-port", &[0])
            .map_err(CliError)?
            .first()
            .copied()
            .unwrap_or(0),
        headless: !f.has("headed") || f.is_false("headed"),
        executable: f.string("browser").map(PathBuf::from),
        extra_args: f
            .string("browser-args")
            .map(|s| {
                s.split(' ')
                    .filter(|x| !x.is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default(),
        id_maps: None,
    };
    let rt = runtime()?;
    let mut index = {
        let mut log = |l: &str| say(out, l);
        rt.block_on(capture(opts, &mut log))?
    };
    // This run only, also after the merge below.
    let s = index.summary.clone().unwrap_or(GoldenSummary {
        states: 0,
        ok: 0,
        errors: 0,
        page_errors: 0,
    });
    // A partial capture (--only) keeps the other states of an earlier capture in index.json.
    if let Some(prev) = prev {
        let mut merged = Vec::with_capacity(all.len());
        for st in &all {
            if let Some(r) = index.states.iter().find(|r| r.id.as_str() == st.id) {
                merged.push(r.clone());
            } else if let Some(r) = prev.states.iter().find(|r| r.id.as_str() == st.id) {
                merged.push(r.clone());
            }
        }
        index.states = merged;
        index.extra.insert(
            Box::<str>::from("partial"),
            turboux_core::json::Json::Array(
                only.iter()
                    .map(|o| turboux_core::json::Json::from(o.as_str()))
                    .collect(),
            ),
        );
        let ok = index
            .states
            .iter()
            .filter(|r| r.status == CaptureStatus::Ok)
            .count() as u64;
        index.summary = Some(GoldenSummary {
            states: index.states.len() as u64,
            ok,
            errors: index.states.len() as u64 - ok,
            page_errors: index.states.iter().map(|r| r.errors.len() as u64).sum(),
        });
        write_index(&out_dir, &index)?;
    }
    let total = index.total_ms.unwrap_or(0.0) / 1000.0;
    say(
        out,
        &format!(
            "\n{}/{} states captured, {} failed, {} page errors, {total:.1} s -> {}",
            s.ok,
            s.states,
            s.errors,
            s.page_errors,
            out_dir.display()
        ),
    );
    Ok(u8::from(s.errors > 0))
}
