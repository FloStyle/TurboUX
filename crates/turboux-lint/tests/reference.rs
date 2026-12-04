//! Equality with the JavaScript reference: each case of `tests/cases.json` runs on a copy of
//! the demo project, and its outputs must equal `tests/expected/<case>.json`, which
//! `make-expected.mjs` made with the reference. No Node at test time.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;

use std::path::Path;

use common::*;
use turboux_core::json::Json;
use turboux_core::storage::FolderStore;
use turboux_lint::components::{
    anonymous_clusters, build_registry, mapped_components, sanitize_html, state_screen_map,
    template_expression, RegistryInput, StyleFiles, TemplateJob, Templates,
};
use turboux_lint::golden::Golden;
use turboux_lint::idmap::load_id_maps;
use turboux_lint::js;

fn expected(name: &str) -> Json {
    read_json(
        &Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("expected")
            .join(format!("{name}.json")),
    )
}

/// Files whose key order differs on purpose (see the crate report): compared with sorted keys.
const ORDER_FREE: [&str; 1] = ["provenance.json"];

fn run_case(case: &Json) -> Vec<String> {
    let name = case.get("name").and_then(Json::as_str).unwrap();
    let exp = expected(name);
    let root = temp_root(name);
    let proj = root.join("proj");
    let out = root.join("out");
    copy_demo(&proj);
    std::fs::create_dir_all(&out).unwrap();
    let mut runs = Vec::new();
    for step in case.get("steps").and_then(Json::as_array).unwrap() {
        if let Some(r) = apply_step(step, &proj, &out) {
            runs.push(r);
        }
    }
    let mut problems = Vec::new();
    let exp_runs = exp.get("runs").and_then(Json::as_array).unwrap();
    assert_eq!(exp_runs.len(), runs.len(), "{name}: run count");
    for (i, (e, (code, stdout))) in exp_runs.iter().zip(&runs).enumerate() {
        let args = e.get("args").map(js::compact).unwrap_or_default();
        let ecode = e.get("code").and_then(Json::as_u64).unwrap();
        if ecode != u64::from(*code) {
            problems.push(format!(
                "{name} run {i} {args}: exit {code}, expected {ecode}\n{stdout}"
            ));
        }
        let eout = e.get("stdout").and_then(Json::as_str).unwrap();
        if eout != stdout {
            problems.push(format!(
                "{name} run {i} {args}: stdout {}",
                first_diff(eout, stdout)
            ));
        }
    }
    for f in case.get("files").and_then(Json::as_array).unwrap() {
        let f = f.as_str().unwrap();
        let actual = read_output(f, &proj, &out);
        let want = exp.get("files").and_then(|m| m.get(f)).unwrap();
        let (a, w) = if ORDER_FREE.contains(&f) {
            (sorted(&actual), sorted(want))
        } else {
            (actual, want.clone())
        };
        if a != w {
            let (ta, tw) = match (&a, &w) {
                (Json::String(x), Json::String(y)) => (x.to_string(), y.to_string()),
                _ => (show(&a), show(&w)),
            };
            problems.push(format!("{name} file {f}: {}", first_diff(&tw, &ta)));
        }
    }
    let _ = std::fs::remove_dir_all(&root);
    problems
}

#[test]
fn every_case_equals_the_reference() {
    let cases = read_json(
        &Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("cases.json"),
    );
    let mut problems = Vec::new();
    for case in cases.get("cases").and_then(Json::as_array).unwrap() {
        problems.extend(run_case(case));
    }
    assert!(problems.is_empty(), "{}", problems.join("\n\n"));
}

#[test]
fn components_with_captured_templates_equal_the_reference() {
    let exp = expected("components-templates");
    let demo = demo();
    let store = FolderStore::open(&demo).unwrap();
    let golden = Golden::open(&demo.join("golden")).unwrap();
    let maps = load_id_maps(&store, "ids").unwrap();
    let ss = state_screen_map(&store);
    let mapped = mapped_components(&maps, Some(&golden), &ss).unwrap();
    let clusters = anonymous_clusters(&golden, &ss, 3.0).unwrap();
    let input = read_json(
        &Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("templates.json"),
    );
    let templates = Templates::from_json(&input).unwrap();
    let styles = StyleFiles::load(&store).unwrap();
    let components = build_registry(&RegistryInput {
        mapped: &mapped,
        clusters: &clusters,
        templates: &templates,
        styles: &styles,
        prev: None,
    });
    let actual = Json::Array(components.clone());
    let want = exp.get("components").unwrap();
    assert!(
        &actual == want,
        "{}",
        first_diff(&show(want), &show(&actual))
    );
    let files = exp.get("files").and_then(Json::as_object).unwrap();
    let mut written = 0;
    for c in &components {
        let Some(t) = c.get("template").and_then(Json::as_str) else {
            continue;
        };
        let id = c.get("id").and_then(Json::as_str).unwrap();
        let text =
            js::entities_from_0x80(&format!("{}\n", sanitize_html(templates.html(id).unwrap())));
        assert_eq!(
            files.get(t).and_then(Json::as_str),
            Some(text.as_str()),
            "{t}"
        );
        written += 1;
    }
    assert_eq!(written, files.len());
    let jobs: Vec<TemplateJob> = exp
        .get("jobs")
        .and_then(Json::as_array)
        .unwrap()
        .iter()
        .map(|j| TemplateJob {
            id: j.get("id").and_then(Json::as_str).unwrap().to_owned(),
            selectors: j.get("selectors").and_then(Json::as_array).unwrap().clone(),
            state: j.get("state").and_then(Json::as_str).unwrap().to_owned(),
        })
        .collect();
    assert_eq!(
        template_expression(&jobs, "#stage", 300_000),
        exp.get("expression").and_then(Json::as_str).unwrap()
    );
}

#[test]
fn a_reference_baseline_passes_and_one_new_raw_value_fails() {
    let exp = expected("demo-baseline");
    let baseline = exp.get("files").and_then(|f| f.get("@O/b1.json")).unwrap();
    let root = temp_root("ratchet");
    let proj = root.join("proj");
    copy_demo(&proj);
    std::fs::write(
        proj.join("rules").join("lint-baseline.json"),
        show(baseline),
    )
    .unwrap();
    let p = fwd(&proj);
    let args = |extra: &[&str]| {
        let mut a = vec![
            "lint".to_owned(),
            "--project".to_owned(),
            p.clone(),
            "--golden".to_owned(),
            format!("{p}/golden"),
        ];
        a.extend(extra.iter().map(|s| (*s).to_owned()));
        a
    };
    let (code, out) = run(&args(&[]));
    assert_eq!(code, 0, "{out}");
    assert!(out.contains("PASS: 18 findings, 0 new"), "{out}");
    let css = proj.join("styles").join("02_layout.css");
    let mut text = std::fs::read_to_string(&css).unwrap();
    text.push_str(".n{color:#0a0b0c}\n");
    std::fs::write(&css, text).unwrap();
    let (code, out) = run(&args(&["--quiet"]));
    assert_eq!(code, 1, "{out}");
    assert!(out.contains("1 new"), "{out}");
    let _ = std::fs::remove_dir_all(&root);
}
