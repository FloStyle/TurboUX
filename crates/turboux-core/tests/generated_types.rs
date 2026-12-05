//! The TypeScript declarations in `typed/generated/` must equal the output of the generator.
//! Set `TURBOUX_UPDATE_TYPES=1` to rewrite the file instead of failing (same as
//! `cargo run -p turboux-core --bin gen-types`).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

use std::path::PathBuf;

#[test]
fn generated_types_are_current() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(turboux_core::tsgen::OUTPUT);
    let want = turboux_core::tsgen::typescript();
    if std::env::var_os("TURBOUX_UPDATE_TYPES").is_some() {
        std::fs::write(&path, want.as_bytes()).unwrap();
        return;
    }
    let have = std::fs::read_to_string(&path)
        .unwrap_or_default()
        .replace("\r\n", "\n");
    assert!(
        have == want,
        "{} is stale: run `cargo run -p turboux-core --bin gen-types` and commit the result",
        turboux_core::tsgen::OUTPUT
    );
}

#[test]
fn generated_types_are_ascii() {
    let text = turboux_core::tsgen::typescript();
    assert!(text
        .bytes()
        .all(|c| c == b'\n' || (0x20..0x7f).contains(&c)));
}
