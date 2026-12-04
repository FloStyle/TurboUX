//! Override records to source (`override-source.mjs` and `tux overrides list` of the
//! reference): for each record, its target, selector and change, and the files and lines of
//! `styles/` and `modules/` that hold the classes, attribute values or text of the target.
//!
//! `tux overrides verify` needs a browser and lives in the capture crate; the functions it
//! needs from here are public: [`load_records`], [`geom_for`], [`affected_states`],
//! [`state_screen_map`].

use std::collections::{HashMap, HashSet};

use turboux_core::json::{self as cjson, Json};
use turboux_core::model::capture::{GeomElement, Geometry};
use turboux_core::model::records::{OverrideRecord, OverrideText};
use turboux_core::validate::overrides::{normalize_record, selector_for, RecordContext};
use turboux_core::validate::MAX_SERVICE_FILE;

use crate::js::{self, static_re};
use crate::jsonv::{self, get_list, int, s, truthy, Obj};
use crate::project::{latin1, list_source_files, Golden, IdMapEntry, Project, MAX_SOURCE_FILE};
use crate::Result;

/// Most records that a file may hold (`LIMITS.records`).
pub const MAX_RECORDS: usize = 2000;

/// The records of `overrides.json` after validation (`validateOverrides`).
#[derive(Debug, Clone, Default)]
pub struct LoadedOverrides {
    /// Revision of the file.
    pub revision: u64,
    /// Valid records, normalized.
    pub records: Vec<OverrideRecord>,
    /// One message per refused record.
    pub errors: Vec<String>,
}

/// Loads and validates `overrides.json` (a missing file is an empty list).
pub fn load_records(project: &Project, now: &str) -> Result<LoadedOverrides> {
    let Some(doc) = project.read_json("overrides.json", MAX_SERVICE_FILE)? else {
        return Ok(LoadedOverrides::default());
    };
    let Some(list) = doc.get("records").and_then(Json::as_array) else {
        return Ok(LoadedOverrides {
            errors: vec!["overrides: not { version, revision, records: [] }".to_owned()],
            ..LoadedOverrides::default()
        });
    };
    let mut out = LoadedOverrides {
        revision: jsonv::integer(doc.get("revision"))
            .filter(|r| *r >= 0.0)
            .map_or(0, |r| {
                // A checked non-negative integer.
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let v = r as u64;
                v
            }),
        ..LoadedOverrides::default()
    };
    if list.len() > MAX_RECORDS {
        out.errors
            .push(format!("overrides: more than {MAX_RECORDS} records"));
    }
    let ctx = RecordContext {
        now,
        nonce: "",
        components: None,
    };
    let mut seen = HashSet::new();
    for (i, rec) in list.iter().take(MAX_RECORDS).enumerate() {
        match normalize_record(rec, &ctx) {
            Err(errs) => out
                .errors
                .push(format!("records[{i}]: {}", errs.join("; "))),
            Ok(r) => {
                if seen.insert(r.id.to_string()) {
                    out.records.push(r);
                } else {
                    out.errors
                        .push(format!("records[{i}]: duplicate id {}", r.id));
                }
            }
        }
    }
    Ok(out)
}

/// The ID maps in the order of the side data of the reference (`loadSideData`): the order of
/// the flow with `screenOrder`, else file name order.
pub fn side_maps(maps: &[IdMapEntry], project: &Project) -> Vec<IdMapEntry> {
    let has_order = project
        .flow_quiet()
        .is_some_and(|f| f.value.screen_order.as_ref().is_some_and(|o| !o.is_empty()));
    let mut out = maps.to_vec();
    if !has_order {
        out.sort_by(|a, b| js::cmp16(&a.file, &b.file));
    }
    out
}

/// The first map entry of an element ID (`findIdEntry`).
pub fn find_id_entry<'a>(
    maps: &'a [IdMapEntry],
    id: &str,
) -> Option<&'a turboux_core::model::flow::IdElement> {
    maps.iter()
        .flat_map(|m| m.elements.iter())
        .find(|e| e.id.as_str() == id)
}

/// State -> screen from `flow.json` (screen state lists), else `states.json` `screen`
/// (`stateScreenMap`).
pub fn state_screen_map(project: &Project) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(flow) = project.read_json_quiet("flow.json") {
        for sc in get_list(&flow, "screens") {
            let id = jsonv::js_string(sc.get("id"));
            for st in get_list(sc, "states") {
                out.entry(jsonv::js_string(Some(st)))
                    .or_insert_with(|| id.clone());
            }
        }
    }
    if let Some(states) = project.read_json_quiet("states.json") {
        for st in get_list(&states, "states") {
            let (Some(id), Some(screen)) = (
                st.get("id").filter(|v| truthy(Some(v))),
                st.get("screen").filter(|v| truthy(Some(v))),
            ) else {
                continue;
            };
            out.entry(jsonv::js_string(Some(id)))
                .or_insert_with(|| jsonv::js_string(Some(screen)));
        }
    }
    out
}

static_re!(class_re, r"\.([A-Za-z_][A-Za-z0-9_-]*)");
static_re!(attr_re, r#"\[[^\]=]+=\s*["']?([^"'\]]+)["']?\]"#);

fn uniq(list: impl Iterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    list.filter(|x| seen.insert(x.clone())).collect()
}

/// Class names and attribute values that a selector names (`selectorNeedles`).
pub fn selector_needles(sel: &str) -> (Vec<String>, Vec<String>) {
    let classes = uniq(
        class_re()
            .captures_iter(sel)
            .filter_map(|c| c.get(1).map(|g| g.as_str().to_owned())),
    );
    let attrs = uniq(
        attr_re()
            .captures_iter(sel)
            .filter_map(|c| c.get(1).map(|g| g.as_str().to_owned())),
    );
    (classes, attrs)
}

/// The golden element of a record target (`targetElement`): by path, else by element ID and
/// instance.
pub fn target_element<'a>(
    geom: &'a Geometry,
    rec: &OverrideRecord,
    stage: &str,
) -> Option<&'a GeomElement> {
    let t = &rec.target;
    if let Some(path) = &t.path {
        let p = strip_stage(path, stage);
        if let Some(hit) = geom.elements.iter().find(|e| e.path == p) {
            return Some(hit);
        }
    }
    let id = t.id.as_ref()?;
    let list: Vec<&GeomElement> = geom
        .elements
        .iter()
        .filter(|e| e.id.as_ref().is_some_and(|x| x == id))
        .collect();
    let at = t.index.unwrap_or(1).max(1) as usize - 1;
    list.get(at).or_else(|| list.first()).copied()
}

/// `path.replace(/^\s*<stage>\s*>\s*/, '').replace(/\s*>\s*/g, '>')`.
fn strip_stage(path: &str, stage: &str) -> String {
    let t = path.trim_start_matches(js::is_space);
    let rest = t
        .strip_prefix(stage)
        .map(|r| r.trim_start_matches(js::is_space))
        .and_then(|r| r.strip_prefix('>'))
        .map_or(path, |r| r.trim_start_matches(js::is_space));
    let mut out = String::with_capacity(rest.len());
    for (i, part) in rest.split('>').enumerate() {
        if i > 0 {
            while out.ends_with(js::is_space) {
                out.pop();
            }
            out.push('>');
            out.push_str(part.trim_start_matches(js::is_space));
        } else {
            out.push_str(part);
        }
    }
    out
}

/// One needle: what to look for in the sources.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Needle {
    /// `class`, `attr` or `text`.
    pub kind: &'static str,
    /// The value.
    pub value: String,
}

/// Needles of one record (`recordNeedles`): classes and attribute values of its map selector,
/// classes and text of the golden element. Also the element and the map selector.
pub fn record_needles<'a>(
    rec: &OverrideRecord,
    maps: &[IdMapEntry],
    geom: Option<&'a Geometry>,
    stage: &str,
) -> (Vec<Needle>, Option<&'a GeomElement>, Option<String>) {
    let mut needles: Vec<Needle> = Vec::new();
    let mut add = |kind: &'static str, value: &str| {
        if !value.is_empty() && !needles.iter().any(|n| n.kind == kind && n.value == value) {
            needles.push(Needle {
                kind,
                value: value.to_owned(),
            });
        }
    };
    let entry = rec
        .target
        .id
        .as_ref()
        .and_then(|id| find_id_entry(maps, id.as_str()));
    let sel = entry.map_or_else(
        || rec.target.path.clone().unwrap_or_default(),
        |e| e.selector.clone(),
    );
    let (classes, attrs) = selector_needles(&sel);
    for c in &classes {
        add("class", c);
    }
    for a in &attrs {
        add("attr", a);
    }
    let el = geom.and_then(|g| target_element(g, rec, stage));
    if let Some(el) = el {
        for c in el.cls.split(js::is_space).filter(|c| !c.is_empty()) {
            add("class", c);
        }
        let text = js::js_trim(&el.text);
        if js::js_len(text) >= 3 {
            add("text", js::head16(text, 60));
        }
    }
    (needles, el, entry.map(|e| e.selector.clone()))
}

/// One line of a source that holds a needle.
#[derive(Debug, Clone)]
pub struct Hit {
    /// Project-relative file.
    pub file: String,
    /// Line, from 1.
    pub line: usize,
    /// Up to 140 characters around the match, printable ASCII.
    pub text: String,
}

/// The hits of one needle.
#[derive(Debug, Clone)]
pub struct Hint {
    /// Needle kind.
    pub kind: &'static str,
    /// Needle value.
    pub value: String,
    /// Lines that hold it.
    pub total: usize,
    /// The first places.
    pub hits: Vec<Hit>,
}

/// The source files of the hints, read once: (file, lines).
pub fn source_texts(project: &Project) -> Result<Vec<(String, Vec<String>)>> {
    let mut out = Vec::new();
    for f in list_source_files(project, &["styles", "modules"])? {
        let ext_ok = [".css", ".js", ".mjs"].iter().any(|e| f.ends_with(e));
        if !ext_ok {
            continue;
        }
        let Some(bytes) = project.read(&f, MAX_SOURCE_FILE)? else {
            continue;
        };
        let lines = latin1(&bytes).split('\n').map(str::to_owned).collect();
        out.push((f, lines));
    }
    Ok(out)
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

fn is_edge(c: char) -> bool {
    matches!(c, '"' | '\'' | '`' | ' ')
}

/// Start of the first match of a needle in a line, as the reference pattern finds it.
fn find_in(line: &str, n: &Needle) -> Option<usize> {
    if n.kind != "class" {
        return line.find(&n.value);
    }
    // `\.v(?![A-Za-z0-9_-])` or `["'` ]v(?=["'` ])`: the match starts one character before v.
    let mut from = 0;
    while let Some(j) = line
        .get(from..)
        .and_then(|r| r.find(&n.value))
        .map(|k| k + from)
    {
        let before = line.get(..j).and_then(|h| h.chars().next_back());
        let after = line.get(j + n.value.len()..).and_then(|t| t.chars().next());
        if let Some(b) = before {
            let start = j - b.len_utf8();
            if b == '.' && !after.is_some_and(is_word) {
                return Some(start);
            }
            if is_edge(b) && after.is_some_and(is_edge) {
                return Some(start);
            }
        }
        from = j + n.value.chars().next().map_or(1, char::len_utf8);
    }
    None
}

/// Files and lines of the sources that hold each needle (`sourceHints`), 6 places at most.
pub fn source_hints(texts: &[(String, Vec<String>)], needles: &[Needle]) -> Vec<Hint> {
    const MAX_HITS: usize = 6;
    let mut out = Vec::new();
    for n in needles {
        if js::js_len(&n.value) < 2 {
            continue;
        }
        let mut hits = Vec::new();
        let mut total = 0;
        for (f, lines) in texts {
            for (i, line) in lines.iter().enumerate() {
                let Some(at) = find_in(line, n) else { continue };
                total += 1;
                if hits.len() < MAX_HITS {
                    // Latin-1 text: one UTF-16 unit per character.
                    let idx = line.get(..at).map_or(0, |h| h.chars().count());
                    let from = idx.saturating_sub(50);
                    let text: String = line
                        .chars()
                        .skip(from)
                        .take(140)
                        .map(|c| if (' '..='~').contains(&c) { c } else { '?' })
                        .collect();
                    hits.push(Hit {
                        file: f.clone(),
                        line: i + 1,
                        text,
                    });
                }
            }
        }
        out.push(Hint {
            kind: n.kind,
            value: n.value.clone(),
            total,
            hits,
        });
    }
    out
}

/// Human summary of the change of a record (`changeText`).
pub fn change_text(rec: &OverrideRecord) -> String {
    let mut parts = Vec::new();
    if rec.is_insert() {
        parts.push(format!(
            "insert {} at index {}",
            rec.component.as_ref().map_or("undefined", |c| c.as_str()),
            rec.index.map_or_else(|| "-".to_owned(), |i| i.to_string())
        ));
    }
    for (k, v) in rec.css.iter() {
        parts.push(format!("{}: {v}", k.as_str()));
    }
    match &rec.text {
        None => {}
        Some(OverrideText::Plain(t)) => parts.push(format!("text: \"{}\"", js::head16(t, 60))),
        Some(other) => {
            let j = cjson::to_tree(other)
                .map(|t| jsonv::compact(&t))
                .unwrap_or_default();
            parts.push(format!("text: {}", js::head16(&j, 80)));
        }
    }
    if parts.is_empty() {
        "-".to_owned()
    } else {
        parts.join("; ")
    }
}

/// The golden geometry of a record: its state, else the first state of its screen that shows
/// the target, else the first state of its screen (`geomFor`).
pub fn geom_for(
    golden: &Golden,
    rec: &OverrideRecord,
    state_screen: &HashMap<String, String>,
) -> Result<Option<std::rc::Rc<Geometry>>> {
    if let Some(st) = &rec.state {
        if golden.ids.iter().any(|x| x == st.as_str()) {
            return golden.geom(st.as_str()).map(Some);
        }
    }
    let screen = rec.screen.as_ref().map(ToString::to_string);
    let cands: Vec<&String> = golden
        .ids
        .iter()
        .filter(|s| screen.is_none() || state_screen.get(*s) == screen.as_ref())
        .collect();
    for st in &cands {
        let g = golden.geom(st)?;
        if g.elements.iter().any(|e| e.id == rec.target.id) {
            return Ok(Some(g));
        }
    }
    match cands.first() {
        Some(st) => golden.geom(st).map(Some),
        None => Ok(None),
    }
}

/// States that a record changes (`affectedStates` of `verify`): its state, else the states of
/// its screen and every state whose geometry has the target ID.
pub fn affected_states(
    rec: &OverrideRecord,
    golden: &Golden,
    state_screen: &HashMap<String, String>,
) -> Result<Vec<String>> {
    if let Some(st) = &rec.state {
        return Ok(vec![st.to_string()]);
    }
    let mut out: Vec<String> = Vec::new();
    if let Some(screen) = &rec.screen {
        for st in &golden.ids {
            if state_screen.get(st).map(String::as_str) == Some(screen.as_str()) {
                out.push(st.clone());
            }
        }
    }
    if let Some(id) = &rec.target.id {
        for st in &golden.ids {
            let g = golden.geom(st)?;
            if g.elements.iter().any(|e| e.id.as_ref() == Some(id)) && !out.contains(st) {
                out.push(st.clone());
            }
        }
    }
    Ok(out)
}

/// One row of the list.
#[derive(Debug, Clone)]
pub struct Row {
    /// The record.
    pub record: OverrideRecord,
    /// The CSS selector of the record.
    pub selector: Option<String>,
    /// The selector of its ID map entry.
    pub map_selector: Option<String>,
    /// Change summary.
    pub change: String,
    /// Golden element `{ path, cls, rect, text }`.
    pub element: Option<Json>,
    /// Source hints.
    pub hints: Vec<Hint>,
}

/// The rows of `tux overrides list` for the records with `status` (all when `None`).
pub fn list_rows(
    project: &Project,
    loaded: &LoadedOverrides,
    maps: &[IdMapEntry],
    golden: Option<&Golden>,
    status: Option<&str>,
) -> Result<Vec<Row>> {
    let side = side_maps(maps, project);
    let state_screen = state_screen_map(project);
    let stage = project.stage();
    let texts = source_texts(project)?;
    let selector_of = |id: &str| find_id_entry(&side, id).map(|e| e.selector.clone());
    let mut rows = Vec::new();
    for r in &loaded.records {
        if status.is_some_and(|st| r.status.as_str() != st) {
            continue;
        }
        let geom = match golden {
            Some(g) => geom_for(g, r, &state_screen)?,
            None => None,
        };
        let (needles, element, map_selector) = record_needles(r, maps, geom.as_deref(), stage);
        let element = element.map(|e| {
            Obj::new()
                .set("path", s(&e.path))
                .set("cls", s(&e.cls))
                .set("rect", crate::contract::rect_json(e.rect.as_ref()))
                .set("text", s(&e.text))
                .build()
        });
        rows.push(Row {
            selector: selector_for(r, &selector_of, stage, false),
            map_selector,
            change: change_text(r),
            element,
            hints: source_hints(&texts, &needles),
            record: r.clone(),
        });
    }
    Ok(rows)
}

/// The console lines of the rows.
pub fn row_lines(rows: &[Row]) -> Vec<String> {
    let mut out = Vec::new();
    for r in rows {
        let rec = &r.record;
        let target = rec
            .target
            .id
            .as_ref()
            .map(ToString::to_string)
            .or_else(|| rec.target.path.clone())
            .unwrap_or_else(|| "undefined".to_owned());
        out.push(format!(
            "{} [{}] {target} {}/{}: {}",
            rec.id,
            rec.status.as_str(),
            rec.screen.as_ref().map_or("-", |x| x.as_str()),
            rec.state.as_ref().map_or("*", |x| x.as_str()),
            r.change
        ));
        out.push(format!(
            "    selector {}",
            r.selector.as_deref().unwrap_or("(none)")
        ));
        for h in &r.hints {
            for x in h.hits.iter().take(3) {
                out.push(format!(
                    "    {} {}: {}:{}  {}",
                    h.kind,
                    h.value,
                    x.file,
                    x.line,
                    js::head16(js::js_trim(&x.text), 90)
                ));
            }
        }
    }
    out
}

/// The rows as JSON (`--json`): `{ version, revision, records }`.
pub fn rows_json(rows: &[Row], revision: u64) -> Json {
    let list: Vec<Json> = rows
        .iter()
        .map(|r| {
            let rec = &r.record;
            let mut o = Obj::new()
                .set("id", s(rec.id.as_str()))
                .set("status", s(rec.status.as_str()))
                .set("op", s(rec.op.map_or("set", |op| op.as_str())))
                .set("target", cjson::to_tree(&rec.target).unwrap_or(Json::Null));
            let mut opt = |k: &str, v: Option<String>| {
                if let Some(v) = v {
                    o.put(k, s(&v));
                } else {
                    o.put(k, Json::Null);
                }
            };
            opt("screen", rec.screen.as_ref().map(ToString::to_string));
            opt("state", rec.state.as_ref().map(ToString::to_string));
            o.put("author", s(&rec.author));
            o.put("date", s(&rec.date));
            o.put("note", s(&rec.note));
            o.put("selector", jsonv::opt_s(r.selector.as_deref()));
            o.put("mapSelector", jsonv::opt_s(r.map_selector.as_deref()));
            o.put("change", s(&r.change));
            o.put("element", r.element.clone().unwrap_or(Json::Null));
            o.put(
                "hints",
                Json::Array(
                    r.hints
                        .iter()
                        .map(|h| {
                            Obj::new()
                                .set("kind", s(h.kind))
                                .set("value", s(&h.value))
                                .set("total", int(h.total))
                                .set(
                                    "hits",
                                    Json::Array(
                                        h.hits
                                            .iter()
                                            .map(|x| {
                                                Obj::new()
                                                    .set("file", s(&x.file))
                                                    .set("line", int(x.line))
                                                    .set("text", s(&x.text))
                                                    .build()
                                            })
                                            .collect(),
                                    ),
                                )
                                .build()
                        })
                        .collect(),
                ),
            );
            o.build()
        })
        .collect();
    Obj::new()
        .set("version", Json::from(1u64))
        .set("revision", Json::from(revision))
        .set("records", Json::Array(list))
        .build()
}

/// The Markdown list (`--md`).
pub fn list_markdown(project: &Project, revision: u64, rows: &[Row]) -> String {
    use crate::contract::code;
    use crate::js::esc_md;
    let mut l = vec![
        format!("# Override records to source: {}", esc_md(project.title())),
        String::new(),
        format!("Overrides revision {revision}. {} record(s).", rows.len()),
        "Each record is a request for a source change. Make the change in the files below, run `tux overrides verify --records <id> --close`, then the record goes.".to_owned(),
        String::new(),
    ];
    for r in rows {
        let rec = &r.record;
        let target = rec
            .target
            .id
            .as_ref()
            .map(ToString::to_string)
            .or_else(|| rec.target.path.clone())
            .unwrap_or_default();
        l.push(format!("## {}: `{}`", rec.id, esc_md(&target)));
        l.push(String::new());
        l.push(format!(
            "- Status: {}. Screen: {}. State: {}. Author: {}, {}.",
            rec.status.as_str(),
            esc_md(rec.screen.as_ref().map_or("-", |x| x.as_str())),
            esc_md(rec.state.as_ref().map_or("all states", |x| x.as_str())),
            esc_md(if rec.author.is_empty() {
                "-"
            } else {
                &rec.author
            }),
            esc_md(js::head16(&rec.date, 10))
        ));
        l.push(format!("- Change: {}.", esc_md(&r.change)));
        l.push(format!(
            "- Selector: `{}`.",
            esc_md(r.selector.as_deref().unwrap_or("-"))
        ));
        if let Some(e) = &r.element {
            let rect = e
                .get("rect")
                .and_then(Json::as_array)
                .map(|a| {
                    a.iter()
                        .map(|v| jsonv::js_string(Some(v)))
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default();
            let cls = jsonv::js_string(e.get("cls"));
            l.push(format!(
                "- Golden element: `{}`, classes `{}`, rect [{rect}].",
                esc_md(&jsonv::js_string(e.get("path"))),
                esc_md(if cls.is_empty() { "-" } else { &cls })
            ));
        }
        if !rec.note.is_empty() {
            l.push(format!("- Note: {}", esc_md(&rec.note)));
        }
        l.push(String::new());
        l.push("| Needle | Hits | First places |".to_owned());
        l.push("|---|---|---|".to_owned());
        for h in &r.hints {
            let places: Vec<String> = h
                .hits
                .iter()
                .take(4)
                .map(|x| format!("`{}:{}`", code(&x.file), x.line))
                .collect();
            l.push(format!(
                "| {} `{}` | {} | {} |",
                h.kind,
                esc_md(&h.value),
                h.total,
                if places.is_empty() {
                    "-".to_owned()
                } else {
                    places.join(", ")
                }
            ));
        }
        l.push(String::new());
    }
    l.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patterns_compile_and_needles() {
        let (c, a) = selector_needles(".a.b[data-x=\"y\"] .a > span[k='v']");
        assert_eq!(c, vec!["a", "b"]);
        assert_eq!(a, vec!["y", "v"]);
    }

    #[test]
    fn class_needles_match_whole_names() {
        let n = Needle {
            kind: "class",
            value: "btn".to_owned(),
        };
        assert_eq!(find_in(".btn-x{} .btn{}", &n), Some(9));
        assert_eq!(find_in("el.className = 'x btn'", &n), Some(17));
        assert_eq!(find_in("xbtn'", &n), None);
        assert_eq!(find_in("cls: 'btn x'", &n), Some(5));
        assert_eq!(find_in("", &n), None);
    }

    #[test]
    fn stage_prefix_is_removed() {
        assert_eq!(
            strip_stage("#stage > div:nth-child(1) >  span", "#stage"),
            "div:nth-child(1)>span"
        );
        assert_eq!(strip_stage("div>a", "#stage"), "div>a");
    }
}
