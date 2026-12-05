//! Writes `typed/generated/turboux-core.ts` from the Rust contract types.
//!
//! Run from anywhere: `cargo run -p turboux-core --bin gen-types`. The output path is found
//! from the crate folder. Exit code 1 when the file cannot be written.

use std::path::PathBuf;

fn main() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..");
    let out = root.join(turboux_core::tsgen::OUTPUT);
    let text = turboux_core::tsgen::typescript();
    let result = out
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| std::fs::write(&out, text.as_bytes()));
    match result {
        Ok(()) => println!(
            "wrote {} ({} bytes)",
            turboux_core::tsgen::OUTPUT,
            text.len()
        ),
        Err(e) => {
            eprintln!("cannot write {}: {e}", out.display());
            std::process::exit(1);
        }
    }
}
