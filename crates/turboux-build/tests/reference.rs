//! Equality with the JavaScript reference: the expected files of `make-expected.mjs`.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;

use common::*;
use serde_json::Value;
use turboux_build::legacy_html::{assemble_split, latin1, scan_blocks, slug_for, split_html, Kind};

#[test]
fn split_of_every_fixture_page_equals_the_reference() {
    let exp = expected("splits.json");
    let exp = exp.as_object().unwrap();
    assert!(exp.len() >= 15);
    for (name, want) in exp {
        let page = std::fs::read(fixture(&format!("pages/{name}.html"))).unwrap();
        if let Some(err) = want.get("error") {
            let got = split_html(&page).map(|_| ()).unwrap_err().to_string();
            assert_eq!(Value::String(got), *err, "{name}");
            continue;
        }
        let s = split_html(&page).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(sha(&s.shell), want["shell"], "{name}: shell");
        let parts: Vec<Value> = s
            .parts
            .iter()
            .map(|p| {
                serde_json::json!({
                    "kind": if p.kind == Kind::Style { "style" } else { "script" },
                    "file": p.file,
                    "sha256": sha(&p.content),
                })
            })
            .collect();
        assert_eq!(Value::Array(parts), want["parts"], "{name}: parts");
        let emb: Vec<Value> = s
            .embedded
            .iter()
            .map(|(n, b)| serde_json::json!({ "name": n, "sha256": sha(b) }))
            .collect();
        assert_eq!(Value::Array(emb), want["embedded"], "{name}: embedded");
        let blocks: Vec<Value> = scan_blocks(&page)
            .unwrap()
            .iter()
            .map(|b| {
                serde_json::json!([
                    b.kind.tag(),
                    b.open_start,
                    b.body_start,
                    b.body_end,
                    b.close_end,
                    b.external
                ])
            })
            .collect();
        assert_eq!(Value::Array(blocks), want["blocks"], "{name}: blocks");
        // The law of the split: assemble gives the page back.
        assert_eq!(assemble_split(&s).unwrap(), page, "{name}: round trip");
    }
}

#[test]
fn slugs_equal_the_reference() {
    for row in expected("slugs.json").as_array().unwrap() {
        let r = row.as_array().unwrap();
        // The reference strings are Latin-1 text: one character per byte.
        let bytes =
            |v: &Value| -> Vec<u8> { v.as_str().unwrap().chars().map(|c| c as u8).collect() };
        let got = slug_for(&bytes(&r[0]), &bytes(&r[1]), r[2].as_str().unwrap()).unwrap();
        assert_eq!(got, r[3].as_str().unwrap(), "{row}");
    }
}

/// Runs the steps of `fixtures/scenario.json` and compares each with the reference.
#[test]
fn resplit_scenario_equals_the_reference() {
    let steps =
        serde_json::from_slice::<Value>(&std::fs::read(fixture("scenario.json")).unwrap()).unwrap();
    let want = expected("scenario.json");
    let t = Temp::new("scenario");
    let tmp = t.text();
    let fix = fixture("").display().to_string();
    let fix = fix.trim_end_matches(['/', '\\']);
    for (i, step) in steps.as_array().unwrap().iter().enumerate() {
        for a in step["do"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
            if let Some(d) = a["copyDir"].as_str() {
                copy_dir(&fixture(d), &t.path(a["to"].as_str().unwrap()));
            }
            if let Some(f) = a["copyFile"].as_str() {
                std::fs::copy(fixture(f), t.path(a["to"].as_str().unwrap())).unwrap();
            }
            if let Some(w) = a["write"].as_str() {
                let p = t.path(w);
                std::fs::create_dir_all(p.parent().unwrap()).unwrap();
                std::fs::write(p, a["text"].as_str().unwrap()).unwrap();
            }
        }
        let argv: Vec<String> = step["run"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| {
                x.as_str()
                    .unwrap()
                    .replace("<TMP>", &tmp)
                    .replace("<FIX>", fix)
            })
            .collect();
        let (code, lines) = run(&argv);
        let w = &want[i];
        let lines: Vec<String> = lines
            .iter()
            .map(|l| mask_size(&norm_line(l, &tmp)))
            .collect();
        let wl: Vec<String> = w["lines"]
            .as_array()
            .unwrap()
            .iter()
            .map(|l| mask_size(l.as_str().unwrap()))
            .collect();
        assert_eq!(lines, wl, "step {i}: {argv:?}");
        assert_eq!(Value::from(code), w["code"], "step {i}");
        assert_eq!(
            Value::Object(tree(&t.path("proj"), &tmp)),
            w["proj"],
            "step {i}: project files"
        );
        for f in ["exact.html", "one.html", "lite.html", "dev/index.html"] {
            let p = t.path(f);
            if p.exists() {
                let got = sha(&normalize_html(&std::fs::read(&p).unwrap()));
                assert_eq!(Value::String(got), w["outs"][f], "step {i}: {f}");
            }
        }
        for f in ["exact.html", "one.html", "lite.html"] {
            let _ = std::fs::remove_file(t.path(f));
        }
        let _ = std::fs::remove_dir_all(t.path("dev"));
    }
}

#[test]
fn demo_builds_equal_the_reference() {
    let want = expected("demo-builds.json");
    let demo = repo_root().join("examples").join("live-demo");
    let t = Temp::new("demo");
    let tmp = t.text();
    for (name, w) in want.as_object().unwrap() {
        let flags: Vec<String> = w["flags"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f.as_str().unwrap().to_owned())
            .collect();
        let dir_out = matches!(name.as_str(), "dev" | "harness" | "noovr");
        let out = if dir_out {
            t.path(&format!("demo-{name}"))
        } else {
            t.path(&format!("demo-{name}/page.html"))
        };
        let mut argv = vec![
            "build".to_owned(),
            "--project".to_owned(),
            demo.display().to_string(),
        ];
        argv.extend(flags);
        argv.extend(["--out".to_owned(), out.display().to_string()]);
        let (code, lines) = run(&argv);
        assert_eq!(Value::from(code), w["code"], "{name}");
        let file = if dir_out { out.join("index.html") } else { out };
        let got = sha(&normalize_html(&std::fs::read(&file).unwrap()));
        assert_eq!(Value::String(got), w["sha256"], "{name}: page");
        let lines: Vec<String> = lines
            .iter()
            .map(|l| mask_size(&norm_line(l, &tmp)))
            .collect();
        let wl: Vec<String> = w["lines"]
            .as_array()
            .unwrap()
            .iter()
            .map(|l| mask_size(l.as_str().unwrap()))
            .collect();
        // The first line names the output file: the folder layout of the two runs differs.
        assert_eq!(lines[1..], wl[1..], "{name}: report");
    }
}

#[test]
fn demo_declaration_split_equals_the_reference() {
    let want = expected("demo-split.json");
    let demo = repo_root().join("examples").join("live-demo");
    let t = Temp::new("dsplit");
    std::fs::copy(fixture("demo-groups.json"), t.path("demo-groups.json")).unwrap();
    let argv: Vec<String> = [
        "split",
        "--from",
        &demo.join("source").join("demo.html").display().to_string(),
        "--project",
        &t.path("demo-split").display().to_string(),
        "--granularity",
        "declaration",
        "--groups",
        &t.path("demo-groups.json").display().to_string(),
        "--no-assets",
        "--id",
        "d",
    ]
    .iter()
    .map(|s| (*s).to_owned())
    .collect();
    let (code, lines) = run(&argv);
    assert_eq!(Value::from(code), want["code"]);
    let lines: Vec<String> = lines.iter().map(|l| norm_line(l, &t.text())).collect();
    let wl: Vec<String> = want["lines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l.as_str().unwrap().to_owned())
        .collect();
    assert_eq!(lines, wl);
    let got = tree(&t.path("demo-split"), &t.text());
    assert_eq!(Value::Object(got), want["tree"]);
}

#[test]
fn live_project_builds_equal_the_reference() {
    let want = expected("live-builds.json");
    let t = Temp::new("live");
    let tmp = t.text();
    let live = t.path("live");
    copy_dir(&repo_root().join("examples").join("live-demo"), &live);
    copy_dir(&fixture("live-extra"), &live);
    for (name, w) in want.as_object().unwrap() {
        let flags: Vec<String> = w["flags"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f.as_str().unwrap().replace("<TMP>", &tmp))
            .collect();
        let out = t.path(&format!("live-{name}/index.html"));
        let mut argv = vec![
            "build".to_owned(),
            "--project".to_owned(),
            live.display().to_string(),
        ];
        argv.extend(flags);
        argv.extend(["--out".to_owned(), out.display().to_string()]);
        let (code, lines) = run(&argv);
        assert_eq!(Value::from(code), w["code"], "{name}");
        let html = normalize_html(&std::fs::read(&out).unwrap());
        assert_eq!(
            config_text(&html) + "\n",
            expected_text(&format!("live-{name}.config.json")),
            "{name}: config"
        );
        assert_eq!(Value::String(sha(&html)), w["sha256"], "{name}: page");
        let lines: Vec<String> = lines
            .iter()
            .map(|l| mask_size(&norm_line(l, &tmp)))
            .collect();
        let wl: Vec<String> = w["lines"]
            .as_array()
            .unwrap()
            .iter()
            .map(|l| mask_size(l.as_str().unwrap()))
            .collect();
        assert_eq!(lines, wl, "{name}: report");
    }
}

#[test]
fn clean_templates_equal_the_reference() {
    let inputs =
        serde_json::from_slice::<Value>(&std::fs::read(fixture("templates.json")).unwrap())
            .unwrap();
    let want = expected("templates.json");
    for (i, t) in inputs.as_array().unwrap().iter().enumerate() {
        let got = turboux_build::sanitize::sanitize_template(t["html"].as_str().unwrap());
        if t["same"].as_bool().unwrap() {
            assert_eq!(Value::String(got), want[i], "template {i}");
        }
    }
}

#[test]
fn latin1_text_round_trip() {
    let all: Vec<u8> = (0..=255).collect();
    let s = latin1(&all);
    assert_eq!(s.chars().count(), 256);
    assert_eq!(s.chars().map(|c| c as u8).collect::<Vec<u8>>(), all);
}

#[test]
fn random_pages_cut_like_the_reference() {
    use base64::Engine as _;
    let rules = turboux_build::chunks::compile_groups(
        &turboux_build::js::parse(
            &std::fs::read(fixture("random-groups.json")).unwrap(),
            1 << 20,
            "g",
        )
        .unwrap(),
    )
    .unwrap();
    let want = expected("random-pages.json");
    let parts = |s: &turboux_build::legacy_html::Split| -> Value {
        Value::Array(
            s.parts
                .iter()
                .map(|p| serde_json::json!([p.file, sha(&p.content)]))
                .collect(),
        )
    };
    for (i, w) in want.as_array().unwrap().iter().enumerate() {
        let page = base64::engine::general_purpose::STANDARD
            .decode(w["page"].as_str().unwrap())
            .unwrap();
        let s = split_html(&page).unwrap();
        assert_eq!(Value::String(sha(&s.shell)), w["shell"], "page {i}");
        assert_eq!(parts(&s), w["parts"], "page {i}");
        let d = turboux_build::legacy_html::split_html_by_declaration(&page, &rules).unwrap();
        assert_eq!(
            Value::String(sha(&d.shell)),
            w["declShell"],
            "page {i} (declaration)"
        );
        assert_eq!(parts(&d), w["decl"], "page {i} (declaration)");
        assert_eq!(assemble_split(&d).unwrap(), page, "page {i}");
    }
}
