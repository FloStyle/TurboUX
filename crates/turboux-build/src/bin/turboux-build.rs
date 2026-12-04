//! Stand-alone runner of the `split` and `build` commands, until the `turboux` binary mounts
//! them. Errors go to the error stream as `turboux <command>: <message>`, exit code 1.

use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut out = std::io::stdout().lock();
    match turboux_build::cli::run(&args, &mut out) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("turboux {e}");
            ExitCode::from(1)
        }
    }
}
