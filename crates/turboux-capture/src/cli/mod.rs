//! The commands of this crate, for the `turboux` binary: one function per command with the
//! signature `run(args, out) -> Result<ExitCode, CliError>`.
//!
//! | Command | Function |
//! |---|---|
//! | `golden capture / compare / list` | [`golden::run`] |
//! | `components capture` (browser part of `components extract`) | [`components::run`] |
//! | `intake check` | [`intake::run`] |
//! | `overrides verify` | [`overrides::run`] |
//!
//! Exit codes of the reference: 0 = success, 1 = failure (a [`CliError`] or a failed check),
//! 2 = usage shown with no subcommand. Log lines go to `out`; the caller prints a [`CliError`]
//! as `turboux <command>: <message>` on stderr.

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;

pub mod args;
pub mod components;
pub mod golden;
pub mod intake;
pub mod overrides;

/// A command failure: the message for stderr. Exit code 1.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct CliError(pub String);

impl From<crate::CaptureError> for CliError {
    fn from(e: crate::CaptureError) -> Self {
        CliError(e.to_string())
    }
}

impl From<turboux_core::CoreError> for CliError {
    fn from(e: turboux_core::CoreError) -> Self {
        CliError(e.to_string())
    }
}

/// Result of a command: the exit code number.
pub type CliResult = Result<u8, CliError>;

/// Converts a command result to an exit code and prints the error, the way the `turboux`
/// binary does: `turboux <command>: <message>` on stderr, exit 1.
pub fn finish(command: &str, r: CliResult) -> ExitCode {
    match r {
        Ok(c) => ExitCode::from(c),
        Err(e) => {
            eprintln!("turboux {command}: {e}");
            ExitCode::from(1)
        }
    }
}

/// Writes one log line to `out`. A broken output stream is not a command failure.
pub(crate) fn say(out: &mut dyn Write, line: &str) {
    let _ = writeln!(out, "{line}");
}

/// The current folder (paths of the command line are relative to it).
pub(crate) fn cwd() -> Result<PathBuf, CliError> {
    std::env::current_dir().map_err(|e| CliError(format!("current folder: {e}")))
}

/// A single-thread async runtime for one command.
pub(crate) fn runtime() -> Result<tokio::runtime::Runtime, CliError> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| CliError(format!("async runtime: {e}")))
}
