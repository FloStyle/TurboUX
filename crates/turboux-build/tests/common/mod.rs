//! Shared helpers of the integration tests.
#![allow(dead_code)]
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::Value;

/// The folder of this crate.
pub fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

/// The repository root.
pub fn repo_root() -> PathBuf {
    crate_dir().join("..").join("..")
}

/// A fixture file or folder.
pub fn fixture(rel: &str) -> PathBuf {
    crate_dir().join("tests").join("fixtures").join(rel)
}

/// An expected JSON document written by `make-expected.mjs`.
pub fn expected(rel: &str) -> Value {
    let p = crate_dir().join("tests").join("expected").join(rel);
    serde_json::from_slice(&std::fs::read(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display())))
        .unwrap()
}

/// An expected text file.
pub fn expected_text(rel: &str) -> String {
    std::fs::read_to_string(crate_dir().join("tests").join("expected").join(rel)).unwrap()
}

/// A temporary folder, removed on drop.
pub struct Temp(pub PathBuf);

impl Temp {
    pub fn new(tag: &str) -> Self {
        static N: AtomicUsize = AtomicUsize::new(0);
        let p = std::env::temp_dir().join(format!(
            "rc2-{tag}-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        Temp(p)
    }
    pub fn path(&self, rel: &str) -> PathBuf {
        let mut p = self.0.clone();
        for s in rel.split('/') {
            p.push(s);
        }
        p
    }
    pub fn text(&self) -> String {
        self.0.display().to_string()
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        for _ in 0..5 {
            if std::fs::remove_dir_all(&self.0).is_ok() || !self.0.exists() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }
}

/// Copies a folder tree.
pub fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let t = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &t);
        } else {
            std::fs::copy(e.path(), t).unwrap();
        }
    }
}

/// sha256 hex.
pub fn sha(b: &[u8]) -> String {
    turboux_build::legacy_html::sha256_hex(b)
}

/// Build date and tool name of the page config masked, as `make-expected.mjs` does.
pub fn normalize_html(b: &[u8]) -> Vec<u8> {
    let re_d = regex::bytes::Regex::new(r#""date":"[^"]*""#).unwrap();
    let re_t = regex::bytes::Regex::new(r#""tool":"[^"]*""#).unwrap();
    let a = re_d.replace_all(b, &b"\"date\":\"D\""[..]);
    re_t.replace_all(&a, &b"\"tool\":\"T\""[..]).into_owned()
}

/// A report line with the temporary folder as `<TMP>` and `/` separators.
pub fn norm_line(l: &str, tmp: &str) -> String {
    let root = turboux_build::split::resolve_path(&repo_root())
        .display()
        .to_string();
    l.replace(tmp, "<TMP>")
        .replace(&root, "<ROOT>")
        .replace('\\', "/")
}

/// Masks the parts of a report line that depend on the page size: the tool name of a dev or
/// single build has another length in the reference.
pub fn mask_size(l: &str) -> String {
    let re = regex::Regex::new(r"^  size \d+ bytes \([^)]*\), sha256 [0-9a-f]{64}$").unwrap();
    if re.is_match(l) {
        return "  size <S>".to_owned();
    }
    for key in [
        "  total ",
        "a full single file is about ",
        "a --lite build is about ",
    ] {
        if let Some(i) = l.find(key) {
            return format!("{}{key}<S>", &l[..i]);
        }
    }
    l.to_owned()
}

/// Runs a command through the library command line. Returns the exit code and the report
/// lines; a failure gives the line `FAIL: <message>`, as the reference test harness does.
pub fn run(argv: &[String]) -> (u8, Vec<String>) {
    let mut out: Vec<u8> = Vec::new();
    let r = turboux_build::cli::run_code(argv, &mut out);
    let mut lines: Vec<String> = String::from_utf8_lossy(&out)
        .lines()
        .map(str::to_owned)
        .collect();
    match r {
        Ok(code) => (code, lines),
        Err(turboux_build::cli::CliError::Fail { message, .. }) => {
            lines.push(format!("FAIL: {message}"));
            (1, lines)
        }
        Err(e) => panic!("{e}"),
    }
}

/// sha256 of each file under a folder, `project.json` normalized like the reference tree.
pub fn tree(dir: &Path, base: &str) -> serde_json::Map<String, Value> {
    let mut out = serde_json::Map::new();
    let fwd = base.replace('\\', "/");
    fn walk(d: &Path, root: &Path, fwd: &str, out: &mut serde_json::Map<String, Value>) {
        let mut entries: Vec<_> = std::fs::read_dir(d).unwrap().map(|e| e.unwrap()).collect();
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for e in entries {
            let p = e.path();
            if e.file_type().unwrap().is_dir() {
                walk(&p, root, fwd, out);
            } else {
                let mut b = std::fs::read(&p).unwrap();
                if e.file_name() == "project.json" {
                    let mut t = String::from_utf8(b).unwrap();
                    if let Some(i) = t.find("\"splitAt\": \"") {
                        let start = i + 12;
                        let end = start + t[start..].find('"').unwrap();
                        t.replace_range(start..end, "S");
                    }
                    if !fwd.is_empty() {
                        t = t.replace(fwd, "<TMP>");
                    }
                    b = t.into_bytes();
                }
                let rel = p
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                out.insert(rel, Value::String(sha(&b)));
            }
        }
    }
    if dir.exists() {
        walk(dir, dir, &fwd, &mut out);
    }
    out
}

/// The text of the page config script.
pub fn config_text(html: &[u8]) -> String {
    let t = String::from_utf8_lossy(html);
    let start = t
        .find("<script id=\"tux-config\">window.__TUX__ = ")
        .unwrap()
        + 41;
    let end = t[start..].find(";</script>").unwrap() + start;
    t[start..end].to_owned()
}
