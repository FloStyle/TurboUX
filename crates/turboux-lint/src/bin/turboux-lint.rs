//! `turboux-lint <command> [args]`: the commands of the crate on their own, until the
//! `turboux` binary mounts them. Commands: `lint`, `tokens`, `components`, `provenance`.

use std::io::Write;
use std::process::ExitCode;

use turboux_lint::cli::{self, CliError};

fn main() -> ExitCode {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let Some((name, rest)) = argv.split_first() else {
        eprintln!("usage: turboux-lint <{}> [args]", cli::COMMANDS.join("|"));
        return ExitCode::from(2);
    };
    if !cli::COMMANDS.contains(&name.as_str()) {
        eprintln!("turboux: unknown command \"{name}\"");
        return ExitCode::from(2);
    }
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    let result = cli::run_command(name, rest, &mut out);
    let _ = out.flush();
    match result {
        Ok(code) => ExitCode::from(code),
        Err(CliError::Fail(m)) => {
            eprintln!("turboux {name}: {m}");
            ExitCode::from(1)
        }
        Err(e) => {
            eprintln!("turboux {name}: {e}");
            ExitCode::from(1)
        }
    }
}
