//! `turboux-live`: the live service alone, for tests and local runs.
//!
//! `turboux-live --project <dir> [--project <dir>] [--port 4431] [--host 127.0.0.1]
//! [--app-root <dir>] [--worker "node tux/bin/tux.mjs"] [--data-root <dir>] [--token <t>]
//! [--stop-on-stdin-eof] [--dry-run]`

#![forbid(unsafe_code)]

#[tokio::main]
async fn main() -> std::process::ExitCode {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    match turboux_live::standalone::main_with(argv).await {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("turboux-live: {e}");
            std::process::ExitCode::FAILURE
        }
    }
}
