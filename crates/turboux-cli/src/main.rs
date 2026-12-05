//! `turboux <command> [subcommand] [flags]`: see the crate documentation of `turboux_cli`.

#![forbid(unsafe_code)]

use std::io::Write;
use std::process::ExitCode;

fn main() -> ExitCode {
    let mut argv = Vec::new();
    for a in std::env::args_os().skip(1) {
        match a.into_string() {
            Ok(s) => argv.push(s),
            Err(raw) => {
                // The commands take text; a path in another encoding cannot be named safely.
                eprintln!(
                    "turboux: an argument is not valid Unicode: {}",
                    raw.to_string_lossy()
                );
                return ExitCode::from(2);
            }
        }
    }
    let registry = turboux_cli::registry::builtin();
    let stdout = std::io::stdout();
    let mut out = std::io::BufWriter::new(stdout.lock());
    let stderr = std::io::stderr();
    let mut err = stderr.lock();
    let code = turboux_cli::run(&registry, &argv, &mut out, &mut err);
    let flushed = out.flush();
    if flushed.is_err() && code == 0 {
        return ExitCode::from(1);
    }
    ExitCode::from(code)
}
