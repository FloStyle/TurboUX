//! Every file of the generic fixture project loads into its type and writes back equal. The
//! fixture was written by the writers of the reference implementation (`formatJson`,
//! `asciiJson`, `JSON.stringify`), so the byte checks compare two independent writers.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;

use std::path::PathBuf;

fn fixture() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("mini")
}

#[test]
fn every_fixture_file_round_trips() {
    let (outcomes, other) = common::run(&fixture());
    let text = common::report(&outcomes, &other);
    println!("{text}");
    assert!(other.is_empty(), "files with no model:\n{text}");
    assert!(outcomes.iter().all(|o| o.problem.is_none()), "{text}");
    assert!(outcomes.len() >= 30, "{text}");
}

#[test]
fn writer_styles_are_byte_equal() {
    let (outcomes, _) = common::run(&fixture());
    let style = |rel: &str| outcomes.iter().find(|o| o.rel == rel).and_then(|o| o.style);
    for (rel, want) in [
        ("overrides.json", "service"),
        ("feedback/comments.json", "service"),
        ("tracker/status.json", "service"),
        ("bindings/unreal.json", "service"),
        ("rules/decisions.json", "service"),
        ("concepts/shop/c-1a2b3c4d/concept.json", "service"),
        ("provenance.json", "tool"),
        ("screens/shop/screen.json", "tool"),
        ("tokens/tokens.json", "contract"),
        ("screens/shop/rev-1/contract.json", "contract"),
        ("golden/shop.main.geom.json", "golden"),
        ("golden/index.json", "golden"),
        ("project.json", "tool"),
        ("journal.jsonl", "journal"),
    ] {
        assert_eq!(style(rel), Some(want), "{rel}");
    }
    let equal = outcomes
        .iter()
        .filter(|o| o.bytes_equal == Some(true))
        .count();
    let styled = outcomes.iter().filter(|o| o.style.is_some()).count();
    assert_eq!(
        equal, styled,
        "every file with a writer style is byte-equal"
    );
}
