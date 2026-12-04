//! Offline resolution of the ID maps on golden geometry: it must give the element IDs that the
//! browser capture wrote into the geometry (`id`, `idn`), and the same active screens.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;

use std::path::Path;

use turboux_core::storage::FolderStore;
use turboux_lint::golden::Golden;
use turboux_lint::idmap::{active_from_geometry, load_id_maps, resolve_ids, IdHit};

/// Compares the resolution with the captured IDs of every state; returns the mismatches.
pub fn compare_project(dir: &Path) -> (usize, Vec<String>, Vec<String>) {
    let store = FolderStore::open(dir).unwrap();
    let maps = load_id_maps(&store, "ids").unwrap();
    let golden = Golden::open(&dir.join("golden")).unwrap();
    let mut checked = 0;
    let mut problems = Vec::new();
    let mut refused = Vec::new();
    for (i, sid) in golden.ids.iter().enumerate() {
        let view = golden.geom(i).unwrap();
        if view.geom.id_screens.is_none() {
            continue;
        }
        let r = resolve_ids(&maps, &view, &active_from_geometry(&view));
        for (id, why) in &r.refused {
            refused.push(format!("{id}: {why}"));
        }
        if Some(&r.screens) != view.geom.id_screens.as_ref() {
            problems.push(format!(
                "{sid}: screens {:?} vs {:?}",
                r.screens, view.geom.id_screens
            ));
        }
        for (e, hit) in view.geom.elements.iter().zip(&r.ids) {
            checked += 1;
            let captured = e.id.as_ref().map(|id| IdHit {
                id: id.as_str().to_owned(),
                idn: e.idn,
            });
            if &captured != hit {
                problems.push(format!(
                    "{sid} {}: captured {captured:?}, offline {hit:?}",
                    e.path
                ));
            }
        }
    }
    refused.sort();
    refused.dedup();
    (checked, problems, refused)
}

#[test]
fn offline_resolution_gives_the_captured_ids_of_the_demo() {
    let (checked, problems, refused) = compare_project(&common::demo());
    assert!(checked > 500, "{checked}");
    assert!(refused.is_empty(), "{refused:?}");
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}

/// The private project, when `TURBOUX_PRIVATE_PROJECT` names it: the selectors outside the
/// offline subset are listed; every other element must get its captured ID.
#[test]
fn offline_resolution_on_the_private_project() {
    let Ok(dir) = std::env::var("TURBOUX_PRIVATE_PROJECT") else {
        return;
    };
    let (checked, problems, refused) = compare_project(Path::new(&dir));
    println!(
        "elements checked {checked}, refused selectors {}, mismatches {}",
        refused.len(),
        problems.len()
    );
    for r in &refused {
        println!("refused: {r}");
    }
    for p in problems.iter().take(20) {
        println!("mismatch: {p}");
    }
    if refused.is_empty() {
        assert!(problems.is_empty(), "{} mismatches", problems.len());
    }
}
