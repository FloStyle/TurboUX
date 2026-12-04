//! End-to-end proof on the demo project, with no Node: the pipeline of `tests/e2e/steps.json`
//! runs with the `turboux` binary on a copy of `examples/live-demo`, and every file of the
//! result equals the reference run in `tests/expected/e2e/` after the normalization of
//! `tests/e2e/run.mjs` (the same rules, written twice; `docs/turboux-cli.md`).
//!
//! Regenerate the expected files with the reference:
//! `node crates/turboux-cli/tests/e2e/run.mjs --expected` (it also checks that turboux equals
//! the reference on the same run).

// Test code: a failed step is a failed test.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::many_single_char_names,
    clippy::too_many_lines,
    clippy::case_sensitive_file_extension_comparisons
)]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use regex::Regex;
use sha2::{Digest, Sha256};
use turboux_core::json::{self, Json, JsonStyle};

const EXE: &str = env!("CARGO_BIN_EXE_turboux");

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn now_ms() -> i64 {
    i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap()
}

fn read_json(path: &Path) -> Json {
    json::parse(&std::fs::read(path).unwrap(), 1 << 26, "test").unwrap()
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let target = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &target);
        } else {
            std::fs::copy(e.path(), &target).unwrap();
        }
    }
}

/// Every file of a tree, relative path with "/" -> absolute path.
fn files(dir: &Path, base: &Path, out: &mut BTreeMap<String, PathBuf>) {
    let Ok(list) = std::fs::read_dir(dir) else {
        return;
    };
    for e in list {
        let e = e.unwrap();
        let p = e.path();
        if e.file_type().unwrap().is_dir() {
            files(&p, base, out);
        } else {
            let rel = p
                .strip_prefix(base)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            out.insert(rel, p);
        }
    }
}

struct Run {
    base: PathBuf,
    proj: PathBuf,
    out: PathBuf,
    page: PathBuf,
    screens: Vec<String>,
    start: i64,
    end: i64,
    injected: Option<(PathBuf, Vec<u8>)>,
}

impl Run {
    fn expand(&self, s: &str, screen: Option<&str>) -> String {
        s.replace("{PROJ}", &self.proj.to_string_lossy())
            .replace("{OUT}", &self.out.to_string_lossy())
            .replace("{PAGE}", &self.page.to_string_lossy())
            .replace("{FIRST_SCREEN}", &self.screens[0])
            .replace("{SCREEN}", screen.unwrap_or(""))
    }

    fn op(&mut self, name: &str) {
        match name {
            "inject-raw-value" => {
                let dir = self.proj.join("styles");
                let mut css: Vec<String> = std::fs::read_dir(&dir)
                    .unwrap()
                    .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                    .filter(|n| n.ends_with(".css"))
                    .collect();
                css.sort();
                let file = dir.join(&css[0]);
                let bytes = std::fs::read(&file).unwrap();
                let mut changed = bytes.clone();
                changed.extend_from_slice(b"\n.turboux-e2e-injected { color: #12345a; }\n");
                std::fs::write(&file, changed).unwrap();
                self.injected = Some((file, bytes));
            }
            "undo-raw-value" => {
                let (file, bytes) = self.injected.take().unwrap();
                std::fs::write(file, bytes).unwrap();
            }
            "shift-geometry" => {
                let flow = read_json(&self.proj.join("flow.json"));
                let state = flow.get("screens").unwrap().as_array().unwrap()[0]
                    .get("states")
                    .unwrap()
                    .as_array()
                    .unwrap()[0]
                    .as_str()
                    .unwrap()
                    .to_owned();
                let file = self.proj.join("golden").join(format!("{state}.geom.json"));
                let mut g = read_json(&file);
                let Some(Json::Array(elements)) = g.as_object_mut().unwrap().get_mut("elements")
                else {
                    panic!("no elements in {state}");
                };
                let e = elements
                    .iter_mut()
                    .find(|e| e.get("id").is_some() && e.get("rect").is_some())
                    .unwrap();
                let map = e.as_object_mut().unwrap();
                let Some(Json::Array(rect)) = map.get_mut("rect") else {
                    panic!("no rect");
                };
                let x = rect[0].as_f64().unwrap() + 3.5;
                rect[0] = Json::Number(serde_json::Number::from_f64(x).unwrap());
                let text = map
                    .get("text")
                    .and_then(Json::as_str)
                    .unwrap_or("")
                    .to_owned();
                map.insert("text".into(), Json::from(format!("{text} (e2e)")));
                std::fs::write(&file, json::to_string(&g, JsonStyle::GOLDEN)).unwrap();
            }
            other => panic!("unknown op {other}"),
        }
    }
}

/// The spellings of the work folder in outputs, longest first.
fn root_forms(base: &Path) -> Vec<String> {
    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    let raw = base.to_string_lossy().into_owned();
    let mut forms = Vec::new();
    for f in [raw.clone(), raw.replace('\\', "/")] {
        let j = f.replace('\\', "\\\\");
        forms.extend([f.clone(), j.clone(), esc(&f), esc(&j)]);
    }
    forms.sort_by_key(|f| std::cmp::Reverse(f.len()));
    forms.dedup();
    forms
}

struct Norm {
    forms: Vec<String>,
    start: i64,
    end: i64,
    after_root: Regex,
    tool: Regex,
    iso: Regex,
    minute: Regex,
    ms_json: Regex,
    ms: Regex,
    secs: Regex,
    size: Regex,
    log_tool: Regex,
}

impl Norm {
    fn new(run: &Run) -> Norm {
        let re = |p: &str| Regex::new(p).unwrap();
        Norm {
            forms: root_forms(&run.base),
            start: run.start,
            end: run.end,
            after_root: re(r#"ROOT[^\s"'<>|)`*]*"#),
            tool: re(r"\b(?:tux|turboux) \d+\.\d+\.\d+\b"),
            iso: re(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z"),
            minute: re(r"\b\d{4}-\d\d-\d\d \d\d:\d\d\b"),
            ms_json: re(r#""ms": \d+(?:\.\d+)?"#),
            ms: re(r"\b\d+(?:\.\d+)? ms\b"),
            secs: re(r"\b\d+(?:\.\d+)? s\)"),
            size: re(r"size \d+ bytes \([^)]*\), sha256 [0-9a-f]{64}"),
            log_tool: re(r"(?m)^(?:tux|turboux) "),
        }
    }

    /// The rules of `run.mjs`. A file that is not UTF-8 or has a NUL byte stays as it is.
    fn apply(&self, bytes: Vec<u8>, is_log: bool) -> Vec<u8> {
        let Ok(mut s) = String::from_utf8(bytes.clone()) else {
            return bytes;
        };
        if s.contains('\0') {
            return bytes;
        }
        for f in &self.forms {
            s = s.replace(f.as_str(), "ROOT");
        }
        s = self
            .after_root
            .replace_all(&s, |c: &regex::Captures<'_>| {
                c[0].replace("\\\\", "/").replace('\\', "/")
            })
            .into_owned();
        s = self.tool.replace_all(&s, "TOOL").into_owned();
        let window = |t: Option<i64>, before: i64| {
            t.is_some_and(|t| t >= self.start - before && t <= self.end + 2000)
        };
        s = self
            .iso
            .replace_all(&s, |c: &regex::Captures<'_>| {
                let t = turboux_contract::js::parse_iso_ms(&c[0]);
                if window(t, 2000) {
                    "DATE".to_owned()
                } else {
                    c[0].to_owned()
                }
            })
            .into_owned();
        s = self
            .minute
            .replace_all(&s, |c: &regex::Captures<'_>| {
                let t = turboux_contract::js::parse_iso_ms(&format!("{}Z", c[0].replace(' ', "T")));
                if window(t, 62_000) {
                    "DATE".to_owned()
                } else {
                    c[0].to_owned()
                }
            })
            .into_owned();
        s = self.ms_json.replace_all(&s, "\"ms\": 0").into_owned();
        s = self.ms.replace_all(&s, "N ms").into_owned();
        s = self.secs.replace_all(&s, "N s)").into_owned();
        s = self
            .size
            .replace_all(&s, "size SIZE, sha256 SHA")
            .into_owned();
        if is_log {
            s = self.log_tool.replace_all(&s, "TOOL ").into_owned();
        }
        s.into_bytes()
    }
}

#[test]
fn the_demo_pipeline_equals_the_reference() {
    let root = repo();
    let demo = root.join("examples/live-demo");
    let steps_doc = read_json(&root.join("crates/turboux-cli/tests/e2e/steps.json"));
    let manifest = read_json(&root.join("crates/turboux-cli/tests/expected/e2e/manifest.json"));
    // A folder with a space and "&", as in a user path.
    let base = Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("turboux e2e & test-{}", std::process::id()))
        .join("rust");
    let _ = std::fs::remove_dir_all(&base);
    let proj = base.join("proj");
    let out = base.join("out");
    copy_dir(&demo, &proj);
    std::fs::create_dir_all(&out).unwrap();
    let m = read_json(&proj.join("project.json"));
    let page = proj.join("source").join(
        m.get("source")
            .unwrap()
            .get("file")
            .unwrap()
            .as_str()
            .unwrap(),
    );
    let flow = read_json(&proj.join("flow.json"));
    let screens: Vec<String> = flow
        .get("screens")
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s.get("id").unwrap().as_str().unwrap().to_owned())
        .collect();
    let mut run = Run {
        base: base.clone(),
        proj,
        out,
        page,
        screens,
        start: now_ms(),
        end: 0,
        injected: None,
    };
    let mut logs: Vec<(String, String)> = Vec::new();
    let mut same_page = None;
    for st in steps_doc.get("steps").unwrap().as_array().unwrap() {
        let each = st.get("each").and_then(Json::as_str) == Some("screen");
        let list: Vec<Option<String>> = if each {
            run.screens.iter().cloned().map(Some).collect()
        } else {
            vec![None]
        };
        for screen in list {
            let name = run.expand(st.get("name").unwrap().as_str().unwrap(), screen.as_deref());
            if let Some(u) = st.get("unlessExists").and_then(Json::as_str) {
                if Path::new(&run.expand(u, screen.as_deref())).exists() {
                    continue;
                }
            }
            if st.get("ifGame").is_some() {
                // The demo has no game tree.
                continue;
            }
            if let Some(op) = st.get("op").and_then(Json::as_str) {
                run.op(op);
                logs.push((name, "exit null\n--- stdout\n--- stderr\n".to_owned()));
                continue;
            }
            let args: Vec<String> = st
                .get("args")
                .unwrap()
                .as_array()
                .unwrap()
                .iter()
                .map(|a| run.expand(a.as_str().unwrap(), screen.as_deref()))
                .collect();
            let r = Command::new(EXE)
                .args(&args)
                .current_dir(&root)
                .output()
                .unwrap();
            let code = r.status.code().map_or("null".to_owned(), |c| c.to_string());
            logs.push((
                name,
                format!(
                    "exit {code}\n--- stdout\n{}--- stderr\n{}",
                    String::from_utf8_lossy(&r.stdout),
                    String::from_utf8_lossy(&r.stderr)
                ),
            ));
            if let Some(f) = st.get("samePage").and_then(Json::as_str) {
                let built = std::fs::read(run.expand(f, None)).unwrap();
                same_page = Some(built == std::fs::read(&run.page).unwrap());
            }
        }
    }
    run.end = now_ms();
    std::fs::create_dir_all(base.join("log")).unwrap();
    for (name, text) in &logs {
        std::fs::write(base.join("log").join(format!("{name}.txt")), text).unwrap();
    }
    assert_eq!(same_page, Some(true), "build --exact differs from the page");

    let norm = Norm::new(&run);
    let mut tree = BTreeMap::new();
    files(&base, &base, &mut tree);
    tree.retain(|k, _| !k.ends_with(".turboux/write.lock"));
    let expected = manifest.as_object().unwrap();
    let mut problems = Vec::new();
    for (rel, path) in &tree {
        let Some(kind) = expected.get(rel.as_str()).and_then(Json::as_str) else {
            problems.push(format!("{rel}: not in the reference run"));
            continue;
        };
        let raw = std::fs::read(path).unwrap();
        let ok = match kind {
            "same" => rel
                .strip_prefix("proj/")
                .is_some_and(|r| std::fs::read(demo.join(r)).ok().as_deref() == Some(&raw[..])),
            "page" => std::fs::read(&run.page).unwrap() == raw,
            "text" => {
                let want = std::fs::read(
                    root.join("crates/turboux-cli/tests/expected/e2e/tree")
                        .join(rel),
                )
                .unwrap();
                norm.apply(raw, rel.starts_with("log/")) == want
            }
            hash => {
                let got = Sha256::digest(norm.apply(raw, false));
                let hex = got.iter().fold(String::new(), |mut h, b| {
                    use std::fmt::Write as _;
                    let _ = write!(h, "{b:02x}");
                    h
                });
                hash.strip_prefix("sha256:") == Some(hex.as_str())
            }
        };
        if !ok {
            problems.push(format!("{rel}: differs from the reference ({kind})"));
        }
    }
    for (rel, _) in expected.iter() {
        if !tree.contains_key(&**rel) {
            problems.push(format!("{rel}: missing (the reference wrote it)"));
        }
    }
    if problems.is_empty() {
        let _ = std::fs::remove_dir_all(base.parent().unwrap());
    }
    assert!(
        problems.is_empty(),
        "{} file(s) differ, work folder kept: {}\n{}",
        problems.len(),
        base.display(),
        problems.join("\n")
    );
}
