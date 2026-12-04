//! Feedback files of the overlay (`commands/feedback.mjs` of the reference): validation,
//! import into `feedback/`, merge of every file, and the Markdown list.
//!
//! An import never changes the file: the project keeps what the reviewer sent.

use std::collections::{HashMap, HashSet};

use turboux_core::json::Json;
use turboux_core::storage::{ProjectPath, ProjectStore};
use turboux_core::validate::MAX_SERVICE_FILE;

use crate::js::{self, parse_iso_ms};
use crate::jsonv::{self, get_list, truthy};
use crate::project::Project;
use crate::{Error, Result};

/// Largest feedback file: 4 MiB.
pub const MAX_FEEDBACK_FILE: usize = MAX_SERVICE_FILE;

/// Problems of a feedback document (`validateFeedback`); empty when valid.
pub fn validate_feedback(doc: &Json) -> Vec<String> {
    let mut errs = Vec::new();
    if !matches!(doc, Json::Object(_)) {
        return vec!["the file is not a JSON object".to_owned()];
    }
    if jsonv::get_str(doc, "format") != Some("turboux-feedback") {
        errs.push(format!(
            "format is \"{}\", expected \"turboux-feedback\"",
            jsonv::js_string(doc.get("format"))
        ));
    }
    if doc.get("version").and_then(Json::as_f64) != Some(1.0) {
        errs.push(format!(
            "version is {}, expected 1",
            jsonv::js_stringify(doc.get("version"))
        ));
    }
    if jsonv::get_text(doc, "project").is_none() {
        errs.push("project is missing".to_owned());
    }
    let Some(comments) = doc.get("comments").and_then(Json::as_array) else {
        errs.push("comments is not an array".to_owned());
        return errs;
    };
    let mut seen: HashSet<u64> = HashSet::new();
    for (i, c) in comments.iter().enumerate() {
        let at = format!("comments[{i}]");
        if !matches!(c, Json::Object(_)) {
            errs.push(format!("{at} is not an object"));
            continue;
        }
        match jsonv::integer(c.get("n")).filter(|n| *n >= 1.0) {
            None => errs.push(format!("{at}.n must be a positive integer")),
            Some(n) => {
                // A checked positive integer.
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let k = n as u64;
                if !seen.insert(k) {
                    errs.push(format!("{at}.n {} is used twice", js::num(n)));
                }
            }
        }
        if jsonv::get_text(c, "elementId").is_none() {
            errs.push(format!("{at}.elementId is missing"));
        }
        if !matches!(jsonv::get_str(c, "idSource"), Some("map" | "auto")) {
            errs.push(format!("{at}.idSource must be \"map\" or \"auto\""));
        }
        if jsonv::get_str(c, "stateKey").is_none() {
            errs.push(format!("{at}.stateKey is missing"));
        }
        if jsonv::get_str(c, "text").is_none_or(|t| js::js_trim(t).is_empty()) {
            errs.push(format!("{at}.text is empty"));
        }
        if !matches!(jsonv::get_str(c, "status"), Some("open" | "done")) {
            errs.push(format!("{at}.status must be \"open\" or \"done\""));
        }
        if let Some(r) = c.get("rect") {
            let ok = r.as_array().is_some_and(|a| {
                a.len() == 4 && a.iter().all(|v| v.as_f64().is_some_and(f64::is_finite))
            });
            if !ok {
                errs.push(format!("{at}.rect must be [x, y, w, h]"));
            }
        }
        if let Some(d) = c.get("createdAt") {
            if date_ms(Some(d)).is_none() {
                errs.push(format!("{at}.createdAt is not a date"));
            }
        }
    }
    errs
}

/// `Date.parse` of a value (ISO forms, see [`parse_iso_ms`]).
fn date_ms(v: Option<&Json>) -> Option<i64> {
    v.and_then(Json::as_str).and_then(parse_iso_ms)
}

/// One feedback file of a project.
#[derive(Debug, Clone)]
pub struct FeedbackFile {
    /// File name.
    pub file: String,
    /// Raw bytes.
    pub raw: Vec<u8>,
    /// Parsed document, `None` when it is not JSON.
    pub doc: Option<Json>,
}

/// The `feedback/*.json` files of a project, sorted by name.
pub fn read_feedback_files(project: &Project) -> Result<Vec<FeedbackFile>> {
    let mut out = Vec::new();
    for f in project.files("feedback")? {
        if !f.ends_with(".json") {
            continue;
        }
        let Some(raw) = project.read(&format!("feedback/{f}"), MAX_FEEDBACK_FILE)? else {
            continue;
        };
        let doc = jsonv::parse(&raw, MAX_FEEDBACK_FILE, &f).ok();
        out.push(FeedbackFile { file: f, raw, doc });
    }
    Ok(out)
}

/// Merges every valid file (`mergeFeedback`). One comment can be in several exports: the copy
/// from the newest export wins. The result is sorted by creation date.
pub fn merge_feedback(files: &[FeedbackFile]) -> Vec<Json> {
    let mut order: Vec<String> = Vec::new();
    let mut by_key: HashMap<String, (Json, i64)> = HashMap::new();
    for f in files {
        let Some(doc) = f.doc.as_ref().filter(|d| validate_feedback(d).is_empty()) else {
            continue;
        };
        let when = date_ms(doc.get("exportedAt")).unwrap_or(0);
        for c in get_list(doc, "comments") {
            let author = c
                .get("author")
                .filter(|v| truthy(Some(v)))
                .or_else(|| doc.get("author").filter(|v| truthy(Some(v))))
                .cloned()
                .unwrap_or_else(|| jsonv::s("anonymous"));
            let key = match c.get("uid").filter(|v| truthy(Some(v))) {
                Some(u) => format!("uid:{}", jsonv::js_string(Some(u))),
                None => {
                    let part = |v: Option<&Json>| match v {
                        None | Some(Json::Null) => String::new(),
                        other => jsonv::js_string(other),
                    };
                    format!(
                        "key:{}|{}|{}",
                        part(Some(&author)),
                        part(c.get("createdAt")),
                        part(c.get("text"))
                    )
                }
            };
            let newer = by_key.get(&key).is_none_or(|(_, w)| when >= *w);
            if newer {
                let mut m = c.as_object().cloned().unwrap_or_default();
                m.insert("author".into(), author);
                m.insert("file".into(), jsonv::s(&f.file));
                m.insert("when".into(), Json::from(u64::try_from(when).unwrap_or(0)));
                if by_key
                    .insert(key.clone(), (Json::Object(m), when))
                    .is_none()
                {
                    order.push(key);
                }
            }
        }
    }
    let mut out: Vec<Json> = order
        .into_iter()
        .filter_map(|k| by_key.remove(&k).map(|x| x.0))
        .collect();
    out.sort_by(|a, b| {
        js::locale_compare(
            &jsonv::js_string(a.get("createdAt")),
            &jsonv::js_string(b.get("createdAt")),
        )
    });
    out
}

/// The Markdown list of the comments (`feedbackMarkdown`), open ones only unless `all`.
pub fn feedback_markdown(comments: &[Json], title: &str, all: bool, skipped: &[String]) -> String {
    let shown: Vec<&Json> = comments
        .iter()
        .filter(|c| all || jsonv::get_str(c, "status") == Some("open"))
        .collect();
    let mut order: Vec<String> = Vec::new();
    let mut groups: HashMap<String, Vec<&Json>> = HashMap::new();
    for c in &shown {
        let id = jsonv::js_string(c.get("elementId"));
        groups.entry(id.clone()).or_insert_with(|| {
            order.push(id.clone());
            Vec::new()
        });
        if let Some(g) = groups.get_mut(&id) {
            g.push(c);
        }
    }
    order.sort_by(|a, b| js::cmp16(a, b));
    let hidden = comments.len() - shown.len();
    let mut lines = vec![
        format!("# {} feedback: {title}", if all { "All" } else { "Open" }),
        String::new(),
        format!(
            "{} comment(s) on {} element(s).{}",
            shown.len(),
            order.len(),
            if hidden > 0 {
                format!(" {hidden} done comment(s) not shown (--all shows them).")
            } else {
                String::new()
            }
        ),
        String::new(),
    ];
    for id in &order {
        let list = groups.get(id).map_or(&[][..], Vec::as_slice);
        let auto = list
            .first()
            .is_some_and(|c| jsonv::get_str(c, "idSource") == Some("auto"));
        lines.push(format!(
            "## `{}`{}",
            crate::contract::code(id),
            if auto {
                " (automatic ID, no map entry)"
            } else {
                ""
            }
        ));
        lines.push(String::new());
        for c in list {
            let rect = match c.get("rect").and_then(Json::as_array) {
                Some(r) => {
                    let v = |i: usize| jsonv::js_string(r.get(i));
                    format!(" rect {}, {}, {} x {}", v(0), v(1), v(2), v(3))
                }
                None => String::new(),
            };
            let text = one_line(&jsonv::js_string(c.get("text")));
            let created = match c.get("createdAt") {
                None | Some(Json::Null) => String::new(),
                v => jsonv::js_string(v),
            };
            let selector = c.get("selector").filter(|v| truthy(Some(v)));
            let selector = selector.map_or_else(|| "-".to_owned(), |v| jsonv::js_string(Some(v)));
            lines.push(format!(
                "- [{}] {}",
                if jsonv::get_str(c, "status") == Some("done") {
                    "x"
                } else {
                    " "
                },
                md_text(&text)
            ));
            lines.push(format!(
                "  - {}, {}, state `{}`,{rect}, selector `{}`, file `{}` #{}",
                md_text(&jsonv::js_string(c.get("author"))),
                md_text(js::head16(&created, 10)),
                crate::contract::code(&jsonv::js_string(c.get("stateKey"))),
                crate::contract::code(&selector),
                crate::contract::code(&jsonv::js_string(c.get("file"))),
                jsonv::js_string(c.get("n"))
            ));
        }
        lines.push(String::new());
    }
    if !skipped.is_empty() {
        lines.push("## Files not read".to_owned());
        lines.push(String::new());
        for s in skipped {
            lines.push(format!("- {s}"));
        }
        lines.push(String::new());
    }
    lines.join("\n")
}

/// `String(text).replace(/\s*\n\s*/g, ' / ')`.
fn one_line(s: &str) -> String {
    if !s.contains('\n') {
        return s.to_owned();
    }
    let mut out = String::with_capacity(s.len());
    for (i, part) in s.split('\n').enumerate() {
        if i > 0 {
            out.push_str(" / ");
        }
        let mut p = part;
        if i > 0 {
            p = p.trim_start_matches(js::is_space);
        }
        if i + 1 < s.split('\n').count() {
            p = p.trim_end_matches(js::is_space);
        }
        out.push_str(p);
    }
    out
}

/// Free text of a reviewer in a Markdown list: no link, picture or raw markup. Plain text
/// gives the text of the reference.
fn md_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '<' => out.push_str("&lt;"),
            ']' if chars.peek() == Some(&'(') => out.push_str("]\\"),
            c => out.push(c),
        }
    }
    out
}

/// Result of an import.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Imported {
    /// The same bytes are already in this file.
    Duplicate(String),
    /// Written as this file.
    New {
        /// File name under `feedback/`.
        file: String,
        /// Comments.
        comments: usize,
        /// Open comments.
        open: usize,
        /// Author of the export.
        author: String,
    },
}

/// Imports an export into `feedback/<date>-<author>-<n>.json` (bytes unchanged). `force`
/// accepts a file of another project. `now` is the date of the run (ISO).
pub fn import(
    project: &Project,
    raw: &[u8],
    name: &str,
    force: bool,
    now: &str,
) -> Result<Imported> {
    let doc = jsonv::parse(raw, MAX_FEEDBACK_FILE, name)
        .map_err(|e| Error::fail(format!("not JSON: {e}")))?;
    let errs = validate_feedback(&doc);
    if !errs.is_empty() {
        return Err(Error::fail(format!(
            "invalid feedback file {name}:\n  - {}",
            errs.join("\n  - ")
        )));
    }
    let pid = project.id();
    let file_project = jsonv::js_string(doc.get("project"));
    if file_project != pid && !force {
        return Err(Error::fail(format!(
            "the file is for project \"{file_project}\", this project is \"{pid}\" (use --force to import anyway)"
        )));
    }
    let existing = read_feedback_files(project)?;
    if let Some(f) = existing.iter().find(|f| f.raw == raw) {
        return Ok(Imported::Duplicate(f.file.clone()));
    }
    let date = date_ms(doc.get("exportedAt"))
        .filter(|ms| *ms != 0)
        .and_then(js::iso_from_ms)
        .unwrap_or_else(|| now.to_owned());
    let author_raw = doc.get("author").filter(|v| truthy(Some(v)));
    let mut author_slug =
        js::slug(&author_raw.map_or_else(|| "anonymous".to_owned(), |a| jsonv::js_string(Some(a))));
    if author_slug.is_empty() {
        author_slug = "anonymous".to_owned();
    }
    let stem = format!("{}-{author_slug}", js::head16(&date, 10));
    let taken: HashSet<String> = project.files("feedback")?.into_iter().collect();
    let mut n = 1u64;
    while taken.contains(&format!("{stem}-{n}.json")) {
        n += 1;
    }
    let file = format!("{stem}-{n}.json");
    let path = ProjectPath::new(&format!("feedback/{file}"))?;
    project.store.write_blob(&path, raw, MAX_FEEDBACK_FILE)?;
    let comments = get_list(&doc, "comments");
    Ok(Imported::New {
        file,
        comments: comments.len(),
        open: comments
            .iter()
            .filter(|c| jsonv::get_str(c, "status") == Some("open"))
            .count(),
        author: author_raw.map_or_else(|| "anonymous".to_owned(), |a| jsonv::js_string(Some(a))),
    })
}

/// Names of the files that `list` skips, with their first problem.
pub fn skipped_files(files: &[FeedbackFile]) -> Vec<String> {
    files
        .iter()
        .filter_map(|f| match &f.doc {
            None => Some(format!("feedback/{}: not JSON", f.file)),
            Some(d) => validate_feedback(d)
                .first()
                .map(|e| format!("feedback/{}: {e}", f.file)),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jsonv::{s, Obj};

    #[test]
    fn hostile_feedback_documents_are_refused() {
        assert_eq!(
            validate_feedback(&Json::Null),
            vec!["the file is not a JSON object"]
        );
        let doc = Obj::new()
            .set("format", s("turboux-feedback"))
            .set("version", Json::from(1u64))
            .set("project", s("p"))
            .set(
                "comments",
                Json::Array(vec![
                    Json::Null,
                    Obj::new()
                        .set("n", Json::from(1u64))
                        .set("elementId", s("a"))
                        .set("idSource", s("map"))
                        .set("stateKey", s("k"))
                        .set("text", s("  "))
                        .set("status", s("open"))
                        .set("createdAt", s("yesterday"))
                        .build(),
                ]),
            )
            .build();
        let e = validate_feedback(&doc);
        assert!(e.contains(&"comments[0] is not an object".to_owned()));
        assert!(e.contains(&"comments[1].text is empty".to_owned()));
        assert!(e.contains(&"comments[1].createdAt is not a date".to_owned()));
    }

    #[test]
    fn lines_join() {
        assert_eq!(one_line("a \n  b\nc"), "a / b / c");
        assert_eq!(
            md_text("see [x](http://e) <b>"),
            "see [x]\\(http://e) &lt;b>"
        );
    }
}
