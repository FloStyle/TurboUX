//! Command line of the contract tools, with the commands, flags, messages and exit codes of
//! the reference (`tux freeze`, `scene`, `unreal`, `overrides list`, `concept diff`, `kit`,
//! `flow`, `tracker`, `feedback`).
//!
//! Each command has `run(args, out)`: `args` are the words after the command name, `out`
//! receives the lines that the reference prints with `console.log`. A failure of the reference
//! (`ctx.fail`, exit 1) is [`CliError::Fail`]: the binary prints `turboux <command>: <message>`
//! on the error stream and exits with 1.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::freeze::LintSource;

pub mod concept;
pub mod feedback;
pub mod flow;
pub mod freeze;
pub mod kit;
pub mod overrides;
pub mod scene;
pub mod tracker;
pub mod unreal;

/// Exit code of a command.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ExitCode(pub u8);

impl From<ExitCode> for std::process::ExitCode {
    fn from(c: ExitCode) -> Self {
        std::process::ExitCode::from(c.0)
    }
}

/// Error of a command.
#[derive(Debug, thiserror::Error)]
pub enum CliError {
    /// The command stops with this message (exit code 1).
    #[error("{0}")]
    Fail(String),
    /// Writing to the output failed.
    #[error("output: {0}")]
    Output(#[from] std::io::Error),
}

impl From<crate::Error> for CliError {
    fn from(e: crate::Error) -> Self {
        CliError::Fail(e.to_string())
    }
}

impl From<turboux_core::CoreError> for CliError {
    fn from(e: turboux_core::CoreError) -> Self {
        CliError::Fail(e.to_string())
    }
}

/// Result of a command.
pub type CliResult = Result<ExitCode, CliError>;

/// A flag value (`parseArgs` of the reference).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Flag {
    /// `--name value` or `--name=value`.
    Text(String),
    /// `--name` with no value.
    On,
    /// `--no-name`.
    Off,
}

/// Parsed words: positional words and flags.
#[derive(Clone, Debug, Default)]
pub struct Args {
    /// Positional words.
    pub pos: Vec<String>,
    /// Flags by name.
    pub flags: HashMap<String, Flag>,
}

impl Args {
    /// Parses words: `--name value` and `--name=value` give text; a flag followed by another
    /// flag or by nothing is on; `--no-name` is off; `--` ends flag parsing.
    pub fn parse(argv: &[String]) -> Args {
        let mut out = Args::default();
        let mut i = 0;
        while let Some(a) = argv.get(i) {
            if a == "--" {
                out.pos.extend(argv.iter().skip(i + 1).cloned());
                break;
            }
            if let Some(body) = a.strip_prefix("--").filter(|b| !b.is_empty()) {
                if let Some((k, v)) = body.split_once('=') {
                    out.flags.insert(k.to_owned(), Flag::Text(v.to_owned()));
                } else if let Some(k) = body.strip_prefix("no-") {
                    out.flags.insert(k.to_owned(), Flag::Off);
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
                out.pos.push(a.clone());
            }
            i += 1;
        }
        out
    }

    /// The text of a flag (`typeof f[k] === 'string'`).
    pub fn text(&self, k: &str) -> Option<&str> {
        match self.flags.get(k) {
            Some(Flag::Text(t)) => Some(t),
            _ => None,
        }
    }

    /// A flag is given and truthy (text that is not empty, or on).
    pub fn truthy(&self, k: &str) -> bool {
        match self.flags.get(k) {
            Some(Flag::Text(t)) => !t.is_empty(),
            Some(Flag::On) => true,
            _ => false,
        }
    }

    /// A flag is present (`f[k] !== undefined`).
    pub fn has(&self, k: &str) -> bool {
        self.flags.contains_key(k)
    }

    /// `Number(f[k])` of a present flag.
    pub fn number(&self, k: &str) -> Option<f64> {
        self.flags.get(k).map(|f| match f {
            Flag::Text(t) => crate::project::js_number(t),
            Flag::On => 1.0,
            Flag::Off => 0.0,
        })
    }

    /// Positional word `i`.
    pub fn arg(&self, i: usize) -> Option<&str> {
        self.pos.get(i).map(String::as_str)
    }
}

/// What a command needs from its caller.
pub struct Context<'a> {
    /// Folder that relative paths start from.
    pub cwd: PathBuf,
    /// Lint engine of `freeze` (none: the findings of `--lint-json`, else no finding).
    pub lint: Option<&'a dyn LintSource>,
    /// Fixed date for tests (none: now).
    pub date: Option<String>,
    /// Tool name written in contracts.
    pub tool: String,
}

impl Context<'_> {
    /// The context of a process: the current folder, the date of now.
    pub fn process() -> Context<'static> {
        Context {
            cwd: std::env::current_dir().unwrap_or_default(),
            lint: None,
            date: None,
            tool: crate::freeze::tool_name(),
        }
    }

    /// A path of the command line, from the current folder.
    pub fn path(&self, p: &str) -> PathBuf {
        let joined = self.cwd.join(p);
        std::path::absolute(&joined).unwrap_or(joined)
    }

    /// The date of the run (ISO).
    pub fn now(&self) -> String {
        self.date
            .clone()
            .unwrap_or_else(turboux_core::validate::now_iso)
    }
}

/// Writes one line.
pub fn log(out: &mut dyn Write, line: &str) -> Result<(), CliError> {
    out.write_all(line.as_bytes())?;
    out.write_all(b"\n")?;
    Ok(())
}

/// A failure.
pub fn fail<T>(msg: impl Into<String>) -> Result<T, CliError> {
    Err(CliError::Fail(msg.into()))
}

/// Writes an output file named on the command line (its folder is made).
pub fn write_out(path: &Path, bytes: &[u8]) -> Result<(), CliError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| crate::Error::io("create folder", parent, e))?;
    }
    std::fs::write(path, bytes).map_err(|e| crate::Error::io("write", path, e))?;
    Ok(())
}

/// The command names of this crate.
pub const COMMANDS: [&str; 9] = [
    "freeze",
    "scene",
    "unreal",
    "overrides",
    "concept",
    "kit",
    "flow",
    "tracker",
    "feedback",
];

/// Runs a command by name with the process context. `argv` starts with the command name.
pub fn run(argv: &[String], out: &mut dyn Write) -> CliResult {
    run_in(&Context::process(), argv, out)
}

/// Runs a command by name in a context. Exit code 2 for an unknown command.
pub fn run_in(ctx: &Context<'_>, argv: &[String], out: &mut dyn Write) -> CliResult {
    let Some((name, rest)) = argv.split_first() else {
        return fail("missing command");
    };
    match name.as_str() {
        "freeze" => freeze::run_in(ctx, rest, out),
        "scene" => scene::run_in(ctx, rest, out),
        "unreal" => unreal::run_in(ctx, rest, out),
        "overrides" => overrides::run_in(ctx, rest, out),
        "concept" => concept::run_in(ctx, rest, out),
        "kit" => kit::run_in(ctx, rest, out),
        "flow" => flow::run_in(ctx, rest, out),
        "tracker" => tracker::run_in(ctx, rest, out),
        "feedback" => feedback::run_in(ctx, rest, out),
        other => {
            log(out, &format!("unknown command \"{other}\""))?;
            Ok(ExitCode(2))
        }
    }
}

/// Opens the project of `--project`.
pub fn project_of(ctx: &Context<'_>, a: &Args) -> Result<crate::project::Project, CliError> {
    let Some(p) = a.text("project") else {
        return fail("--project <dir> is required");
    };
    Ok(crate::project::Project::open(&ctx.path(p))?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(s: &[&str]) -> Vec<String> {
        s.iter().map(|x| (*x).to_owned()).collect()
    }

    #[test]
    fn args_parse_like_the_reference() {
        let a = Args::parse(&words(&[
            "diff",
            "--project",
            "p",
            "--all",
            "--no-x",
            "--k=v",
            "--",
            "--z",
        ]));
        assert_eq!(a.pos, words(&["diff", "--z"]));
        assert_eq!(a.text("project"), Some("p"));
        assert_eq!(a.flags.get("all"), Some(&Flag::On));
        assert_eq!(a.flags.get("x"), Some(&Flag::Off));
        assert_eq!(a.text("k"), Some("v"));
        let b = Args::parse(&words(&["--a", "--b", "c"]));
        assert_eq!(b.flags.get("a"), Some(&Flag::On));
        assert_eq!(b.text("b"), Some("c"));
    }
}
