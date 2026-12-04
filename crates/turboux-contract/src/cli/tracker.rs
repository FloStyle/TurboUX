//! `tracker` command.

use std::io::Write;

use super::{CliResult, Context};

/// Runs the command in a context.
pub fn run_in(_ctx: &Context<'_>, _args: &[String], _out: &mut dyn Write) -> CliResult {
    super::fail("not ported yet")
}
