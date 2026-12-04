//! Equality with the reference on a private project. Runs only when `TURBOUX_PRIVATE_PROJECT`
//! names a project folder and `node` is on the path: the reference (`tux/bin/tux.mjs`) and this
//! crate run the same commands on two copies of the project, and the outputs must be equal
//! after normalization. Nothing of the project is written to the repository.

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

fn reference(args: &[String]) -> (u8, String, f64) {
    let t = Instant::now();
    let out = Command::new("node")
        .arg(repo().join("tux").join("bin").join("tux.mjs"))
        .args(args)
        .current_dir(repo())
        .output()
        .expect("node");
    let code = out.status.code().unwrap_or(99) as u8;
    (
        code,
        String::from_utf8_lossy(&out.stdout).into_owned(),
        t.elapsed().as_secs_f64(),
    )
}

fn ours(args: &[String]) -> (u8, String, f64) {
    let t = Instant::now();
    let (code, out) = run(args);
    (code, out, t.elapsed().as_secs_f64())
}

fn copy_project(src: &Path, dst: &Path) {
    copy_dir(src, dst, &|p| {
        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let parent = p
            .parent()
            .and_then(Path::file_name)
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        (name == "screens" || name == ".turboux") && p.parent() == Some(src)
            || (parent == "golden" && name.to_ascii_lowercase().ends_with(".png"))
    });
}

struct Pair {
    root: PathBuf,
    a: PathBuf,
    b: PathBuf,
}

impl Pair {
    fn args(dir: &Path, list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.replace("@P", &fwd(dir))).collect()
    }

    /// Runs one command on both copies; returns (problems, reference seconds, our seconds).
    fn run(&self, list: &[&str]) -> (Vec<String>, f64, f64) {
        let (ca, oa, ta) = reference(&Pair::args(&self.a, list));
        let (cb, ob, tb) = ours(&Pair::args(&self.b, list));
        let na = normalize(&oa, &self.a, &self.root);
        let nb = normalize(&ob, &self.b, &self.root);
        let mut problems = Vec::new();
        if ca != cb {
            problems.push(format!("{list:?}: exit {cb}, reference {ca}"));
        }
        if na != nb {
            problems.push(format!("{list:?}: stdout {}", first_diff(&na, &nb)));
        }
        (problems, ta, tb)
    }

    fn file(&self, name: &str, order_free: bool) -> Vec<String> {
        let read = |dir: &Path| {
            let v = norm_json(&read_json(&dir.join(name)), dir, &self.root);
            if order_free {
                sorted(&v)
            } else {
                v
            }
        };
        let (a, b) = (read(&self.a), read(&self.b));
        if a == b {
            Vec::new()
        } else {
            vec![format!("{name}: {}", first_diff(&show(&a), &show(&b)))]
        }
    }
}

#[test]
fn private_project_equals_the_reference() {
    let Ok(dir) = std::env::var("TURBOUX_PRIVATE_PROJECT") else {
        return;
    };
    let src = PathBuf::from(dir);
    let root = temp_root("private");
    let pair = Pair {
        a: root.join("ref").join("proj"),
        b: root.join("rs").join("proj"),
        root: root.clone(),
    };
    copy_project(&src, &pair.a);
    copy_project(&src, &pair.b);
    let mut problems = Vec::new();
    let mut timing = Vec::new();
    let steps: [(&str, &[&str]); 5] = [
        (
            "lint",
            &[
                "lint",
                "--project",
                "@P",
                "--golden",
                "@P/golden",
                "--json",
                "@P/lint-f.json",
            ],
        ),
        ("tokens", &["tokens", "extract", "--project", "@P"]),
        (
            "components",
            &["components", "extract", "--project", "@P", "--no-templates"],
        ),
        (
            "provenance list",
            &["provenance", "list", "--project", "@P"],
        ),
        (
            "provenance fill",
            &["provenance", "fill", "--project", "@P"],
        ),
    ];
    for (name, list) in steps {
        let (p, ta, tb) = pair.run(list);
        problems.extend(p);
        timing.push(format!("{name}: reference {ta:.3} s, rust {tb:.3} s"));
    }
    // The stdout of components has a timing; the files carry the data.
    problems.retain(|p| !(p.contains("components") && p.contains("browser pass")));
    let f = |dir: &Path| norm_json(&read_json(&dir.join("lint-f.json")), dir, &root);
    if f(&pair.a) != f(&pair.b) {
        problems.push(format!(
            "findings.json: {}",
            first_diff(&show(&f(&pair.a)), &show(&f(&pair.b)))
        ));
    }
    problems.extend(pair.file("tokens/tokens.json", false));
    problems.extend(pair.file("components/components.json", false));
    problems.extend(pair.file("provenance.json", true));
    // A lint after the removal of the token registry: the legacy count mode.
    for p in [&pair.a, &pair.b] {
        let _ = std::fs::remove_file(p.join("tokens").join("tokens.json"));
    }
    let (p, ta, tb) = pair.run(&[
        "lint",
        "--project",
        "@P",
        "--golden",
        "@P/golden",
        "--only",
        "token.no-raw-value",
        "--quiet",
    ]);
    problems.extend(p);
    timing.push(format!(
        "lint legacy tokens: reference {ta:.3} s, rust {tb:.3} s"
    ));
    for t in &timing {
        println!("{t}");
    }
    let _ = std::fs::remove_dir_all(&root);
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}
