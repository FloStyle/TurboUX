//! Shared round-trip harness: classify each file of a project folder, load it into its type,
//! write it back and compare.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

use std::path::{Path, PathBuf};

use turboux_core::json::{self, Json, JsonStyle};
use turboux_core::model::capture::{Contract, ContractLatest, Geometry, GoldenIndex};
use turboux_core::model::design::{
    BindingsFile, ComponentsFile, Concept, DecisionsFile, IntakeMeta, LintBaseline,
    LintFindingsFile, RuleConfig, ScreenSpec, TokensFile, UnrealIndex, VocabularyFile,
};
use turboux_core::model::flow::{Flow, IdMapFile, StatesFile};
use turboux_core::model::project::{ChunkMap, ProjectManifest, SplitGroups};
use turboux_core::model::records::{FeedbackFile, OverridesFile, ProvenanceFile, TrackerFile};
use turboux_core::model::service::{JobsFile, JournalEntry};
use turboux_core::model::{Document, FileModel};

/// Result of one file.
#[derive(Debug)]
pub struct Outcome {
    /// Project-relative name with `/`.
    pub rel: String,
    /// Model type name.
    pub kind: &'static str,
    /// `None`: loaded and equal. `Some(text)`: the problem.
    pub problem: Option<String>,
    /// The writer style that reproduces the bytes, when one does.
    pub style: Option<&'static str>,
    /// Byte equality of the typed write, when a style applies.
    pub bytes_equal: Option<bool>,
}

/// Unordered deep equality: objects compare by key, numbers by value.
pub fn same(a: &Json, b: &Json) -> bool {
    match (a, b) {
        (Json::Object(x), Json::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        (Json::Array(x), Json::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(v, w)| same(v, w))
        }
        (Json::Number(x), Json::Number(y)) => x.as_f64() == y.as_f64(),
        _ => a == b,
    }
}

/// First difference between two trees, as a path, for the report.
pub fn first_difference(a: &Json, b: &Json, at: &str) -> String {
    match (a, b) {
        (Json::Object(x), Json::Object(y)) => {
            for (k, v) in x.iter() {
                match y.get(k) {
                    None => return format!("{at}.{k} lost"),
                    Some(w) if !same(v, w) => return first_difference(v, w, &format!("{at}.{k}")),
                    _ => {}
                }
            }
            for (k, _) in y.iter() {
                if x.get(k).is_none() {
                    return format!("{at}.{k} added");
                }
            }
            format!("{at}: objects differ")
        }
        (Json::Array(x), Json::Array(y)) => {
            if x.len() != y.len() {
                return format!("{at}: length {} -> {}", x.len(), y.len());
            }
            for (i, (v, w)) in x.iter().zip(y).enumerate() {
                if !same(v, w) {
                    return first_difference(v, w, &format!("{at}[{i}]"));
                }
            }
            format!("{at}: arrays differ")
        }
        _ => format!("{at}: {} -> {}", a.kind(), b.kind()),
    }
}

fn style_name(s: JsonStyle) -> &'static str {
    match s {
        JsonStyle::SERVICE => "service",
        JsonStyle::TOOL => "tool",
        JsonStyle::CONTRACT => "contract",
        JsonStyle::GOLDEN => "golden",
        JsonStyle::AUTHORED => "authored",
        JsonStyle::JOURNAL => "journal",
        JsonStyle::COMPACT => "compact",
        _ => "other",
    }
}

fn check<T: FileModel>(rel: &str, bytes: &[u8]) -> Outcome {
    let kind = std::any::type_name::<T>()
        .rsplit("::")
        .next()
        .unwrap_or("?");
    let mut out = Outcome {
        rel: rel.to_owned(),
        kind,
        problem: None,
        style: None,
        bytes_equal: None,
    };
    let doc = match Document::<T>::load(bytes) {
        Ok(d) => d,
        Err(e) => {
            out.problem = Some(format!("load: {e}"));
            return out;
        }
    };
    let tree = match doc.tree() {
        Ok(t) => t,
        Err(e) => {
            out.problem = Some(format!("write: {e}"));
            return out;
        }
    };
    if !same(&doc.source, &tree) {
        out.problem = Some(format!(
            "semantic change: {}",
            first_difference(&doc.source, &tree, "$")
        ));
        return out;
    }
    if let Some(style) = json::detect_style(bytes, &doc.source) {
        out.style = Some(style_name(style));
        let text = json::to_string(&tree, style);
        out.bytes_equal = Some(text.as_bytes() == bytes);
        if text.as_bytes() != bytes {
            out.problem = Some(format!(
                "bytes differ in style {} ({})",
                style_name(style),
                first_line_difference(bytes, text.as_bytes())
            ));
        }
    }
    out
}

fn first_line_difference(a: &[u8], b: &[u8]) -> String {
    let a = String::from_utf8_lossy(a);
    let b = String::from_utf8_lossy(b);
    for (i, (x, y)) in a.lines().zip(b.lines()).enumerate() {
        if x != y {
            let cut = |s: &str| s.chars().take(120).collect::<String>();
            return format!("line {}: {:?} / {:?}", i + 1, cut(x), cut(y));
        }
    }
    format!("line counts {} / {}", a.lines().count(), b.lines().count())
}

fn check_journal(rel: &str, bytes: &[u8]) -> Outcome {
    let mut out = Outcome {
        rel: rel.to_owned(),
        kind: "JournalEntry",
        problem: None,
        style: Some("journal"),
        bytes_equal: Some(true),
    };
    let text = String::from_utf8_lossy(bytes);
    for (i, line) in text.split_terminator('\n').enumerate() {
        let r = check::<JournalEntry>(&format!("{rel}:{}", i + 1), line.as_bytes());
        if let Some(p) = r.problem {
            out.problem = Some(format!("line {}: {p}", i + 1));
            out.bytes_equal = Some(false);
            return out;
        }
    }
    out
}

/// Classifies one project-relative JSON name and checks it, or `None` for a file the model
/// does not cover.
pub fn check_file(rel: &str, bytes: &[u8], manifest_states: &str) -> Option<Outcome> {
    let parts: Vec<&str> = rel.split('/').collect();
    let name = *parts.last()?;
    Some(match parts.as_slice() {
        ["project.json"] => check::<ProjectManifest>(rel, bytes),
        ["flow.json"] => check::<Flow>(rel, bytes),
        [n] if *n == manifest_states => check::<StatesFile>(rel, bytes),
        ["split.groups.json"] => check::<SplitGroups>(rel, bytes),
        ["provenance.json"] => check::<ProvenanceFile>(rel, bytes),
        ["overrides.json"] => check::<OverridesFile>(rel, bytes),
        ["journal.jsonl"] => check_journal(rel, bytes),
        ["ids", _] => check::<IdMapFile>(rel, bytes),
        ["feedback", _] => check::<FeedbackFile>(rel, bytes),
        ["tracker", "status.json"] => check::<TrackerFile>(rel, bytes),
        ["tokens", "tokens.json"] => check::<TokensFile>(rel, bytes),
        ["components", "components.json"] => check::<ComponentsFile>(rel, bytes),
        ["components", "vocabulary.json"] => check::<VocabularyFile>(rel, bytes),
        ["bindings", "unreal.json"] => check::<BindingsFile>(rel, bytes),
        ["rules", "decisions.json"] => check::<DecisionsFile>(rel, bytes),
        ["rules", "lint-baseline.json"] => check::<LintBaseline>(rel, bytes),
        ["rules", _] => check::<RuleConfig>(rel, bytes),
        ["modules", _] if name.ends_with(".chunks.json") => check::<ChunkMap>(rel, bytes),
        ["screens", _, "screen.json"] => check::<ScreenSpec>(rel, bytes),
        ["screens", _, "latest.json"] => check::<ContractLatest>(rel, bytes),
        ["screens", _, rev, "contract.json"] if rev.starts_with("rev-") => {
            check::<Contract>(rel, bytes)
        }
        ["golden", "index.json"] => check::<GoldenIndex>(rel, bytes),
        ["golden", _] if name.ends_with(".geom.json") => check::<Geometry>(rel, bytes),
        [".turboux", "jobs.json"] => check::<JobsFile>(rel, bytes),
        [".turboux", "unreal-index.json"] => check::<UnrealIndex>(rel, bytes),
        [".turboux", "lint", "findings.json"] => check::<LintFindingsFile>(rel, bytes),
        ["concepts", _, _, "concept.json"] => check::<Concept>(rel, bytes),
        ["intake", _, "intake.json"] => check::<IntakeMeta>(rel, bytes),
        _ => return None,
    })
}

/// Every `.json` and `.jsonl` file under `root`, sorted, except the folders of assets.
pub fn json_files(root: &Path) -> Vec<PathBuf> {
    let skip = [
        "img",
        "fonts",
        "video",
        "vendor",
        "embedded",
        "node_modules",
        "golden-build",
        "share",
        "thumbs",
    ];
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in entries.flatten() {
            let p = e.path();
            let Ok(ft) = e.file_type() else { continue };
            let name = e.file_name().to_string_lossy().into_owned();
            if ft.is_dir() {
                if !skip.contains(&name.as_str()) {
                    stack.push(p);
                }
            } else if ft.is_file()
                && (name.ends_with(".json") || name.ends_with(".jsonl"))
                && !name.contains(".tmp-")
            {
                out.push(p);
            }
        }
    }
    out.sort();
    out
}

/// Runs the harness on a project folder. Returns the outcomes and the unclassified names.
pub fn run(root: &Path) -> (Vec<Outcome>, Vec<String>) {
    let manifest_states = std::fs::read(root.join("project.json"))
        .ok()
        .and_then(|b| Document::<ProjectManifest>::load(&b).ok())
        .and_then(|d| d.value.states)
        .unwrap_or_else(|| "states.json".to_owned());
    let mut outcomes = Vec::new();
    let mut other = Vec::new();
    for path in json_files(root) {
        let rel = path
            .strip_prefix(root)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        let bytes = std::fs::read(&path).unwrap_or_default();
        match check_file(&rel, &bytes, &manifest_states) {
            Some(o) => outcomes.push(o),
            None => other.push(rel),
        }
    }
    (outcomes, other)
}

/// The report text of a run.
pub fn report(outcomes: &[Outcome], other: &[String]) -> String {
    let mut s = String::new();
    let ok = outcomes.iter().filter(|o| o.problem.is_none()).count();
    let bytes = outcomes
        .iter()
        .filter(|o| o.bytes_equal == Some(true))
        .count();
    s.push_str(&format!(
        "{} files: {ok} round trip with no semantic change, {bytes} byte-equal, {} with a problem, {} not modelled\n",
        outcomes.len(),
        outcomes.len() - ok,
        other.len()
    ));
    for o in outcomes.iter().filter(|o| o.problem.is_some()) {
        s.push_str(&format!(
            "  {} [{}]: {}\n",
            o.rel,
            o.kind,
            o.problem.as_deref().unwrap_or("")
        ));
    }
    for r in other {
        s.push_str(&format!("  not modelled: {r}\n"));
    }
    s
}
