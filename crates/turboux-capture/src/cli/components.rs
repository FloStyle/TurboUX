//! `components` command.

use std::io::Write;
use std::process::ExitCode;

use super::CliError;

/// Runs the command.
pub fn run(_args: &[String], _out: &mut dyn Write) -> Result<ExitCode, CliError> {
    Err(CliError("not ready".to_owned()))
}

/// [`run`] with the exit code as a number.
pub fn run_code(_args: &[String], _out: &mut dyn Write) -> super::CliResult {
    Err(CliError("not ready".to_owned()))
}
