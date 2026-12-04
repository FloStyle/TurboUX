//! Round trip of a real project, when the environment variable `TURBOUX_PRIVATE_PROJECT` names
//! its folder. The project stays outside the repository: with no variable the test passes and
//! says that it did not run. Run with `--nocapture` to see the report.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;

#[test]
fn private_project_round_trip() {
    let Some(dir) = std::env::var_os("TURBOUX_PRIVATE_PROJECT") else {
        eprintln!("TURBOUX_PRIVATE_PROJECT is not set: the private round trip did not run");
        return;
    };
    let root = std::path::PathBuf::from(dir);
    let (outcomes, other) = common::run(&root);
    let text = common::report(&outcomes, &other);
    println!("{text}");
    assert!(!outcomes.is_empty(), "no project file found");
    // Known data defects of a private project can be accepted by name, outside the repository:
    // TURBOUX_PRIVATE_ACCEPT holds a `;` separated list of project-relative names.
    let accepted: Vec<String> = std::env::var("TURBOUX_PRIVATE_ACCEPT")
        .unwrap_or_default()
        .split(';')
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    let failed: Vec<&common::Outcome> = outcomes
        .iter()
        .filter(|o| o.problem.is_some() && !accepted.contains(&o.rel))
        .collect();
    assert!(
        failed.is_empty(),
        "{} files fail the round trip:\n{text}",
        failed.len()
    );
}
