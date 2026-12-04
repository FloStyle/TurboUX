//! Helpers of the integration tests: temporary copies of a project, the steps of
//! `tests/cases.json`, normalization of outputs (the same as `make-expected.mjs`).
#![allow(dead_code)]
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

use regex::Regex;
use turboux_core::json::{self, Json, JsonStyle, ObjectMap};
use turboux_lint::cli;

/// The repository root.
pub fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..")
}

/// The demo project.
pub fn demo() -> PathBuf {
    repo().join("examples").join("live-demo")
}

static N: AtomicU64 = AtomicU64::new(0);

/// A new empty folder under the temporary folder.
pub fn temp_root(tag: &str) -> PathBuf {
    let n = N.fetch_add(1, Ordering::Relaxed);
    let t = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir =
        std::env::temp_dir().join(format!("turboux-lint-{tag}-{}-{n}-{t}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Copies a folder; `skip` filters by path.
pub fn copy_dir(src: &Path, dst: &Path, skip: &dyn Fn(&Path) -> bool) {
    std::fs::create_dir_all(dst).unwrap();
    for e in std::fs::read_dir(src).unwrap() {
        let e = e.unwrap();
        let p = e.path();
        if skip(&p) {
            continue;
        }
        let to = dst.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&p, &to, skip);
        } else {
            std::fs::copy(&p, &to).unwrap();
        }
    }
}

/// Copies the demo project without its golden pictures.
pub fn copy_demo(dst: &Path) {
    copy_dir(&demo(), dst, &|p| {
        p.extension().is_some_and(|e| e.eq_ignore_ascii_case("png"))
    });
}

/// Forward-slash form of a path.
pub fn fwd(p: &Path) -> String {
    p.display().to_string().replace('\\', "/")
}

/// Normalizes an output text: project and output folders, dates, timings.
pub fn normalize(text: &str, proj: &Path, out: &Path) -> String {
    let mut t = text.to_owned();
    for (p, tag) in [(proj, "<P>"), (out, "<O>")] {
        let native = p.display().to_string();
        for v in [
            native.clone(),
            native.replace('\\', "/"),
            native.replace('/', "\\"),
        ] {
            t = t.replace(&v, tag);
        }
    }
    static RE: OnceLock<[Regex; 3]> = OnceLock::new();
    let [tags, date, ms] = RE.get_or_init(|| {
        [
            Regex::new(r#"(<[PO]>)([^\s"'<>]*)"#).unwrap(),
            Regex::new(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z").unwrap(),
            Regex::new(r"browser pass (\d+) states, \d+ ms").unwrap(),
        ]
    });
    t = tags
        .replace_all(&t, |c: &regex::Captures<'_>| {
            format!("{}{}", &c[1], c[2].replace('\\', "/"))
        })
        .into_owned();
    t = date.replace_all(&t, "<date>").into_owned();
    ms.replace_all(&t, "browser pass $1 states, <ms> ms")
        .into_owned()
}

/// Normalizes every string (keys and values) of a tree.
pub fn norm_json(v: &Json, proj: &Path, out: &Path) -> Json {
    match v {
        Json::String(s) => Json::from(normalize(s, proj, out)),
        Json::Array(items) => Json::Array(items.iter().map(|x| norm_json(x, proj, out)).collect()),
        Json::Object(m) => {
            let mut o = ObjectMap::new();
            for (k, x) in m.iter() {
                o.insert(normalize(k, proj, out).into(), norm_json(x, proj, out));
            }
            Json::Object(o)
        }
        other => other.clone(),
    }
}

/// The tree with the keys of every object in sort order.
pub fn sorted(v: &Json) -> Json {
    match v {
        Json::Array(items) => Json::Array(items.iter().map(sorted).collect()),
        Json::Object(m) => {
            let mut entries: Vec<(&Box<str>, &Json)> = m.iter().collect();
            entries.sort_by(|a, b| a.0.cmp(b.0));
            let mut o = ObjectMap::new();
            for (k, x) in entries {
                o.insert(k.clone(), sorted(x));
            }
            Json::Object(o)
        }
        other => other.clone(),
    }
}

/// Parses a JSON text (16 MiB at most).
pub fn parse(text: &str) -> Json {
    json::parse(text.as_bytes(), 128 << 20, "test").unwrap()
}

/// Reads and parses a JSON file.
pub fn read_json(p: &Path) -> Json {
    parse(&std::fs::read_to_string(p).unwrap())
}

/// Runs a command of the crate: exit code and standard output.
pub fn run(args: &[String]) -> (u8, String) {
    let mut out = Vec::new();
    let (name, rest) = args.split_first().unwrap();
    let code = cli::run_command(name, rest, &mut out).unwrap_or(1);
    (code, String::from_utf8(out).unwrap())
}

/// Runs a command and gives the error text of a failure.
pub fn run_err(args: &[String]) -> (u8, String, Option<String>) {
    let mut out = Vec::new();
    let (name, rest) = args.split_first().unwrap();
    match cli::run_command(name, rest, &mut out) {
        Ok(c) => (c, String::from_utf8(out).unwrap(), None),
        Err(e) => (1, String::from_utf8(out).unwrap(), Some(e.to_string())),
    }
}

/// Text of a tree for messages.
pub fn show(v: &Json) -> String {
    json::to_string(v, JsonStyle::AUTHORED)
}

/// The first differing line of two texts, for a failure message.
pub fn first_diff(a: &str, b: &str) -> String {
    for (i, (x, y)) in a.lines().zip(b.lines()).enumerate() {
        if x != y {
            return format!("line {}:\n  expected {x}\n  actual   {y}", i + 1);
        }
    }
    format!(
        "line counts {} and {}",
        a.lines().count(),
        b.lines().count()
    )
}

/// Applies one step of `tests/cases.json` to a project copy; a `run` step gives its exit code
/// and normalized standard output.
pub fn apply_step(step: &Json, proj: &Path, out: &Path) -> Option<(u8, String)> {
    let at = |p: &str| match p.strip_prefix("@O/") {
        Some(rest) => out.join(rest),
        None => proj.join(p),
    };
    let text = |k: &str| step.get(k).and_then(Json::as_str);
    if let Some(w) = text("write") {
        let f = at(w);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        if let Some(v) = step.get("json") {
            std::fs::write(&f, json::to_string(v, JsonStyle::AUTHORED)).unwrap();
        } else if let Some(b) = text("base64") {
            std::fs::write(&f, base64_decode(b)).unwrap();
        } else {
            std::fs::write(&f, text("text").unwrap()).unwrap();
        }
    } else if let Some(a) = text("append") {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new()
            .append(true)
            .open(at(a))
            .unwrap();
        f.write_all(text("text").unwrap().as_bytes()).unwrap();
    } else if let Some(c) = text("copy") {
        let to = at(text("to").unwrap());
        std::fs::create_dir_all(to.parent().unwrap()).unwrap();
        std::fs::copy(at(c), to).unwrap();
    } else if let Some(state) = text("geomAppend") {
        let f = proj.join("golden").join(format!("{state}.geom.json"));
        let mut g = read_json(&f);
        let add = step
            .get("elements")
            .and_then(Json::as_array)
            .unwrap()
            .clone();
        if let Some(Json::Array(list)) = g.as_object_mut().unwrap().get_mut("elements") {
            list.extend(add);
        }
        std::fs::write(&f, json::to_string(&g, JsonStyle::GOLDEN)).unwrap();
    } else if let Some(spec) = step.get("renameToken").or_else(|| step.get("removeToken")) {
        let rename = step.get("renameToken").is_some();
        let f = proj.join("tokens").join("tokens.json");
        let mut reg = read_json(&f);
        let group = spec.get("group").and_then(Json::as_str).unwrap();
        let value = spec.get("value").and_then(Json::as_str).unwrap();
        let groups = reg.as_object_mut().unwrap().get_mut("groups").unwrap();
        let Some(Json::Array(list)) = groups.as_object_mut().unwrap().get_mut(group) else {
            panic!("no group {group}")
        };
        if rename {
            let t = list
                .iter_mut()
                .find(|t| t.get("value").and_then(Json::as_str) == Some(value))
                .unwrap();
            let name = spec.get("name").cloned().unwrap();
            t.as_object_mut().unwrap().insert("name".into(), name);
        } else {
            list.retain(|t| t.get("value").and_then(Json::as_str) != Some(value));
        }
        std::fs::write(&f, json::to_string(&reg, JsonStyle::COMPACT)).unwrap();
    } else if let Some(args) = step.get("run").and_then(Json::as_array) {
        let args: Vec<String> = args
            .iter()
            .map(|a| {
                a.as_str()
                    .unwrap()
                    .replace("@P", &fwd(proj))
                    .replace("@O", &fwd(out))
            })
            .collect();
        let (code, stdout) = run(&args);
        return Some((code, normalize(&stdout, proj, out)));
    } else {
        panic!("unknown step {}", show(step));
    }
    None
}

fn base64_decode(s: &str) -> Vec<u8> {
    let val = |c: u8| -> u32 {
        match c {
            b'A'..=b'Z' => u32::from(c - b'A'),
            b'a'..=b'z' => u32::from(c - b'a') + 26,
            b'0'..=b'9' => u32::from(c - b'0') + 52,
            b'+' => 62,
            b'/' => 63,
            _ => 0,
        }
    };
    let clean: Vec<u8> = s.bytes().filter(|c| *c != b'=').collect();
    let mut out = Vec::new();
    for chunk in clean.chunks(4) {
        let mut n = 0u32;
        for (i, c) in chunk.iter().enumerate() {
            n |= val(*c) << (18 - 6 * i as u32);
        }
        let bytes = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
        out.extend_from_slice(&bytes[..chunk.len().saturating_sub(1)]);
    }
    out
}

/// Reads an output of a case: JSON files as trees, `.jsonl` as a list of trees, else text.
pub fn read_output(name: &str, proj: &Path, out: &Path) -> Json {
    let f = match name.strip_prefix("@O/") {
        Some(rest) => out.join(rest),
        None => proj.join(name),
    };
    let text = std::fs::read_to_string(&f).unwrap_or_else(|e| panic!("{}: {e}", f.display()));
    if name.ends_with(".jsonl") {
        Json::Array(
            text.lines()
                .filter(|l| !l.is_empty())
                .map(|l| norm_json(&parse(l), proj, out))
                .collect(),
        )
    } else if name.ends_with(".json") {
        norm_json(&parse(&text), proj, out)
    } else {
        Json::from(normalize(&text, proj, out))
    }
}
