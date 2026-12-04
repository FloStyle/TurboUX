//! The command registry of the binary and the commands that the binary adds itself.
//!
//! [`builtin`] registers, in order: the commands of `turboux-build`, `turboux-lint` and
//! `turboux-contract`; the commands that need two crates (`freeze` with the lint engine,
//! `components` with the capture message); `help`; the commands of the capture and live
//! crates when their features are on, else a stub that says "not available in this build". A
//! later registration replaces an earlier one with the same name.

use std::collections::BTreeMap;
use std::io::Write;

use turboux_core::command::{Command, CommandError};

/// Commands by name. A name with a space (`"overrides verify"`) handles one subcommand.
#[derive(Clone, Debug, Default)]
pub struct Registry {
    commands: BTreeMap<&'static str, Command>,
}

impl Registry {
    /// An empty registry.
    pub fn new() -> Self {
        Registry::default()
    }

    /// Adds a command; it replaces a command with the same name.
    pub fn register(&mut self, command: Command) {
        self.commands.insert(command.name, command);
    }

    /// Adds every command of a list (`cli::commands()` of a crate).
    pub fn extend(&mut self, list: impl IntoIterator<Item = Command>) {
        for c in list {
            self.register(c);
        }
    }

    /// The command of a name.
    pub fn get(&self, name: &str) -> Option<&Command> {
        self.commands.get(name)
    }

    /// The command that handles one subcommand (`"<name> <sub>"`).
    pub fn get_sub(&self, name: &str, sub: &str) -> Option<&Command> {
        self.commands.get(format!("{name} {sub}").as_str())
    }

    /// The commands of the help list (names with no space), in name order.
    pub fn listed(&self) -> Vec<&Command> {
        self.commands
            .values()
            .filter(|c| !c.name.contains(' '))
            .collect()
    }
}

const NOT_IN_BUILD_CAPTURE: &str =
    "not available in this build: it needs the headless browser (cargo feature \"capture\")";

#[cfg(not(feature = "live"))]
const NOT_IN_BUILD_LIVE: &str =
    "not available in this build: it needs the live server (cargo feature \"live\")";

fn contract_error(e: turboux_contract::cli::CliError) -> CommandError {
    match e {
        turboux_contract::cli::CliError::Fail(m) => CommandError::Fail(m),
        turboux_contract::cli::CliError::Output(e) => CommandError::Output(e),
    }
}

/// `freeze` with the lint counts of the lint engine, in the same process (the reference calls
/// `lintProject`). `--lint-json <file>` still reads a lint report instead.
fn freeze_command(args: &[String], out: &mut dyn Write) -> Result<u8, CommandError> {
    static ENGINE: crate::lint_source::EngineLint = crate::lint_source::EngineLint;
    let mut ctx = turboux_contract::cli::Context::process();
    let parsed = turboux_contract::cli::Args::parse(args);
    if !parsed.has("lint-json") {
        ctx.lint = Some(&ENGINE);
    }
    turboux_contract::cli::freeze::run_in(&ctx, args, out)
        .map(|c| c.0)
        .map_err(contract_error)
}

/// `components` of the lint crate. With no capture in the build, the failure of an `extract`
/// that needs captured templates says so.
fn components_command(args: &[String], out: &mut dyn Write) -> Result<u8, CommandError> {
    let r = turboux_lint::cli::components::run_code(args, out);
    match r {
        Ok(code) => Ok(code),
        Err(turboux_lint::cli::CliError::Fail(m))
            if m == turboux_lint::cli::components::TEMPLATE_CAPTURE_NEEDED =>
        {
            Err(CommandError::Fail(format!(
                "the template capture is {NOT_IN_BUILD_CAPTURE}; give --templates <dir> with captured templates, or --no-templates"
            )))
        }
        Err(turboux_lint::cli::CliError::Fail(m)) => Err(CommandError::Fail(m)),
        Err(turboux_lint::cli::CliError::Output(e)) => Err(CommandError::Output(e)),
        Err(other) => Err(CommandError::Fail(other.to_string())),
    }
}

#[cfg(not(feature = "capture"))]
fn not_in_build_capture(_: &[String], _: &mut dyn Write) -> Result<u8, CommandError> {
    Err(CommandError::fail(NOT_IN_BUILD_CAPTURE))
}

#[cfg(not(feature = "live"))]
fn not_in_build_live(_: &[String], _: &mut dyn Write) -> Result<u8, CommandError> {
    Err(CommandError::fail(NOT_IN_BUILD_LIVE))
}

/// The commands of the capture crate, or stubs with the reference help texts.
fn capture_commands() -> Vec<Command> {
    #[cfg(feature = "capture")]
    {
        turboux_capture::cli::commands()
    }
    #[cfg(not(feature = "capture"))]
    {
        vec![
            Command {
                name: "golden",
                describe: "Golden set: capture pictures + geometry per state, compare two sets",
                usage: GOLDEN_USAGE,
                run: not_in_build_capture,
            },
            Command {
                name: "intake",
                describe: "Intake check of an outside one-shot HTML page: grid, double navigation, raw values against the tokens, fonts",
                usage: INTAKE_USAGE,
                run: not_in_build_capture,
            },
            Command {
                name: "overrides verify",
                describe: "Verify a source change of override records (A/B capture, regression)",
                usage: "",
                run: not_in_build_capture,
            },
        ]
    }
}

/// The commands of the live crate, or a stub with the reference help text.
fn live_commands() -> Vec<Command> {
    #[cfg(feature = "live")]
    {
        turboux_live::cli::commands()
    }
    #[cfg(not(feature = "live"))]
    {
        vec![Command {
            name: "serve",
            describe: "Serve a dev build of a project over http (no cache, rebuilds on change)",
            usage: "tux serve --project <dir> [--port N] [--no-overlay] [--harness] [--once]
  --once   build, start, print the URL, then stop (for scripts and tests)",
            run: not_in_build_live,
        }]
    }
}

#[cfg(not(feature = "capture"))]
const GOLDEN_USAGE: &str = "tux golden capture --project <dir> (--url <url> | --file <html> [--file-protocol]) --out <dir> [--only id,id,prefix*]
    [--states <file>] [--stage \"#S\"] [--design 1920x1080] [--viewport WxH] [--no-fit]
    [--ready \"<expr>\"] [--state-key \"<expr>\"] [--clock <iso>] [--seed N] [--locale en-US] [--timezone UTC]
    [--http-port 8801] [--cdp-port 9301] [--headed] [--browser <exe>]
  Writes <out>/<id>.png (stage only, design pixels), <out>/<id>.geom.json and <out>/index.json.
  --file serves the folder of the file over http (use --file-protocol to open it as file://).
  Exit 1 when a state fails to set up or capture. Page errors are listed in index.json.

tux golden compare <dirA> <dirB> [--report <html>] [--tolerance 0] [--max-pixels 0] [--ignore backgroundImage,src]
  Geometry must be equal (strict). Pixels: different = one channel differs by more than --tolerance;
  a state fails when more than --max-pixels pixels differ (mask rects ignored). Exit 1 on a difference.

tux golden list --project <dir> [--states <file>]
  Prints the states (id, title, flags).";

#[cfg(not(feature = "capture"))]
const INTAKE_USAGE: &str = "tux intake check --project <dir> --name <name> [--file <page.html>] [--http-port N[,N]] [--cdp-port N[,N]] [--settle 800]
  Reads <project>/intake/<name>/page.html (or --file), opens it alone in a headless browser with no network
  (a CSP allows only the page itself), captures the design size (default 1920 x 1080) and writes
  <project>/intake/<name>/report.json, report.md, capture.png and spec.md (skeleton, only when absent).";

/// Every command of this build.
pub fn builtin() -> Registry {
    let mut reg = Registry::new();
    reg.extend(turboux_build::cli::commands());
    reg.extend(turboux_lint::cli::commands());
    reg.extend(turboux_contract::cli::commands());
    if let Some(c) = reg.get("freeze").copied() {
        reg.register(Command {
            run: freeze_command,
            ..c
        });
    }
    if let Some(c) = reg.get("components").copied() {
        reg.register(Command {
            run: components_command,
            ..c
        });
    }
    reg.register(crate::help_entry());
    reg.extend(capture_commands());
    reg.extend(live_commands());
    reg
}
