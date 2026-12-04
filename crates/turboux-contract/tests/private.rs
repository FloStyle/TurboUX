//! Equality with the JavaScript reference on a private project. Runs only when the
//! environment variable `TURBOUX_PRIVATE_PROJECT` names a project folder and Node is on the
//! path. The project is never written: the test works on two temporary copies, one for the
//! reference and one for the port, with the frozen revisions removed so that every screen is
//! frozen again by both.

// Test helpers fail loudly on a broken fixture; style lints of a long scenario do not apply.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::too_many_lines,
    clippy::many_single_char_names,
    clippy::similar_names,
    clippy::default_trait_access,
    clippy::case_sensitive_file_extension_comparisons
)]

use std::path::{Path, PathBuf};
use std::process::Command;

use turboux_contract::cli::{run_in, Context};

const DATE: &str = "2026-01-02T03:04:05.678Z";

fn here() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let t = to.join(e.file_name());
        let ft = e.file_type().unwrap();
        if ft.is_dir() {
            copy_dir(&e.path(), &t);
        } else if ft.is_file() {
            std::fs::copy(e.path(), &t).unwrap();
        }
    }
}

fn files(dir: &Path, rel: &str, out: &mut Vec<String>) {
    let Ok(list) = std::fs::read_dir(dir.join(rel)) else {
        return;
    };
    for e in list {
        let e = e.unwrap();
        let name = e.file_name().to_string_lossy().into_owned();
        let r = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        if e.file_type().unwrap().is_dir() {
            files(dir, &r, out);
        } else if !name.ends_with(".lock") {
            out.push(r);
        }
    }
}

fn norm(s: &str) -> String {
    let date = regex::Regex::new(r"\d{4}-\d{2}-\d{2}T[\d:.]+Z").unwrap();
    let s = date.replace_all(s, "DATE");
    s.replace("tux 0.1.0", "TOOL")
        .replace("turboux 0.1.0", "TOOL")
}

fn compare_trees(a: &Path, b: &Path, rel: &str) -> usize {
    let (mut fa, mut fb) = (Vec::new(), Vec::new());
    files(a, rel, &mut fa);
    files(b, rel, &mut fb);
    fa.sort();
    fb.sort();
    assert_eq!(fa, fb, "file lists of {rel}");
    for f in &fa {
        let (x, y) = (
            std::fs::read(a.join(f)).unwrap(),
            std::fs::read(b.join(f)).unwrap(),
        );
        if x == y {
            continue;
        }
        let (p, q) = (
            norm(&String::from_utf8_lossy(&x)),
            norm(&String::from_utf8_lossy(&y)),
        );
        assert!(p == q, "{f} differs after normalization");
    }
    fa.len()
}

fn node(root: &Path, args: &[&str]) -> (i32, String) {
    let preload = url_of(&here().join("tests/fixed-date.mjs"));
    let out = Command::new("node")
        .current_dir(root)
        .arg("--import")
        .arg(preload)
        .arg(root.join("tux/bin/tux.mjs"))
        .args(args)
        .output()
        .expect("node");
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
    )
}

fn url_of(p: &Path) -> String {
    let s = std::path::absolute(p)
        .unwrap()
        .to_string_lossy()
        .replace('\\', "/");
    if s.starts_with('/') {
        format!("file://{s}")
    } else {
        format!("file:///{s}")
    }
}

fn port(ctx: &Context<'_>, args: &[&str]) -> (i32, String) {
    let argv: Vec<String> = args.iter().map(|x| (*x).to_owned()).collect();
    let mut out = Vec::new();
    let code = match run_in(ctx, &argv, &mut out) {
        Ok(c) => i32::from(c.0),
        Err(_) => 1,
    };
    (code, String::from_utf8(out).unwrap())
}

#[test]
#[allow(clippy::too_many_lines)]
fn private_project_equals_the_reference() {
    let Ok(src) = std::env::var("TURBOUX_PRIVATE_PROJECT") else {
        return;
    };
    let root = std::path::absolute(here().join("../..")).unwrap();
    let tmp = std::env::temp_dir().join(format!("turboux-contract-private-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let (a, b) = (tmp.join("a"), tmp.join("b"));
    copy_dir(Path::new(&src), &a);
    copy_dir(Path::new(&src), &b);
    for d in [&a, &b] {
        if let Ok(list) = std::fs::read_dir(d.join("screens")) {
            for sc in list {
                let sc = sc.unwrap().path();
                for e in std::fs::read_dir(&sc).unwrap() {
                    let e = e.unwrap();
                    let n = e.file_name().to_string_lossy().into_owned();
                    if n.starts_with("rev-") {
                        std::fs::remove_dir_all(e.path()).unwrap();
                    } else if n == "latest.json" {
                        std::fs::remove_file(e.path()).unwrap();
                    }
                }
            }
        }
    }
    let (sa, sb) = (
        a.to_str().unwrap().to_owned(),
        b.to_str().unwrap().to_owned(),
    );
    let lint = tmp.join("lint.json");
    let ls = lint.to_str().unwrap().to_owned();
    node(
        &root,
        &[
            "lint",
            "--project",
            &sa,
            "--golden",
            &format!("{sa}/golden"),
            "--json",
            &ls,
            "--quiet",
        ],
    );
    let ctx = Context {
        cwd: root.clone(),
        lint: None,
        date: Some(DATE.to_owned()),
        tool: "tux 0.1.0".to_owned(),
    };
    let mut screens: Vec<String> = std::fs::read_dir(a.join("ids"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".json") && !n.starts_with('_'))
        .map(|n| n.trim_end_matches(".json").to_owned())
        .collect();
    screens.sort();
    for s in &screens {
        let (ea, _) = node(
            &root,
            &[
                "freeze",
                "--project",
                &sa,
                "--screen",
                s,
                "--golden",
                &format!("{sa}/golden"),
            ],
        );
        let (eb, _) = port(
            &ctx,
            &[
                "freeze",
                "--project",
                &sb,
                "--screen",
                s,
                "--golden",
                &format!("{sb}/golden"),
                "--lint-json",
                &ls,
            ],
        );
        assert_eq!(ea, eb, "exit code of the freeze of a screen");
    }
    let n = compare_trees(&a, &b, "screens");
    assert!(n >= screens.len(), "contracts written");
    // A second freeze changes nothing: exit 1 on both.
    if let Some(s) = screens.first() {
        let (ea, _) = node(
            &root,
            &[
                "freeze",
                "--project",
                &sa,
                "--screen",
                s,
                "--golden",
                &format!("{sa}/golden"),
            ],
        );
        let (eb, _) = port(
            &ctx,
            &[
                "freeze",
                "--project",
                &sb,
                "--screen",
                s,
                "--golden",
                &format!("{sb}/golden"),
                "--lint-json",
                &ls,
            ],
        );
        assert_eq!((ea, eb), (1, 1));
    }
    let oa = tmp.join("oa");
    let ob = tmp.join("ob");
    for s in &screens {
        let (fa, fb) = (
            oa.join(format!("scene-{s}.json")),
            ob.join(format!("scene-{s}.json")),
        );
        node(
            &root,
            &[
                "scene",
                "--project",
                &sa,
                "--screen",
                s,
                "--out",
                fa.to_str().unwrap(),
            ],
        );
        port(
            &ctx,
            &[
                "scene",
                "--project",
                &sb,
                "--screen",
                s,
                "--out",
                fb.to_str().unwrap(),
            ],
        );
    }
    let run2 = |args: &[&str]| {
        let sub = |o: &Path, p: &str| -> Vec<String> {
            args.iter()
                .map(|x| x.replace("@P@", p).replace("@O@", o.to_str().unwrap()))
                .collect()
        };
        let a1 = sub(&oa, &sa);
        let b1 = sub(&ob, &sb);
        let (ea, la) = node(&root, &a1.iter().map(String::as_str).collect::<Vec<_>>());
        let (eb, lb) = port(&ctx, &b1.iter().map(String::as_str).collect::<Vec<_>>());
        assert_eq!(ea, eb, "exit code of {args:?}");
        (la, lb)
    };
    run2(&[
        "flow",
        "--project",
        "@P@",
        "--golden",
        "@P@/golden",
        "--out",
        "@O@/flow/flow.html",
    ]);
    run2(&[
        "tracker",
        "--project",
        "@P@",
        "--golden",
        "@P@/golden",
        "--out",
        "@O@/tracker/t.html",
    ]);
    run2(&["kit", "--project", "@P@", "--out", "@O@/kit.html"]);
    run2(&[
        "overrides",
        "list",
        "--project",
        "@P@",
        "--json",
        "@O@/ov.json",
    ]);
    let (la, lb) = run2(&["feedback", "list", "--project", "@P@", "--all"]);
    assert_eq!(norm(&la), norm(&lb), "feedback list");
    let (la, lb) = run2(&["unreal", "resolve", "--project", "@P@"]);
    assert_eq!(la, lb, "unreal resolve");
    // The flow page of the reference embeds its layout function with the line ends of its
    // checkout; the port embeds LF.
    for d in [&oa, &ob] {
        let f = d.join("flow/flow.html");
        let t = std::fs::read_to_string(&f).unwrap();
        let at = t.find("<script>\n").unwrap();
        let (head, tail) = t.split_at(at);
        std::fs::write(&f, format!("{head}{}", tail.replace("\r\n", "\n"))).unwrap();
        let _ = std::fs::remove_dir_all(d.join("flow/.thumbs"));
        let _ = std::fs::remove_dir_all(d.join("tracker/.thumbs"));
    }
    compare_trees(&oa, &ob, "");
    let _ = std::fs::remove_dir_all(&tmp);
}
