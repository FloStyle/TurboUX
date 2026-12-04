//! Provenance coverage (`SPEC_TURBOUX2` 9.7). `fill` adds one `unknown` rule per folder and file
//! type for the asset files that match no rule. It never sets another value: only the UI owner
//! states `game`, `authored` or `ai-*` as a fact.
//!
//! Difference from the reference (its bug, fixed): the glob of an added rule keeps the case of
//! the extension, so the rule covers its files (`img/*.PNG`); the reference wrote `img/*.png`, which
//! does not match `a.PNG`, and each later fill added the same rule again.

use std::collections::{HashMap, HashSet};

use turboux_core::ids::Revision;
use turboux_core::json::{self, Json, JsonStyle};
use turboux_core::storage::{Change, ProjectStore, UpdateRequest};
use turboux_core::validate::{MAX_JOURNAL_SUMMARY, MAX_SERVICE_FILE};

use crate::assets::{AssetIndex, ProvenanceRules};
use crate::error::{LintError, LintResult};
use crate::js::{self, Obj};
use crate::project::{read_json, rel, walk_files, Project, MAX_RULE_FILE};

/// The folders of the rule: `rules/provenance.json` `folders`, else the asset folders of the
/// manifest and `embedded`.
pub fn provenance_folders(cfg: Option<&Json>, asset_dirs: &[String]) -> Vec<String> {
    match cfg
        .and_then(|c| js::get(c, "folders"))
        .and_then(Json::as_array)
    {
        Some(list) => list.iter().map(js::string_of).collect(),
        None => asset_dirs
            .iter()
            .cloned()
            .chain(["embedded".to_owned()])
            .collect(),
    }
}

/// Asset files with no rule, grouped by folder and extension.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Uncovered {
    /// Folder of the files.
    pub dir: String,
    /// Extension as written (empty when none). The glob keeps its case, because a glob is case
    /// sensitive: the reference lowercased it, so `a.PNG` stayed uncovered after a fill.
    pub ext: String,
    /// The files.
    pub files: Vec<String>,
    /// The glob of the rule to add (`<dir>/*.<ext>`).
    pub glob: String,
}

/// `s.slice(0, i)` with the JavaScript meaning of a negative end.
fn js_slice_to(s: &str, i: Option<usize>) -> &str {
    match i {
        Some(i) => s.get(..i).unwrap_or(s),
        None => {
            let mut it = s.char_indices();
            it.next_back().map_or("", |(k, _)| s.get(..k).unwrap_or(""))
        }
    }
}

/// `uncovered`: the files that match no record, grouped by folder and extension in first-seen
/// order.
pub fn uncovered(files: &[String], rules: &ProvenanceRules<'_>) -> Vec<Uncovered> {
    let mut groups: Vec<Uncovered> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    for f in files {
        if rules.of(f).is_some() {
            continue;
        }
        let i = f.rfind('/');
        let dir = js_slice_to(f, i).to_owned();
        let name = i.map_or(f.as_str(), |i| f.get(i + 1..).unwrap_or(""));
        let ext = name.rfind('.').map_or(String::new(), |d| {
            name.get(d + 1..).unwrap_or("").to_owned()
        });
        let k = format!("{dir}|{ext}");
        let gi = *index.entry(k).or_insert_with(|| {
            let glob = format!(
                "{dir}/*{}",
                if ext.is_empty() {
                    String::new()
                } else {
                    format!(".{ext}")
                }
            );
            groups.push(Uncovered {
                dir,
                ext,
                files: Vec::new(),
                glob,
            });
            groups.len() - 1
        });
        if let Some(g) = groups.get_mut(gi) {
            g.files.push(f.clone());
        }
    }
    groups
}

fn kind_of(ext: &str) -> &'static str {
    match ext {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" => "picture",
        "svg" => "vector picture",
        "ico" => "icon",
        "ttf" | "otf" | "woff" | "woff2" => "font",
        "mp4" | "webm" => "video",
        "mp3" | "wav" => "sound",
        "js" | "mjs" => "script",
        "json" => "data",
        _ => "file",
    }
}

/// The hint of an added rule: what the files are and, for embedded files, which source files
/// and keys hold their data URIs.
pub fn hint_for(g: &Uncovered, index: &AssetIndex) -> String {
    let kind = kind_of(&g.ext.to_lowercase());
    let mut h = format!(
        "Added by tux provenance fill: {} {kind} file(s) in {}/ with no rule.",
        g.files.len(),
        g.dir
    );
    if g.dir == "embedded" || g.dir.starts_with("embedded/") {
        let want: HashSet<&str> = g.files.iter().map(String::as_str).collect();
        let mut src: Vec<(String, Vec<String>)> = Vec::new();
        let mut names: Vec<String> = Vec::new();
        for rec in index.records() {
            let Some(file) = rec.file.as_deref().filter(|f| want.contains(f)) else {
                continue;
            };
            for s in &rec.sources {
                match src.iter_mut().find(|x| x.0 == *s) {
                    Some(slot) => {
                        if !slot.1.iter().any(|x| x == file) {
                            slot.1.push(file.to_owned());
                        }
                    }
                    None => src.push((s.clone(), vec![file.to_owned()])),
                }
            }
            for n in &rec.names {
                if !names.contains(n) {
                    names.push(n.clone());
                }
            }
        }
        if !src.is_empty() {
            let parts: Vec<String> = src
                .iter()
                .map(|(s, n)| format!("{s}: {}", n.len()))
                .collect();
            h.push_str(&format!(
                " Data URIs of the page sources ({}).",
                parts.join(", ")
            ));
        }
        if !names.is_empty() {
            let shown: Vec<&str> = names.iter().take(12).map(String::as_str).collect();
            let more = if names.len() > 12 {
                format!(" and {} more", names.len() - 12)
            } else {
                String::new()
            };
            h.push_str(&format!(" Source keys: {}{more}.", shown.join(", ")));
        }
    } else if g.dir.split('/').next() == Some("vendor") {
        h.push_str(" Third-party code or data, not game art.");
    } else if kind == "font" {
        h.push_str(" Font files: check the license and the game font asset.");
    }
    h.push_str(" Source not stated: the UI owner sets the value.");
    h
}

/// The coverage of a project: the provenance document, its file name and the uncovered groups.
#[derive(Debug)]
pub struct Coverage {
    /// File name of the provenance document.
    pub file: String,
    /// The document.
    pub doc: Json,
    /// Uncovered groups.
    pub groups: Vec<Uncovered>,
}

impl Coverage {
    /// Count of uncovered files.
    pub fn total(&self) -> usize {
        self.groups.iter().map(|g| g.files.len()).sum()
    }
}

/// Reads the provenance document and lists the uncovered files. Fails with `<file> has no
/// "assets" list` when the document is missing or has no list, and on bad JSON.
pub fn coverage(project: &Project) -> LintResult<Coverage> {
    let file = project.provenance_file().to_owned();
    let doc = read_json(&project.store, &file, MAX_SERVICE_FILE)?;
    let Some(doc) = doc.filter(|d| js::get_arr(d, "assets").is_some()) else {
        return Err(LintError::data(format!("{file} has no \"assets\" list")));
    };
    let cfg = read_json(
        &project.store,
        &format!("{}/provenance.json", project.rules_dir()),
        MAX_RULE_FILE,
    )?;
    let folders = provenance_folders(cfg.as_ref().filter(|c| js::truthy(c)), project.asset_dirs());
    let files = walk_files(&project.store, &folders, &|_| true)?;
    let assets = js::get_arr(&doc, "assets").map_or(&[][..], Vec::as_slice);
    let rules = ProvenanceRules::new(assets)?;
    let groups = uncovered(&files, &rules);
    Ok(Coverage { file, doc, groups })
}

/// One added rule.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AddedRule {
    /// Glob.
    pub glob: String,
    /// Hint.
    pub hint: String,
}

/// Result of [`fill`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FillResult {
    /// The added rules, in group order.
    pub added: Vec<AddedRule>,
    /// Files that the rules cover.
    pub files: usize,
    /// The new revision when the file was written.
    pub revision: Option<u64>,
}

/// `provenance fill`: appends one `unknown` rule per uncovered group (last, so it only catches
/// files that no rule matched), with revision + 1 and one journal line. With `dry_run`, writes
/// nothing. Fails on a revision conflict (the file changed on disk) and on a write error.
pub fn fill(project: &Project, cov: &Coverage, dry_run: bool) -> LintResult<FillResult> {
    let total = cov.total();
    if cov.groups.is_empty() {
        return Ok(FillResult {
            added: Vec::new(),
            files: 0,
            revision: None,
        });
    }
    let index = if cov.groups.iter().any(|g| g.dir.starts_with("embedded")) {
        AssetIndex::build(&project.store, &["modules", "styles"])?
    } else {
        AssetIndex::default()
    };
    let added: Vec<AddedRule> = cov
        .groups
        .iter()
        .map(|g| AddedRule {
            glob: g.glob.clone(),
            hint: hint_for(g, &index),
        })
        .collect();
    if dry_run {
        return Ok(FillResult {
            added,
            files: total,
            revision: None,
        });
    }
    let mut doc = cov.doc.clone();
    if let Some(Json::Array(list)) = doc.as_object_mut().and_then(|m| m.get_mut("assets")) {
        for a in &added {
            list.push(
                Obj::new()
                    .with("match", a.glob.as_str())
                    .with("provenance", "unknown")
                    .with("hint", a.hint.as_str())
                    .with("standsFor", Json::Null)
                    .build(),
            );
        }
    }
    let globs: Vec<&str> = added.iter().map(|a| a.glob.as_str()).collect();
    let summary = format!(
        "{} unknown rule(s) for {total} file(s): {}",
        added.len(),
        globs.join(", ")
    );
    let summary = js::prefix(&summary, MAX_JOURNAL_SUMMARY).to_owned();
    let expected = Revision::new(json::revision_of(&cov.doc))?;
    let request = UpdateRequest {
        expected: Some(expected),
        actor: "tux provenance fill",
        op: "provenance.fill",
        style: JsonStyle::TOOL,
        max_bytes: MAX_SERVICE_FILE,
    };
    let path = rel(&cov.file)?;
    let out = project.store.update(&path, &request, &mut |_| {
        Ok(Change::doc(doc.clone(), summary.clone()))
    })?;
    Ok(FillResult {
        added,
        files: total,
        revision: Some(out.revision.get()),
    })
}
