//! Command line of this crate for local runs, until the `turboux` binary mounts it:
//! `cargo run -p turboux-capture --example turboux_capture -- golden capture ...`.

use std::process::ExitCode;

use turboux_capture::cli;

fn main() -> ExitCode {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let Some((name, rest)) = argv.split_first() else {
        eprintln!("usage: turboux_capture <golden|components|intake|overrides> ...");
        return ExitCode::from(2);
    };
    let mut out = std::io::stdout();
    let r = match name.as_str() {
        "golden" => cli::golden::run_code(rest, &mut out),
        "components" => cli::components::run_code(rest, &mut out),
        "intake" => cli::intake::run_code(rest, &mut out),
        "overrides" => cli::overrides::run_code(rest, &mut out),
        other => {
            eprintln!("turboux: unknown command \"{other}\"");
            return ExitCode::from(2);
        }
    };
    cli::finish(name, r)
}
