//! The command registry type of the `turboux` binary.
//!
//! Each tooling crate exposes `cli::commands()`, a list of [`Command`] values. The `turboux`
//! binary puts the lists of the crates it is built with into one registry and dispatches by
//! name. A crate adds a command by adding it to its list: the dispatcher does not change.
//!
//! A command can also handle one subcommand only: its name is `"<command> <subcommand>"`
//! (for example `"overrides verify"`). The dispatcher tries that name first, then the command
//! name. The help list shows only the names with no space.

use std::io::Write;

/// The failure of a command.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum CommandError {
    /// The command stops with this message for the user. The binary prints
    /// `turboux <command>: <message>` on the error stream and exits with code 1.
    #[error("{0}")]
    Fail(String),
    /// The output stream failed (for example a closed pipe). Exit code 1.
    #[error("output failed: {0}")]
    Output(#[from] std::io::Error),
}

impl CommandError {
    /// A failure with a message.
    pub fn fail(message: impl Into<String>) -> Self {
        CommandError::Fail(message.into())
    }
}

/// The function of a command: the arguments after the command name, the output stream for
/// the results. It returns the exit code (0 done, 1 a check failed) or a failure.
pub type RunFn = fn(&[String], &mut dyn Write) -> Result<u8, CommandError>;

/// One command of the `turboux` binary.
#[derive(Clone, Copy, Debug)]
pub struct Command {
    /// The command name (`lint`), or `"<command> <subcommand>"` for a command that handles
    /// one subcommand of another command.
    pub name: &'static str,
    /// One line for the help list.
    pub describe: &'static str,
    /// The usage text of `turboux help <command>` (empty: none).
    pub usage: &'static str,
    /// The function.
    pub run: RunFn,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(_: &[String], out: &mut dyn Write) -> Result<u8, CommandError> {
        writeln!(out, "ok")?;
        Ok(0)
    }

    #[test]
    fn a_command_runs_and_fails_with_a_message() {
        let c = Command {
            name: "x",
            describe: "d",
            usage: "",
            run: ok,
        };
        let mut out = Vec::new();
        assert_eq!((c.run)(&[], &mut out).ok(), Some(0));
        assert_eq!(out, b"ok\n");
        assert_eq!(CommandError::fail("bad").to_string(), "bad");
    }
}
