//! `turboux-cli`: the `turboux` command line.
//!
//! One binary for the tooling commands of a TurboUX live project, with the command names,
//! flags, messages and exit codes of the JavaScript reference dispatcher (`tux/bin/tux.mjs`,
//! `tux/commands/help.mjs`):
//!
//! - `turboux <command> [subcommand] [flags]`; no command runs `help`;
//! - `turboux help` lists the commands, `turboux help <command>` prints the usage;
//! - a bad or unknown command name exits with code 2;
//! - a failure prints `turboux <command>: <message>` on the error stream and exits with 1;
//! - results go to the standard output, with LF line ends.
//!
//! The commands come from the tooling crates through [`turboux_core::command::Command`]: each
//! crate exposes `cli::commands()`, and [`registry::builtin`] puts the lists together. A crate
//! that arrives later (the capture and live crates) adds its list under a cargo feature; the
//! dispatcher does not change.

#![forbid(unsafe_code)]

pub mod lint_source;
pub mod registry;

use std::io::Write;

use turboux_core::command::{Command, CommandError};

pub use registry::Registry;

/// The tool name and version (`turboux 0.1.0`).
pub fn version() -> String {
    format!("turboux {}", env!("CARGO_PKG_VERSION"))
}

/// The exit codes, as `turboux help` prints them.
pub const EXIT_CODES: &str = "Exit codes:
  0  done
  1  the command failed (message on the error stream), or a check failed (lint, verify, conflicts)
  2  unknown command or bad command name";

/// True when a word is a flag of the reference parser (`--name`, more than two characters).
fn is_flag(word: &str) -> bool {
    word.starts_with("--") && word.len() > 2
}

/// The index of the first positional word, with the rules of `parseArgs`: `--name value`
/// takes the next word unless it is a flag, `--name=value` and `--no-name` take none, `--`
/// makes every later word positional.
pub fn first_positional(argv: &[String]) -> Option<usize> {
    let mut i = 0;
    while let Some(a) = argv.get(i) {
        if a == "--" {
            return (i + 1 < argv.len()).then_some(i + 1);
        }
        if is_flag(a) {
            let body = a.get(2..).unwrap_or("");
            if !body.contains('=')
                && !body.starts_with("no-")
                && argv.get(i + 1).is_some_and(|n| !is_flag(n))
            {
                i += 1;
            }
            i += 1;
            continue;
        }
        return Some(i);
    }
    None
}

/// The command name and the other words. Removing the name keeps the parse of the other
/// words: the word before a positional word never takes it as a value.
fn split_command(argv: &[String]) -> (Option<&str>, Vec<String>) {
    match first_positional(argv) {
        Some(i) => {
            let rest = argv
                .iter()
                .enumerate()
                .filter(|(k, _)| *k != i)
                .map(|(_, w)| w.clone())
                .collect();
            (argv.get(i).map(String::as_str), rest)
        }
        None => (None, argv.to_vec()),
    }
}

/// `^[a-z][a-z0-9-]*$`.
fn good_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Usage lines of the reference start with `tux `: the binary prints its own name.
fn own_name(text: &str) -> String {
    text.lines()
        .map(|l| match l.strip_prefix("tux ") {
            Some(rest) => format!("turboux {rest}"),
            None => match l.strip_prefix("  tux ") {
                Some(rest) => format!("  turboux {rest}"),
                None => l.to_owned(),
            },
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// `help` and `help <command>` (`tux/commands/help.mjs`).
fn help(reg: &Registry, args: &[String], out: &mut dyn Write) -> Result<u8, CommandError> {
    let want = first_positional(args).and_then(|i| args.get(i));
    if let Some(want) = want {
        let Some(c) = reg.get(want) else {
            return Err(CommandError::fail(format!("unknown command \"{want}\"")));
        };
        writeln!(out, "turboux {}: {}", c.name, c.describe)?;
        if !c.usage.is_empty() {
            writeln!(out, "\n{}", own_name(c.usage))?;
        }
        return Ok(0);
    }
    writeln!(
        out,
        "Usage: turboux <command> [subcommand] [--project <dir>] [--flag value]\n"
    )?;
    writeln!(out, "Commands:")?;
    let list = reg.listed();
    let w = list.iter().map(|c| c.name.len()).max().unwrap_or(0);
    for c in &list {
        writeln!(out, "  {:<w$}  {}", c.name, c.describe)?;
    }
    writeln!(
        out,
        "\n{EXIT_CODES}\n\nturboux --version prints the version."
    )?;
    Ok(0)
}

/// The `help` command entry (its function is never called: the dispatcher handles `help`
/// because it needs the registry).
pub fn help_entry() -> Command {
    // The signature is the one of every command.
    #[allow(clippy::unnecessary_wraps)]
    fn unused(_: &[String], _: &mut dyn Write) -> Result<u8, CommandError> {
        Ok(0)
    }
    Command {
        name: "help",
        describe: "List the commands (turboux help <command> shows its usage)",
        usage: "",
        run: unused,
    }
}

/// Runs the binary on its arguments (without the program name). Results go to `out`, messages
/// to `err`. Returns the exit code. No input makes it panic: every failure is a value.
pub fn run(reg: &Registry, argv: &[String], out: &mut dyn Write, err: &mut dyn Write) -> u8 {
    let (name, rest) = split_command(argv);
    if name.is_none() && argv.iter().any(|a| a == "--version") {
        return match writeln!(out, "{}", version()) {
            Ok(()) => 0,
            Err(_) => 1,
        };
    }
    let name = name.unwrap_or("help");
    if !good_name(name) {
        let _ = writeln!(err, "turboux: bad command name \"{name}\"");
        return 2;
    }
    let result = if name == "help" {
        help(reg, &rest, out)
    } else {
        let sub = first_positional(&rest).and_then(|i| rest.get(i));
        let command = sub
            .and_then(|s| reg.get_sub(name, s))
            .or_else(|| reg.get(name));
        let Some(command) = command else {
            let _ = writeln!(
                err,
                "turboux: unknown command \"{name}\". Run \"turboux help\"."
            );
            return 2;
        };
        (command.run)(&rest, out)
    };
    // The results are written before the message, as the reference prints them.
    let flushed = out.flush();
    match result {
        Ok(code) => {
            if let Err(e) = flushed {
                let _ = writeln!(err, "turboux {name}: output failed: {e}");
                return 1;
            }
            code
        }
        Err(e) => {
            let _ = writeln!(err, "turboux {name}: {e}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(s: &[&str]) -> Vec<String> {
        s.iter().map(|x| (*x).to_owned()).collect()
    }

    fn call(argv: &[&str]) -> (u8, String, String) {
        let reg = registry::builtin();
        let mut out = Vec::new();
        let mut err = Vec::new();
        let code = run(&reg, &words(argv), &mut out, &mut err);
        (
            code,
            String::from_utf8(out).unwrap(),
            String::from_utf8(err).unwrap(),
        )
    }

    #[test]
    fn the_command_is_the_first_positional_word() {
        assert_eq!(
            first_positional(&words(&["--project", "p", "lint"])),
            Some(2)
        );
        assert_eq!(first_positional(&words(&["--a=b", "lint"])), Some(1));
        assert_eq!(first_positional(&words(&["--no-x", "lint"])), Some(1));
        assert_eq!(first_positional(&words(&["--a", "--b", "c"])), None);
        assert_eq!(first_positional(&words(&["--", "lint"])), Some(1));
        assert_eq!(first_positional(&words(&["--"])), None);
        assert_eq!(first_positional(&words(&["-", "x"])), Some(0));
        let argv = words(&["--project", "p", "lint", "--quiet"]);
        let (name, rest) = split_command(&argv);
        assert_eq!(name, Some("lint"));
        assert_eq!(rest, words(&["--project", "p", "--quiet"]));
    }

    #[test]
    fn help_lists_every_command_in_name_order() {
        let (code, out, err) = call(&[]);
        assert_eq!(code, 0, "{err}");
        assert!(out.starts_with("Usage: turboux <command>"));
        let names: Vec<&str> = out
            .lines()
            .skip_while(|l| *l != "Commands:")
            .skip(1)
            .take_while(|l| !l.is_empty())
            .filter_map(|l| l.split_whitespace().next())
            .collect();
        let mut sorted = names.clone();
        sorted.sort_unstable();
        assert_eq!(names, sorted);
        for n in [
            "build",
            "components",
            "concept",
            "feedback",
            "flow",
            "freeze",
            "golden",
            "help",
            "intake",
            "kit",
            "lint",
            "overrides",
            "provenance",
            "scene",
            "serve",
            "split",
            "tokens",
            "tracker",
            "unreal",
        ] {
            assert!(names.contains(&n), "{n} missing in {names:?}");
        }
        assert!(out.contains("Exit codes:"));
        let (code, out, _) = call(&["help", "lint"]);
        assert_eq!(code, 0);
        assert!(out.starts_with("turboux lint: Lint a project"));
        assert!(out.contains("\nturboux lint --project <dir>"));
    }

    #[test]
    fn bad_and_unknown_names_exit_with_2() {
        assert_eq!(
            call(&["nope"]),
            (
                2,
                String::new(),
                "turboux: unknown command \"nope\". Run \"turboux help\".\n".to_owned()
            )
        );
        assert_eq!(
            call(&["Nope"]),
            (
                2,
                String::new(),
                "turboux: bad command name \"Nope\"\n".to_owned()
            )
        );
        let (code, _, err) = call(&["help", "nope"]);
        assert_eq!(code, 1);
        assert_eq!(err, "turboux help: unknown command \"nope\"\n");
    }

    #[test]
    fn version_and_missing_parts() {
        assert_eq!(call(&["--version"]).1, format!("{}\n", version()));
        let (code, _, err) = call(&["golden", "capture"]);
        assert_eq!(code, 1);
        assert!(
            err.starts_with("turboux golden: not available in this build"),
            "{err}"
        );
        let (code, _, err) = call(&["overrides", "verify", "--project", "x"]);
        assert_eq!(code, 1);
        assert!(
            err.starts_with("turboux overrides: not available in this build"),
            "{err}"
        );
        let (code, _, err) = call(&["serve", "--project", "x"]);
        assert_eq!(code, 1);
        assert!(err.contains("not available in this build"), "{err}");
    }
}
