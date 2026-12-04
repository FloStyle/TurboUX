//! Equality with the reference on a private project. Runs only when `TURBOUX_PRIVATE_PROJECT`
//! (or the older `TUX_LIVE_PROJECT`) names a project folder; it then runs the JavaScript
//! reference (`node tux/bin/tux.mjs`) and this crate on the same inputs and compares.
//! Nothing of the project is written into the repository; outputs go to a temporary folder.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

use common::*;

fn private_project() -> Option<PathBuf> {
    std::env::var_os("TURBOUX_PRIVATE_PROJECT")
        .or_else(|| std::env::var_os("TUX_LIVE_PROJECT"))
        .map(PathBuf::from)
        .filter(|p| p.join("project.json").is_file())
}

/// Runs the reference command line. Returns the exit code, the report lines and the time.
fn node(argv: &[String]) -> (u8, Vec<String>, u128) {
    let t = Instant::now();
    let out = Command::new("node")
        .arg(repo_root().join("tux").join("bin").join("tux.mjs"))
        .args(argv)
        .current_dir(repo_root())
        .output()
        .expect("node runs");
    let ms = t.elapsed().as_millis();
    let mut lines: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::to_owned)
        .collect();
    let err = String::from_utf8_lossy(&out.stderr);
    for l in err.lines() {
        // "tux build: <message>" -> "FAIL: <message>", as the library runner reports it.
        if let Some((_, m)) = l.split_once(": ") {
            lines.push(format!("FAIL: {m}"));
        }
    }
    (out.status.code().unwrap_or(1) as u8, lines, ms)
}

fn rust(argv: &[String]) -> (u8, Vec<String>, u128) {
    let t = Instant::now();
    let (code, lines) = run(argv);
    (code, lines, t.elapsed().as_millis())
}

fn args(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| (*s).to_owned()).collect()
}

fn same_lines(a: &[String], b: &[String], ta: &str, tb: &str) -> bool {
    let n = |l: &[String], t: &str| -> Vec<String> {
        l.iter().map(|x| mask_size(&norm_line(x, t))).collect()
    };
    n(a, ta) == n(b, tb)
}

#[test]
fn private_project_equals_the_reference() {
    let Some(proj) = private_project() else {
        eprintln!("TURBOUX_PRIVATE_PROJECT is not set: skipped");
        return;
    };
    let p = proj.display().to_string();
    let tr = Temp::new("priv-ref");
    let tx = Temp::new("priv-rs");
    let mut failures: Vec<String> = Vec::new();
    // 1. Builds.
    for (name, flags) in [
        ("exact", vec!["--exact", "--verify"]),
        ("dev", vec![]),
        ("harness", vec!["--harness", "--no-overlay"]),
        ("single", vec!["--single"]),
        ("lite", vec!["--single", "--lite"]),
    ] {
        let mk = |t: &Temp| -> (Vec<String>, PathBuf) {
            let out = t.path(&format!("{name}/page.html"));
            let mut a = args(&["build", "--project", &p]);
            a.extend(flags.iter().map(|s| (*s).to_owned()));
            a.extend(["--out".to_owned(), out.display().to_string()]);
            (a, out)
        };
        let (ar, outr) = mk(&tr);
        let (ax, outx) = mk(&tx);
        let (cr, lr, msr) = node(&ar);
        let (cx, lx, msx) = rust(&ax);
        let hr = normalize_html(&std::fs::read(&outr).unwrap());
        let hx = normalize_html(&std::fs::read(&outx).unwrap());
        let equal = hr == hx;
        eprintln!(
            "build {name}: page {}, reference {msr} ms, rust {msx} ms, {} bytes",
            if equal { "equal" } else { "DIFFERS" },
            hx.len()
        );
        if !equal {
            failures.push(format!("build {name}: page differs"));
        }
        if cr != cx || !same_lines(&lr[1..], &lx[1..], &tr.text(), &tx.text()) {
            failures.push(format!("build {name}: report differs ({cr} / {cx})"));
        }
    }
    // 2. Split of the source page, as the last split did, into new projects; then a re-split.
    let m: serde_json::Value =
        serde_json::from_slice(&std::fs::read(proj.join("project.json")).unwrap()).unwrap();
    let source = m["source"]["path"]
        .as_str()
        .map(PathBuf::from)
        .filter(|s| s.is_file());
    match source {
        None => eprintln!("project.json source.path is absent or not a file: split not compared"),
        Some(src) => {
            let granularity = m["split"]["granularity"]
                .as_str()
                .unwrap_or("file")
                .to_owned();
            let groups = proj.join("split.groups.json");
            let split_args = |t: &Temp| -> Vec<String> {
                let mut a = args(&[
                    "split",
                    "--from",
                    &src.display().to_string(),
                    "--project",
                    &t.path("p").display().to_string(),
                    "--no-assets",
                    "--id",
                    "p",
                ]);
                a.extend(["--granularity".to_owned(), granularity.clone()]);
                if granularity == "declaration" {
                    a.extend(["--groups".to_owned(), groups.display().to_string()]);
                }
                a
            };
            for round in ["split", "re-split"] {
                let (cr, lr, msr) = node(&split_args(&tr));
                let (cx, lx, msx) = rust(&split_args(&tx));
                let same_tree = tree(&tr.path("p"), &tr.text()) == tree(&tx.path("p"), &tx.text());
                let same_report = cr == cx && same_lines(&lr, &lx, &tr.text(), &tx.text());
                eprintln!("{round} ({granularity}): files {}, report {}, reference {msr} ms, rust {msx} ms", if same_tree { "equal" } else { "DIFFER" }, if same_report { "equal" } else { "DIFFERS" });
                if !same_tree || !same_report {
                    failures.push(format!("{round}: differs"));
                }
            }
            // The exact build of the new project is the source page.
            let out = tx.path("exact.html");
            let (code, _, _) = rust(&args(&[
                "build",
                "--project",
                &tx.path("p").display().to_string(),
                "--exact",
                "--out",
                &out.display().to_string(),
                "--verify",
            ]));
            if code != 0 || std::fs::read(&out).unwrap() != std::fs::read(&src).unwrap() {
                failures.push("exact build of the new split differs from the page".to_owned());
            }
        }
    }
    // 3. Component templates: the clean text of the reference.
    let templates = proj.join("components").join("templates");
    if templates.is_dir() {
        let script = "import { readdirSync, readFileSync } from 'node:fs'; import { join } from 'node:path'; import { pathToFileURL } from 'node:url';\
            const { sanitizeTemplate } = await import(pathToFileURL(join(process.cwd(), 'tux/lib/overrides.mjs')).href);\
            const d = process.argv[1]; const out = {}; for (const f of readdirSync(d)) out[f] = sanitizeTemplate(readFileSync(join(d, f), 'utf8'));\
            process.stdout.write(JSON.stringify(out));";
        let out = Command::new("node")
            .args(["--input-type=module", "-e", script])
            .arg(&templates)
            .current_dir(repo_root())
            .output()
            .unwrap();
        let want: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
        let mut same = 0;
        for (f, w) in want.as_object().unwrap() {
            let html =
                String::from_utf8_lossy(&std::fs::read(Path::new(&templates).join(f)).unwrap())
                    .into_owned();
            if turboux_build::sanitize::sanitize_template(&html) == w.as_str().unwrap() {
                same += 1;
            } else {
                failures.push("a component template cleans differently".to_owned());
            }
        }
        eprintln!(
            "templates: {same} of {} clean to the text of the reference",
            want.as_object().unwrap().len()
        );
    }
    assert!(failures.is_empty(), "{failures:?}");
}
