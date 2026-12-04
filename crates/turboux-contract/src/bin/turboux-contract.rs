//! Development entry point of the contract tools: `turboux-contract <command> [args]`.
//! The `turboux` binary mounts the same commands.

#![forbid(unsafe_code)]

use std::io::Write;

fn main() -> std::process::ExitCode {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let stdout = std::io::stdout();
    let mut out = std::io::BufWriter::new(stdout.lock());
    let r = turboux_contract::cli::run(&argv, &mut out);
    let _ = out.flush();
    match r {
        Ok(code) => code.into(),
        Err(e) => {
            let name = argv.first().map_or("", String::as_str);
            eprintln!("turboux {name}: {e}");
            std::process::ExitCode::from(1)
        }
    }
}
