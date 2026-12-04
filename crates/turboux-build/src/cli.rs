//! Command line of `split` and `build`, with the flags, messages and exit codes of the
//! reference (`tux/bin/tux.mjs`, `tux/lib/args.mjs`).
//!
//! Exit codes: 0 done; 1 failure (the error carries the message), a split conflict, or
//! `build --exact --verify` on a page that differs from the source; 2 unknown command.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use crate::build::{build_html, mirror_assets, BuildOptions, Mode};
use crate::error::BuildError;
use crate::legacy_html::sha256_hex;
use crate::project::load_project;
use crate::runtime::Runtime;
use crate::split::{resolve_path, split_project, SplitOptions};

/// A failed command: the command name and the message.
#[derive(Debug, thiserror::Error)]
pub enum CliError {
    /// The command failed; the text is for the user.
    #[error("{command}: {message}")]
    Fail {
        /// Command name.
        command: String,
        /// Message.
        message: String,
    },
    /// The output stream failed.
    #[error("output: {0}")]
    Output(#[from] std::io::Error),
}

/// A flag value (`parseArgs`): a text, or true, or false for `--no-<name>`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Flag {
    /// `--name value` or `--name=value`.
    Text(String),
    /// `--name` alone.
    On,
    /// `--no-name`.
    Off,
}

/// Parsed arguments: positional values and flags.
#[derive(Clone, Debug, Default)]
pub struct Args {
    /// Positional values.
    pub positional: Vec<String>,
    /// Flags by name (the last one wins).
    pub flags: HashMap<String, Flag>,
}

impl Args {
    fn text(&self, name: &str) -> Option<&str> {
        match self.flags.get(name) {
            Some(Flag::Text(s)) => Some(s),
            _ => None,
        }
    }
    /// Truthy: a non-empty text or `--name`.
    fn on(&self, name: &str) -> bool {
        match self.flags.get(name) {
            Some(Flag::On) => true,
            Some(Flag::Text(s)) => !s.is_empty(),
            _ => false,
        }
    }
    fn off(&self, name: &str) -> bool {
        self.flags.get(name) == Some(&Flag::Off)
    }
    /// A text flag that is not empty (`f.x && f.x !== true`).
    fn value(&self, name: &str) -> Option<&str> {
        self.text(name).filter(|s| !s.is_empty())
    }
}

/// `parseArgs`: `--name value` and `--name=value` give a text; a flag followed by another
/// flag or by nothing gives true; `--no-name` gives false; `--` ends the flags.
pub fn parse_args(argv: &[String]) -> Args {
    let mut out = Args::default();
    let mut i = 0;
    while let Some(a) = argv.get(i) {
        if a == "--" {
            out.positional.extend(argv.iter().skip(i + 1).cloned());
            break;
        }
        if a.starts_with("--") && a.len() > 2 {
            let body = a.get(2..).unwrap_or("");
            if let Some((k, v)) = body.split_once('=') {
                out.flags.insert(k.to_owned(), Flag::Text(v.to_owned()));
            } else if let Some(name) = body.strip_prefix("no-") {
                out.flags.insert(name.to_owned(), Flag::Off);
            } else {
                match argv.get(i + 1) {
                    Some(next) if !(next.starts_with("--") && next.len() > 2) => {
                        out.flags.insert(body.to_owned(), Flag::Text(next.clone()));
                        i += 1;
                    }
                    _ => {
                        out.flags.insert(body.to_owned(), Flag::On);
                    }
                }
            }
        } else {
            out.positional.push(a.clone());
        }
        i += 1;
    }
    out
}

/// `"a,b, c"` -> `[a, b, c]`; `--name` alone -> `[all]`.
fn list_flag(args: &Args, name: &str) -> Vec<String> {
    match args.flags.get(name) {
        Some(Flag::Text(s)) => s
            .split(',')
            .map(str::trim)
            .filter(|x| !x.is_empty())
            .map(str::to_owned)
            .collect(),
        Some(Flag::On) => vec!["all".to_owned()],
        _ => Vec::new(),
    }
}

fn fail(command: &str, e: &impl ToString) -> CliError {
    CliError::Fail {
        command: command.to_owned(),
        message: e.to_string(),
    }
}

/// Size text of the reference (`fmt`): MB with 2 decimals from 1 MiB, else KB with 1 decimal.
/// The rounding is the one of `toFixed` (half away from zero on the exact value).
pub fn fmt_size(n: i128) -> String {
    // n >= 1048576 is false for a negative n: a negative size is always in KB.
    let m = n.unsigned_abs();
    if n >= 1_048_576 {
        let k = (m * 100 + 524_288) / 1_048_576;
        return format!("{}.{:02} MB", k / 100, k % 100);
    }
    let k = (m * 10 + 512) / 1024;
    format!("{}{}.{} KB", if n < 0 { "-" } else { "" }, k / 10, k % 10)
}

/// Writes lines to the output.
fn put(out: &mut dyn Write, line: &str) -> Result<(), CliError> {
    writeln!(out, "{line}")?;
    Ok(())
}

/// The runtime: `--runtime <dir>`, else `TURBOUX_RUNTIME_DIR`, else the embedded scripts.
fn runtime(args: &Args) -> Result<Runtime, BuildError> {
    let dir = args
        .value("runtime")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("TURBOUX_RUNTIME_DIR").map(PathBuf::from));
    match dir {
        Some(d) => Runtime::from_dir(&d),
        None => Ok(Runtime::embedded()),
    }
}

/// `split` (see [`crate::split`]). Prints the report; returns 1 on conflicts.
pub fn split(argv: &[String], out: &mut dyn Write) -> Result<ExitCode, CliError> {
    split_code(argv, out).map(ExitCode::from)
}

/// [`split`] with the exit code as a number.
pub fn split_code(argv: &[String], out: &mut dyn Write) -> Result<u8, CliError> {
    let parsed = parse_args(argv);
    let Some(project_arg) = parsed.value("project") else {
        return Err(fail("split", &"missing --project <dir>"));
    };
    let opts = SplitOptions {
        from: parsed.value("from").map(PathBuf::from),
        project: PathBuf::from(project_arg),
        id: parsed.value("id").map(str::to_owned),
        title: parsed.value("title").map(str::to_owned),
        stage: parsed.value("stage").map(str::to_owned),
        assets: !parsed.off("assets"),
        dry_run: parsed.on("dry-run"),
        granularity: parsed.text("granularity").map(str::to_owned),
        groups: parsed.text("groups").map(PathBuf::from),
        ours: list_flag(&parsed, "ours"),
        theirs: list_flag(&parsed, "theirs"),
        set_source_path: parsed.on("set-source-path"),
        now: turboux_core::validate::now_iso(),
    };
    let report = split_project(&opts).map_err(|e| fail("split", &e))?;
    for l in &report.lines {
        put(out, l)?;
    }
    Ok(report.code)
}

/// `build` (see [`crate::build`]). Prints the report; returns 1 for `--exact --verify` on a page
/// that differs from the source.
pub fn build(argv: &[String], out: &mut dyn Write) -> Result<ExitCode, CliError> {
    build_code(argv, out).map(ExitCode::from)
}

/// [`build`] with the exit code as a number.
#[allow(clippy::too_many_lines)]
pub fn build_code(argv: &[String], out: &mut dyn Write) -> Result<u8, CliError> {
    let parsed = parse_args(argv);
    let Some(project) = parsed.value("project") else {
        return Err(fail("build", &"missing --project <dir>"));
    };
    let Some(out_arg) = parsed.value("out") else {
        return Err(fail("build", &"missing --out <path>"));
    };
    let project = load_project(&resolve_path(Path::new(project))).map_err(|e| fail("build", &e))?;
    let mode = if parsed.on("exact") {
        Mode::Exact
    } else if parsed.on("single") {
        Mode::Single
    } else {
        Mode::Dev
    };
    let lite = parsed.on("lite");
    if lite && mode != Mode::Single {
        return Err(fail("build", &"--lite needs --single"));
    }
    let target = resolve_path(Path::new(out_arg));
    let rt = runtime(&parsed).map_err(|e| fail("build", &e))?;
    let mut opts = BuildOptions::new(mode, &rt);
    opts.overlay = !parsed.off("overlay");
    opts.overrides = !parsed.off("overrides");
    opts.harness = parsed.on("harness");
    opts.lite = lite;
    opts.golden = parsed.text("golden").map(|g| resolve_path(Path::new(g)));
    let built = build_html(&project, &opts).map_err(|e| fail("build", &e))?;
    for w in &built.info.warnings {
        put(out, &format!("  warning: {w}"))?;
    }
    let html_name = Path::new(out_arg)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"));
    let file = if mode == Mode::Dev && !html_name {
        target.join("index.html")
    } else {
        target
    };
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| fail("build", &BuildError::io("write", parent, e)))?;
    }
    std::fs::write(&file, &built.html)
        .map_err(|e| fail("build", &BuildError::io("write", &file, e)))?;
    let size = built.html.len();
    let sha = sha256_hex(&built.html);
    let size_i = i128::try_from(size).unwrap_or(i128::MAX);
    put(
        out,
        &format!(
            "build {}{}: {}",
            mode.name(),
            if lite { " (lite)" } else { "" },
            file.display()
        ),
    )?;
    put(
        out,
        &format!("  size {size} bytes ({}), sha256 {sha}", fmt_size(size_i)),
    )?;
    let i = &built.info;
    match mode {
        Mode::Exact => {
            put(out, &format!("  source sha256 {}", i.source_sha256))?;
            put(
                out,
                if i.same_as_source {
                    "  identical to the source page"
                } else {
                    "  DIFFERS from the source page (parts were edited, or the split is stale)"
                },
            )?;
            if parsed.on("verify") && !i.same_as_source {
                return Ok(1);
            }
        }
        Mode::Dev => {
            let dir = file.parent().map(Path::to_path_buf).unwrap_or_default();
            let m = mirror_assets(&project, &dir).map_err(|e| fail("build", &e))?;
            put(
                out,
                &format!(
                    "  assets: {} files, {} ({} copied, {} removed)",
                    m.files,
                    fmt_size(i128::from(m.bytes)),
                    m.copied,
                    m.removed
                ),
            )?;
            put(
                out,
                &format!("  total {}", fmt_size(size_i + i128::from(m.bytes))),
            )?;
        }
        Mode::Single => {
            let a = i.assets.clone().unwrap_or_default();
            let skipped = if a.skipped_static.is_empty() {
                String::new()
            } else {
                format!(
                    ", {} static-only files not in the table",
                    a.skipped_static.len()
                )
            };
            put(
                out,
                &format!(
                    "  inline: {} scripts, {} static references; table: {} files ({} raw){skipped}",
                    a.inlined_scripts.len(),
                    a.statics,
                    a.files,
                    fmt_size(i128::from(a.bytes))
                ),
            )?;
            // Math.ceil(videoBytes * 4 / 3)
            let b64 = (i128::from(a.video_bytes) * 4 + 2) / 3;
            if lite {
                put(
                    out,
                    &format!(
                        "  lite: {} videos ({}) replaced by a placeholder clip; a full single file is about {}",
                        a.videos,
                        fmt_size(i128::from(a.video_bytes)),
                        fmt_size(size_i + b64)
                    ),
                )?;
            } else if a.videos > 0 {
                put(
                    out,
                    &format!(
                        "  videos: {} ({}); a --lite build is about {}",
                        a.videos,
                        fmt_size(i128::from(a.video_bytes)),
                        fmt_size(size_i - b64)
                    ),
                )?;
            }
        }
    }
    if mode != Mode::Exact {
        let ovr = i.overrides.map_or_else(
            || "left out (--no-overrides)".to_owned(),
            |n| format!("{n} record(s)"),
        );
        let comps = i
            .components
            .map_or_else(|| "none".to_owned(), |n| n.to_string());
        let toks = i
            .tokens
            .map_or_else(|| "none".to_owned(), |n| n.to_string());
        put(
            out,
            &format!("  overrides: {ovr}; components: {comps}; tokens: {toks}"),
        )?;
    }
    Ok(0)
}

/// Runs a command by name (`args[0]`): `split` or `build`. Unknown command: exit code 2.
pub fn run(argv: &[String], out: &mut dyn Write) -> Result<ExitCode, CliError> {
    run_code(argv, out).map(ExitCode::from)
}

/// [`run`] with the exit code as a number.
pub fn run_code(argv: &[String], out: &mut dyn Write) -> Result<u8, CliError> {
    let (name, rest) = argv
        .split_first()
        .map_or(("help", &[][..]), |(n, r)| (n.as_str(), r));
    match name {
        "split" => split_code(rest, out),
        "build" => build_code(rest, out),
        _ => {
            put(
                out,
                &format!("unknown command \"{name}\". Commands: split, build."),
            )?;
            Ok(2)
        }
    }
}

/// One line of `turboux help` for `split`.
pub const SPLIT_DESCRIBE: &str =
    "Split a single-file HTML page into a project folder (re-runnable, reports changes)";

/// Usage text of `split` (the text of the reference).
pub const SPLIT_USAGE: &str = "tux split [--from <page.html>] --project <dir> [--id <id>] [--title <text>] [--stage <selector>] [--no-assets] [--dry-run]
    [--granularity file|declaration] [--groups <split.groups.json>] [--ours f,f|all] [--theirs f,f|all] [--set-source-path]
  --from          the page; default: project.json source.path
  --no-assets     do not copy the asset folders (assetDirs) next to the page
  --dry-run       check and report, write nothing
  --granularity   file (default: one file per inline block) or declaration (each script cut at its
                  top-level statements, grouped by <project>/split.groups.json; see lib/chunks.mjs).
                  Default: the granularity of the last split.
  --ours, --theirs  resolve conflicts (file changed in the project AND in the page since the last split):
                  keep the project file, or take the page. A file is named by its path, its file name or \"all\".
  --set-source-path  write the absolute --from path into project.json source.path";

/// One line of `turboux help` for `build`.
pub const BUILD_DESCRIBE: &str =
    "Build a project: --exact page, dev folder, or --single offline HTML file";

/// Usage text of `build` (the text of the reference).
pub const BUILD_USAGE: &str = "tux build --project <dir> --exact --out <file.html> [--verify]
tux build --project <dir> --out <folder> [--no-overlay] [--no-overrides] [--harness] [--golden <dir>]
tux build --project <dir> --single --out <file.html> [--lite] [--no-overlay] [--no-overrides] [--harness] [--golden <dir>]
  --verify        with --exact: exit 1 when the sha256 differs from project.source.sha256
  --no-overrides  leave PROJ/overrides.json out (--exact never has it)
  --golden <dir>  golden folder whose index.json gives the state keys of the screen table
                  (default PROJ/golden; without it the table has no keys)";

fn command_error(e: CliError) -> turboux_core::command::CommandError {
    use turboux_core::command::CommandError;
    match e {
        CliError::Fail { message, .. } => CommandError::Fail(message),
        CliError::Output(e) => CommandError::Output(e),
    }
}

fn split_command(
    args: &[String],
    out: &mut dyn Write,
) -> Result<u8, turboux_core::command::CommandError> {
    split_code(args, out).map_err(command_error)
}

fn build_command(
    args: &[String],
    out: &mut dyn Write,
) -> Result<u8, turboux_core::command::CommandError> {
    build_code(args, out).map_err(command_error)
}

/// The commands of this crate for the `turboux` binary: `split` and `build`.
pub fn commands() -> Vec<turboux_core::command::Command> {
    use turboux_core::command::Command;
    vec![
        Command {
            name: "split",
            describe: SPLIT_DESCRIBE,
            usage: SPLIT_USAGE,
            run: split_command,
        },
        Command {
            name: "build",
            describe: BUILD_DESCRIBE,
            usage: BUILD_USAGE,
            run: build_command,
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn args_like_the_reference() {
        let p = parse_args(&a(&[
            "x", "--a", "1", "--b", "--c=2", "--no-d", "--", "--f",
        ]));
        assert_eq!(p.positional, vec!["x", "--f"]);
        assert_eq!(p.flags.get("a"), Some(&Flag::Text("1".into())));
        assert_eq!(p.flags.get("b"), Some(&Flag::On));
        assert_eq!(p.flags.get("c"), Some(&Flag::Text("2".into())));
        assert_eq!(p.flags.get("d"), Some(&Flag::Off));
        let q = parse_args(&a(&["--e", "--", "--f"]));
        assert_eq!(q.flags.get("e"), Some(&Flag::Text("--".into())));
    }

    #[test]
    fn sizes_like_to_fixed() {
        assert_eq!(fmt_size(0), "0.0 KB");
        assert_eq!(fmt_size(1536), "1.5 KB");
        assert_eq!(fmt_size(51), "0.0 KB");
        assert_eq!(fmt_size(52), "0.1 KB");
        assert_eq!(fmt_size(1_048_576), "1.00 MB");
        assert_eq!(fmt_size(1_053_819), "1.01 MB");
        assert_eq!(fmt_size(-2048), "-2.0 KB");
        assert_eq!(fmt_size(-5_242_880), "-5120.0 KB");
    }
}
