//! Command line entry points: `lint`, `tokens`, `components`, `provenance`.
//!
//! Each command has `run(args, out)`: `args` are the arguments after the command name, `out`
//! receives the text that the reference prints on standard output. A failure that the
//! reference prints on standard error (`tux <command>: <message>`, exit 1) comes back as a
//! [`CliError`]; the caller prints it with its own tool name. Flags, messages and exit codes are
//! those of the reference.

pub mod components;
pub mod lint;
pub mod provenance;
pub mod tokens;

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use crate::error::LintError;

/// A failure of a command: the message of the reference, exit code 1.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum CliError {
    /// A usage or data failure with the message of the reference (`ctx.fail`).
    #[error("{0}")]
    Fail(String),
    /// An error of the tools.
    #[error(transparent)]
    Lint(#[from] LintError),
    /// Standard output could not be written.
    #[error("output failed: {0}")]
    Output(#[from] std::io::Error),
}

impl From<turboux_core::CoreError> for CliError {
    fn from(e: turboux_core::CoreError) -> Self {
        CliError::Lint(LintError::Core(e))
    }
}

/// Result of a command.
pub type CliResult<T> = Result<T, CliError>;

/// The value of a flag (`parseArgs` of the reference).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Flag {
    /// `--name value` or `--name=value`.
    Text(String),
    /// `--name` followed by another flag or by nothing.
    On,
    /// `--no-name`.
    Off,
}

/// Parsed arguments: positional values and flags (a later flag wins).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Args {
    /// Positional values.
    pub positional: Vec<String>,
    /// Flags by name.
    pub flags: HashMap<String, Flag>,
}

impl Args {
    /// Parses an argument list: `--name value`, `--name=value`, `--name` (on), `--no-name` (off),
    /// `--` ends the flags.
    pub fn parse(argv: &[String]) -> Args {
        let mut out = Args::default();
        let mut i = 0;
        while let Some(a) = argv.get(i) {
            if a == "--" {
                out.positional.extend(argv.iter().skip(i + 1).cloned());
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
                out.positional.push(a.clone());
            }
            i += 1;
        }
        out
    }

    /// A flag given with a text value.
    pub fn text(&self, name: &str) -> Option<&str> {
        match self.flags.get(name) {
            Some(Flag::Text(t)) => Some(t),
            _ => None,
        }
    }

    /// A flag that is on or has a non-empty value (JavaScript truthiness).
    pub fn on(&self, name: &str) -> bool {
        match self.flags.get(name) {
            Some(Flag::On) => true,
            Some(Flag::Text(t)) => !t.is_empty(),
            _ => false,
        }
    }

    /// `--no-name` was given.
    pub fn off(&self, name: &str) -> bool {
        matches!(self.flags.get(name), Some(Flag::Off))
    }

    /// `parseList`: `a,b, c` gives three names; no value gives none.
    pub fn list(&self, name: &str) -> Vec<String> {
        self.text(name)
            .map(|t| {
                t.split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    }

    /// A path flag, absolute (`path.resolve(cwd, value)`).
    pub fn path(&self, name: &str) -> Option<PathBuf> {
        self.text(name)
            .map(|t| crate::project::absolute(Path::new(t)))
    }
}

/// Writes one line to the output.
pub(crate) fn say(out: &mut dyn Write, line: &str) -> CliResult<()> {
    out.write_all(line.as_bytes())?;
    out.write_all(b"\n")?;
    Ok(())
}

/// Prints the usage and fails with a message (`ctx.log(usage); ctx.fail(msg)`).
pub(crate) fn usage_fail(out: &mut dyn Write, usage: &str, message: &str) -> CliError {
    match say(out, usage) {
        Ok(()) => CliError::Fail(message.to_owned()),
        Err(e) => e,
    }
}

/// Runs a command by name (`lint`, `tokens`, `components`, `provenance`) and returns its exit
/// code. An unknown name fails.
pub fn run_command(name: &str, args: &[String], out: &mut dyn Write) -> CliResult<u8> {
    match name {
        "lint" => lint::run_code(args, out),
        "tokens" => tokens::run_code(args, out),
        "components" => components::run_code(args, out),
        "provenance" => provenance::run_code(args, out),
        other => Err(CliError::Fail(format!("unknown command \"{other}\""))),
    }
}

fn command_error(e: CliError) -> turboux_core::command::CommandError {
    use turboux_core::command::CommandError;
    match e {
        CliError::Fail(m) => CommandError::Fail(m),
        CliError::Output(e) => CommandError::Output(e),
        other => CommandError::Fail(other.to_string()),
    }
}

fn lint_command(
    args: &[String],
    out: &mut dyn Write,
) -> Result<u8, turboux_core::command::CommandError> {
    lint::run_code(args, out).map_err(command_error)
}

fn tokens_command(
    args: &[String],
    out: &mut dyn Write,
) -> Result<u8, turboux_core::command::CommandError> {
    tokens::run_code(args, out).map_err(command_error)
}

fn components_command(
    args: &[String],
    out: &mut dyn Write,
) -> Result<u8, turboux_core::command::CommandError> {
    components::run_code(args, out).map_err(command_error)
}

fn provenance_command(
    args: &[String],
    out: &mut dyn Write,
) -> Result<u8, turboux_core::command::CommandError> {
    provenance::run_code(args, out).map_err(command_error)
}

/// The commands of this crate for the `turboux` binary, with the one-line descriptions of the
/// reference help: `lint`, `tokens`, `components` (data part), `provenance`.
pub fn commands() -> Vec<turboux_core::command::Command> {
    use turboux_core::command::Command;
    vec![
        Command {
            name: "lint",
            describe: "Lint a project: grid, navigation, tokens, strings, asset provenance, ID coverage (ratchet baseline)",
            usage: lint::USAGE,
            run: lint_command,
        },
        Command {
            name: "tokens",
            describe: "Token registry: extract the colors, font sizes, radii and font families of the sources",
            usage: tokens::USAGE,
            run: tokens_command,
        },
        Command {
            name: "components",
            describe: "Component registry: mapped components of the ID maps, repeated unmapped clusters, sanitized templates",
            usage: components::USAGE,
            run: components_command,
        },
        Command {
            name: "provenance",
            describe: "Provenance coverage: list asset files with no rule, add \"unknown\" rules with a hint (fill)",
            usage: provenance::USAGE,
            run: provenance_command,
        },
    ]
}

/// The command names of this crate.
pub const COMMANDS: [&str; 4] = ["lint", "tokens", "components", "provenance"];

/// Converts a code to a process exit code.
pub fn exit(code: u8) -> ExitCode {
    ExitCode::from(code)
}

/// The date of a run (`new Date().toISOString()`).
pub(crate) fn now() -> String {
    turboux_core::validate::now_iso()
}
