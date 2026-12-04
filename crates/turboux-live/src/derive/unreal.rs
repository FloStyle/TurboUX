//! Game bindings resolved against the Unreal index (`live-contract.md` 9.4): the port of
//! `resolveBindings`, `lookup` and `searchIndex` of `tux/lib/unreal.mjs`, of the `bindingsView`
//! assembly of `server/live-design.js` and of the `search` of `server/live-unreal.js`.
//!
//! The index is the file that the `unreal-index` job writes (`.turboux/unreal-index.json`); this
//! module never reads the game tree. Every input is a JSON tree of a project file: a value of a
//! wrong type is skipped or reported as a missing name, never a panic. The reference throws on
//! some of these values (an index entry with no `name`); this port skips them instead.
//!
//! Why this is not `turboux_contract::unreal::resolve_bindings` and `search_index`: the tool
//! functions take the typed `UnrealIndex` of a strict parse and a project of the tool model.
//! The service serves the index that a job wrote, from a tree cached per file stamp: a damaged
//! entry gives a missing name instead of a refused index, and a search or a bindings read never
//! parses the index again. The `bindingsView` assembly (coverage per flow screen, unassigned
//! names, summary) exists only in the service.

use std::collections::{BTreeSet, HashMap, HashSet};

use turboux_core::json::{self, js_len, js_trim, Json, ObjectMap};

/// Largest count of candidates of an ambiguous name (`list.slice(0, 10)` of the reference).
const MAX_CANDIDATES: usize = 10;
/// Largest result of the name search before the kind filter (`searchIndex(index, q, 500)`).
const MAX_SEARCH: usize = 500;
/// Largest page of a search answer.
const SEARCH_LIMIT: usize = 50;

/// One ID map in build order: its screen and the element IDs it lists.
pub struct MapIds<'a> {
    /// Screen of the map (`screen`, else the file name).
    pub screen: &'a str,
    /// Element IDs of the map, in file order.
    pub ids: Vec<&'a str>,
}

// ---------------------------------------------------------------------------------------------
// JavaScript value rules

/// JavaScript truthiness of a JSON value.
fn truthy(v: &Json) -> bool {
    match v {
        Json::Null => false,
        Json::Bool(b) => *b,
        Json::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Json::String(s) => !s.is_empty(),
        Json::Array(_) | Json::Object(_) => true,
    }
}

fn truthy_opt(v: Option<&Json>) -> bool {
    v.is_some_and(truthy)
}

fn object(entries: Vec<(&str, Json)>) -> Json {
    Json::Object(
        entries
            .into_iter()
            .map(|(k, v)| (Box::from(k), v))
            .collect(),
    )
}

/// `Object.entries(value || {})` for the shapes a project file can hold. An array gives its
/// indexes as keys, a string its characters, as JavaScript does.
fn entries_of(v: Option<&Json>) -> Vec<(String, &Json)> {
    match v {
        Some(Json::Object(m)) => m.iter().map(|(k, v)| (k.to_string(), v)).collect(),
        Some(Json::Array(a)) => a
            .iter()
            .enumerate()
            .map(|(i, v)| (i.to_string(), v))
            .collect(),
        _ => Vec::new(),
    }
}

/// `path.basename` of Node on Windows: both separators, trailing separators ignored.
fn basename(p: &str) -> &str {
    let t = p.trim_end_matches(['/', '\\']);
    t.rsplit(['/', '\\']).next().unwrap_or(t)
}

fn is_ident(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// True when `s` ends with `suffix`, ASCII case ignored.
fn ends_with_ci(s: &str, suffix: &str) -> bool {
    s.len() >= suffix.len()
        && s.get(s.len() - suffix.len()..)
            .is_some_and(|t| t.eq_ignore_ascii_case(suffix))
}

// ---------------------------------------------------------------------------------------------
// Index tables

enum Hit<'a> {
    Asset(&'a ObjectMap),
    Class(&'a ObjectMap),
    Header(&'a str),
}

impl Hit<'_> {
    fn to_json(&self) -> Json {
        let mut out: Vec<(&str, Json)> = Vec::with_capacity(6);
        match self {
            Hit::Asset(a) => {
                out.push(("kind", "asset".into()));
                for k in ["name", "path", "modified", "size"] {
                    if let Some(v) = a.get(k) {
                        out.push((k, v.clone()));
                    }
                }
            }
            Hit::Class(c) => {
                out.push(("kind", "class".into()));
                for (from, to) in [
                    ("name", "name"),
                    ("kind", "classKind"),
                    ("file", "file"),
                    ("line", "line"),
                ] {
                    if let Some(v) = c.get(from) {
                        out.push((to, v.clone()));
                    }
                }
            }
            Hit::Header(file) => {
                out.push(("kind", "header".into()));
                out.push(("file", (*file).into()));
            }
        }
        object(out)
    }

    /// `hit.name || basename(hit.file)`.
    fn match_name(&self) -> Json {
        let (name, file) = match self {
            Hit::Asset(m) | Hit::Class(m) => (
                m.get("name").and_then(Json::as_str),
                m.get("file").and_then(Json::as_str),
            ),
            Hit::Header(f) => (None, Some(*f)),
        };
        match (name.filter(|n| !n.is_empty()), file) {
            (Some(n), _) => n.into(),
            (None, Some(f)) => basename(f).into(),
            (None, None) => Json::Null,
        }
    }

    fn path_lower(&self) -> String {
        match self {
            Hit::Asset(m) => m
                .get("path")
                .and_then(Json::as_str)
                .unwrap_or("")
                .to_lowercase(),
            _ => String::new(),
        }
    }
}

/// Lookup tables of one index, built once per call so a lookup is a hash access.
struct Tables<'a> {
    names: HashMap<String, Vec<&'a ObjectMap>>,
    classes: HashMap<String, Vec<&'a ObjectMap>>,
    headers: HashMap<String, Vec<&'a str>>,
}

fn list_of<'a>(index: &'a Json, key: &str) -> &'a [Json] {
    index
        .get(key)
        .and_then(Json::as_array)
        .map_or(&[], Vec::as_slice)
}

fn named(v: &Json) -> Option<(&ObjectMap, &str)> {
    let m = v.as_object()?;
    Some((m, m.get("name")?.as_str()?))
}

impl<'a> Tables<'a> {
    fn new(index: &'a Json) -> Self {
        let mut t = Tables {
            names: HashMap::new(),
            classes: HashMap::new(),
            headers: HashMap::new(),
        };
        for (m, name) in list_of(index, "assets").iter().filter_map(named) {
            t.names.entry(name.to_lowercase()).or_default().push(m);
        }
        for (m, name) in list_of(index, "classes").iter().filter_map(named) {
            t.classes.entry(name.to_lowercase()).or_default().push(m);
            // A C++ class is named with or without its U/A/F/E/I prefix.
            let mut chars = name.chars();
            if matches!(chars.next(), Some('U' | 'A' | 'F' | 'E' | 'I'))
                && chars.next().is_some_and(|c| c.is_ascii_uppercase())
            {
                if let Some(rest) = name.get(1..) {
                    t.classes.entry(rest.to_lowercase()).or_default().push(m);
                }
            }
        }
        for h in list_of(index, "headers").iter().filter_map(Json::as_str) {
            t.headers
                .entry(basename(h).to_lowercase())
                .or_default()
                .push(h);
        }
        t
    }
}

/// `parseName`: the asset name of a raw binding text, and the lower case package path of an
/// object path (`/Game/A/WBP_X.WBP_X` gives `a/wbp_x`).
fn parse_name(raw: &str) -> (String, Option<String>) {
    let n = js_trim(raw).replace('\\', "/");
    let mut tail = None;
    if let Some(after) = n.strip_prefix('/') {
        if let Some((mount, rest)) = after.split_once('/') {
            // `.` of a JavaScript pattern stops at a line terminator.
            let clean = !rest.contains(['\n', '\r', '\u{2028}', '\u{2029}']);
            if !mount.is_empty() && mount.chars().all(is_ident) && !rest.is_empty() && clean {
                let body = match rest.rfind('.') {
                    Some(dot)
                        if dot > 0
                            && rest
                                .get(dot + 1..)
                                .is_some_and(|e| !e.is_empty() && e.chars().all(is_ident)) =>
                    {
                        rest.get(..dot).unwrap_or(rest)
                    }
                    _ => rest,
                };
                tail = Some(body.to_lowercase());
            }
        }
    }
    let mut name = n.rsplit('/').next().unwrap_or("").to_owned();
    if ends_with_ci(&name, ".uasset") {
        name.truncate(name.len() - ".uasset".len());
    }
    if !ends_with_ci(&name, ".h") {
        if let Some(dot) = name.find('.').filter(|d| *d > 0) {
            name.truncate(dot);
        }
    }
    (name, tail)
}

/// `lookup`: one name against the index (`found`, `missing`, `ambiguous`, `no-index`).
fn lookup(tables: Option<&Tables<'_>>, raw: &str) -> Json {
    let Some(t) = tables else {
        return object(vec![("name", raw.into()), ("status", "no-index".into())]);
    };
    let (name, tail) = parse_name(raw);
    let key = name.to_lowercase();
    let mut list: Vec<Hit<'_>> = if ends_with_ci(&name, ".h") {
        t.headers
            .get(&key)
            .map(|l| l.iter().map(|f| Hit::Header(f)).collect())
            .unwrap_or_default()
    } else {
        // A Blueprint class "X_C" is the asset X.
        let assets = t
            .names
            .get(&key)
            .or_else(|| key.strip_suffix("_c").and_then(|k| t.names.get(k)));
        let mut l: Vec<Hit<'_>> = assets
            .map(|l| l.iter().map(|a| Hit::Asset(a)).collect())
            .unwrap_or_default();
        if let Some(tail) = tail.as_deref() {
            if l.len() > 1 {
                let narrow: Vec<Hit<'_>> = l
                    .iter()
                    .filter(|h| {
                        let p = h.path_lower();
                        p.strip_suffix(".uasset").unwrap_or(&p).ends_with(tail)
                    })
                    .map(|h| match h {
                        Hit::Asset(a) => Hit::Asset(a),
                        Hit::Class(c) => Hit::Class(c),
                        Hit::Header(f) => Hit::Header(f),
                    })
                    .collect();
                if !narrow.is_empty() {
                    l = narrow;
                }
            }
        }
        if l.is_empty() {
            l = t
                .classes
                .get(&key)
                .map(|l| l.iter().map(|c| Hit::Class(c)).collect())
                .unwrap_or_default();
        }
        l
    };
    match list.len() {
        0 => object(vec![("name", raw.into()), ("status", "missing".into())]),
        1 => {
            let hit = list.remove(0);
            let mut out = hit.to_json();
            if let Json::Object(m) = &mut out {
                m.insert("name".into(), raw.into());
                m.insert("match".into(), hit.match_name());
                m.insert("status".into(), "found".into());
            }
            out
        }
        n => object(vec![
            ("name", raw.into()),
            ("status", "ambiguous".into()),
            ("count", (n as u64).into()),
            (
                "candidates",
                Json::Array(list.iter().take(MAX_CANDIDATES).map(Hit::to_json).collect()),
            ),
        ]),
    }
}

fn status_of(x: &Json) -> &str {
    x.get("status").and_then(Json::as_str).unwrap_or("")
}

// ---------------------------------------------------------------------------------------------
// Resolution of the bindings file

#[derive(Clone, Copy, PartialEq, Eq)]
enum Part {
    Screens,
    Elements,
    Assets,
}

impl Part {
    fn fields(self) -> &'static [&'static str] {
        match self {
            Part::Screens => &["widget", "class", "definition"],
            Part::Elements => &["class", "asset"],
            Part::Assets => &["asset"],
        }
    }
}

/// One resolved binding entry: its named fields and the worst status.
struct Entry {
    fields: Vec<(&'static str, Json)>,
    status: &'static str,
}

fn resolve_entry(t: Option<&Tables<'_>>, value: &Json, part: Part) -> Entry {
    let mut fields: Vec<(&'static str, Json)> = Vec::new();
    match value {
        Json::String(s) => fields.push(("widget", lookup(t, s))),
        Json::Object(m) => {
            for k in part.fields() {
                if let Some(s) = m.get(k).and_then(Json::as_str).filter(|s| !s.is_empty()) {
                    fields.push((k, lookup(t, s)));
                }
            }
            // A widget of an element binding is a name inside a Widget Blueprint: no file.
            if part == Part::Elements {
                if let Some(w) = m.get("widget").and_then(Json::as_str) {
                    fields.push((
                        "widget",
                        object(vec![("name", w.into()), ("status", "inner".into())]),
                    ));
                }
            }
        }
        _ => {}
    }
    let has = |s: &str| fields.iter().any(|(_, f)| status_of(f) == s);
    // Worst status first; "inner" and "no-index" fields do not make a binding missing.
    let status = if has("no-index") {
        "no-index"
    } else if has("missing") {
        "missing"
    } else if has("ambiguous") {
        "ambiguous"
    } else if has("found") {
        "found"
    } else if fields.is_empty() {
        "empty"
    } else {
        "inner"
    };
    Entry { fields, status }
}

#[derive(Default)]
struct Counts {
    found: u64,
    missing: u64,
    ambiguous: u64,
    inner: u64,
}

impl Counts {
    fn add(&mut self, status: &str) {
        match status {
            "found" => self.found += 1,
            "missing" => self.missing += 1,
            "ambiguous" => self.ambiguous += 1,
            "inner" => self.inner += 1,
            _ => {}
        }
    }
}

fn resolve_part(
    t: Option<&Tables<'_>>,
    v: Option<&Json>,
    part: Part,
    counts: &mut Counts,
) -> Vec<(String, Entry)> {
    entries_of(v)
        .into_iter()
        .map(|(k, value)| {
            let e = resolve_entry(t, value, part);
            for (_, f) in &e.fields {
                counts.add(status_of(f));
            }
            (k, e)
        })
        .collect()
}

fn len_of(v: Option<&Json>) -> Option<u64> {
    match v {
        None => Some(0),
        Some(x) if !truthy(x) => Some(0),
        Some(Json::Array(a)) => Some(a.len() as u64),
        Some(Json::String(s)) => Some(js_len(s) as u64),
        Some(_) => None,
    }
}

fn empty_bindings() -> Json {
    object(vec![
        ("format", "turboux-bindings".into()),
        ("version", 1u64.into()),
        ("adapter", "unreal".into()),
        ("screens", Json::Object(ObjectMap::new())),
        ("elements", Json::Object(ObjectMap::new())),
        ("assets", Json::Object(ObjectMap::new())),
    ])
}

fn sorted(set: Option<&BTreeSet<String>>) -> Json {
    Json::Array(
        set.map(|s| s.iter().map(|x| Json::from(x.as_str())).collect())
            .unwrap_or_default(),
    )
}

/// `GET /api/live/<id>/bindings`: the bindings file with each named game asset, class and
/// header resolved against the Unreal index, the native names of the tracker, the coverage per
/// flow screen and the missing names.
///
/// `manifest`: `project.json` (kept for the seam; the resolution reads nothing of it today).
/// `bindings`: `bindings/unreal.json`, or `None` (a falsy file counts as absent: the empty
/// document of the reference is used). `tracker`: `tracker/status.json` or `None`. `index`:
/// the parsed index or `None` (every name then has the status `no-index`). `flow_screens`: the
/// flow screen IDs in flow order. `maps`: the ID maps in build order; the last map that lists an
/// element gives its screen. The answer has the keys of the document first, then `revision`,
/// `index`, `resolved`, `entryStatus`, `resolvedSummary`, `coverage`, `unassigned`, as the
/// reference. Never fails: a value of a wrong type is skipped.
// One function in the order of `bindingsView`, so a review can compare it line by line.
#[allow(clippy::too_many_lines)]
pub fn bindings_view(
    manifest: &Json,
    bindings: Option<&Json>,
    tracker: Option<&Json>,
    index: Option<&Json>,
    flow_screens: &[&str],
    maps: &[MapIds<'_>],
) -> Json {
    let _ = manifest;
    let empty = empty_bindings();
    let doc = bindings.filter(|d| truthy(d)).unwrap_or(&empty);
    let index = index.filter(|i| truthy(i));
    let tables = index.map(Tables::new);
    let t = tables.as_ref();

    let mut summary = Counts::default();
    let screens = resolve_part(t, doc.get("screens"), Part::Screens, &mut summary);
    let elements = resolve_part(t, doc.get("elements"), Part::Elements, &mut summary);
    let assets = resolve_part(t, doc.get("assets"), Part::Assets, &mut summary);

    let mut native_summary = Counts::default();
    let tracker_screens = tracker.filter(|x| truthy(x)).and_then(|x| x.get("screens"));
    let native: Vec<(String, Vec<Json>)> = entries_of(tracker_screens.filter(|x| truthy(x)))
        .into_iter()
        .filter_map(|(screen, s)| {
            let names: Vec<&str> = s
                .get("native")
                .and_then(Json::as_array)
                .map(|l| l.iter().filter_map(Json::as_str).collect())
                .unwrap_or_default();
            if names.is_empty() {
                return None;
            }
            let list: Vec<Json> = names
                .into_iter()
                .map(|n| {
                    let r = lookup(t, n);
                    if status_of(&r) != "inner" {
                        native_summary.add(status_of(&r));
                    }
                    r
                })
                .collect();
            Some((screen, list))
        })
        .collect();

    let index_facts = index.map_or_else(
        || object(vec![("present", false.into())]),
        |i| {
            let mut out: Vec<(&str, Json)> = vec![("present", true.into())];
            if let Some(d) = i.get("date") {
                out.push(("date", d.clone()));
            }
            for k in ["assets", "classes"] {
                if let Some(n) = len_of(i.get(k)) {
                    out.push((k, n.into()));
                }
            }
            object(out)
        },
    );

    // Missing names per screen; "*" holds the names with no screen.
    let mut missing: HashMap<String, BTreeSet<String>> = HashMap::new();
    let mut miss = |screen: &str, x: &Json| {
        if status_of(x) == "missing" {
            let name = x.get("name").and_then(Json::as_str).unwrap_or("");
            missing
                .entry(screen.to_owned())
                .or_default()
                .insert(name.to_owned());
        }
    };
    let mut element_screen: HashMap<&str, &str> = HashMap::new();
    let mut ids_by_screen: HashMap<&str, HashSet<&str>> = HashMap::new();
    for m in maps {
        for id in m.ids.iter().filter(|id| !id.is_empty()) {
            element_screen.insert(id, m.screen);
            ids_by_screen.entry(m.screen).or_default().insert(id);
        }
    }
    for (s, e) in &screens {
        for (_, x) in &e.fields {
            miss(s, x);
        }
    }
    for (k, e) in &elements {
        let screen = element_screen
            .get(k.as_str())
            .copied()
            .filter(|s| !s.is_empty())
            .unwrap_or("*");
        for (_, x) in &e.fields {
            miss(screen, x);
        }
    }
    for (_, e) in &assets {
        for (_, x) in &e.fields {
            miss("*", x);
        }
    }
    for (s, list) in &native {
        for x in list {
            miss(s, x);
        }
    }

    let doc_elements = doc.get("elements").and_then(Json::as_object);
    let element_index = doc_elements.map(ObjectMap::index).unwrap_or_default();
    let doc_screens = doc.get("screens").and_then(Json::as_object);
    let coverage: ObjectMap = flow_screens
        .iter()
        .map(|s| {
            let ids = ids_by_screen.get(s);
            let bound = ids.map_or(0, |set| {
                set.iter()
                    .filter(|x| matches!(element_index.get(**x), Some(Json::Object(_))))
                    .count()
            });
            let row = object(vec![
                ("ids", (ids.map_or(0, HashSet::len) as u64).into()),
                ("bound", (bound as u64).into()),
                (
                    "screen",
                    truthy_opt(doc_screens.and_then(|m| m.get(s))).into(),
                ),
                ("missing", sorted(missing.get(*s))),
            ]);
            (Box::from(*s), row)
        })
        .collect();

    let flat = |part: &[(String, Entry)]| -> Json {
        Json::Object(
            part.iter()
                .map(|(k, e)| {
                    let fields: ObjectMap = e
                        .fields
                        .iter()
                        .filter(|(_, x)| status_of(x) != "inner")
                        .map(|(f, x)| (Box::from(*f), x.clone()))
                        .collect();
                    (Box::from(k.as_str()), Json::Object(fields))
                })
                .collect(),
        )
    };
    let statuses = |part: &[(String, Entry)]| -> Json {
        Json::Object(
            part.iter()
                .map(|(k, e)| (Box::from(k.as_str()), Json::from(e.status)))
                .collect(),
        )
    };
    let native_missing: Vec<Json> = native
        .iter()
        .flat_map(|(s, list)| {
            list.iter()
                .filter(|x| !matches!(status_of(x), "found" | "no-index"))
                .map(move |x| {
                    object(vec![
                        ("scope", "native".into()),
                        ("key", s.as_str().into()),
                        ("field", "native".into()),
                        (
                            "name",
                            x.get("name").and_then(Json::as_str).unwrap_or("").into(),
                        ),
                        ("status", status_of(x).into()),
                    ])
                })
        })
        .collect();
    let native_json = Json::Object(
        native
            .iter()
            .map(|(s, l)| (Box::from(s.as_str()), Json::Array(l.clone())))
            .collect(),
    );
    let resolved = object(vec![
        ("screens", flat(&screens)),
        ("elements", flat(&elements)),
        ("assets", flat(&assets)),
        ("native", native_json),
        ("missing", Json::Array(native_missing)),
    ]);
    let entry_status = object(vec![
        ("screens", statuses(&screens)),
        ("elements", statuses(&elements)),
        ("assets", statuses(&assets)),
    ]);
    let resolved_summary = object(vec![
        (
            "bindings",
            object(vec![
                ("found", summary.found.into()),
                ("missing", summary.missing.into()),
                ("ambiguous", summary.ambiguous.into()),
                ("inner", summary.inner.into()),
            ]),
        ),
        (
            "native",
            object(vec![
                ("found", native_summary.found.into()),
                ("missing", native_summary.missing.into()),
                ("ambiguous", native_summary.ambiguous.into()),
            ]),
        ),
    ]);

    let mut out: Vec<(Box<str>, Json)> = entries_of(Some(doc))
        .into_iter()
        .map(|(k, v)| (Box::from(k.as_str()), v.clone()))
        .collect();
    out.push(("revision".into(), json::revision_of(doc).into()));
    out.push(("index".into(), index_facts));
    out.push(("resolved".into(), resolved));
    out.push(("entryStatus".into(), entry_status));
    out.push(("resolvedSummary".into(), resolved_summary));
    out.push(("coverage".into(), Json::Object(coverage)));
    out.push((
        "unassigned".into(),
        object(vec![("missing", sorted(missing.get("*")))]),
    ));
    // A repeated key keeps its first position and its last value, as an object spread does.
    Json::Object(out.into_iter().collect())
}

/// `GET /api/live/<id>/unreal-index?query=&kind=`: the name search of the picker.
///
/// `kind` is `all`, `asset` or `class` (checked by the caller); `query` is trimmed and bounded
/// by the caller. Prefix matches come first, then substring matches; the first 500 matches are
/// filtered by kind and the answer holds 50 of them: `{ index: true, date, items, more }`. With
/// no index (or a falsy one): `{ index: false, items: [] }`. Never fails.
pub fn search(index: Option<&Json>, query: &str, kind: &str) -> Json {
    let Some(index) = index.filter(|i| truthy(i)) else {
        return object(vec![
            ("index", false.into()),
            ("items", Json::Array(Vec::new())),
        ]);
    };
    let q = query.to_lowercase();
    let mut pre: Vec<Json> = Vec::new();
    let mut sub: Vec<Json> = Vec::new();
    let mut take = |name: &str, hit: Hit<'_>| {
        // Only the first 500 matches are kept: later ones cannot reach the answer.
        if pre.len() >= MAX_SEARCH {
            return;
        }
        let l = name.to_lowercase();
        if q.is_empty() || l.starts_with(&q) {
            pre.push(hit.to_json());
        } else if sub.len() < MAX_SEARCH && l.contains(&q) {
            sub.push(hit.to_json());
        }
    };
    for (m, name) in list_of(index, "assets").iter().filter_map(named) {
        take(name, Hit::Asset(m));
    }
    for (m, name) in list_of(index, "classes").iter().filter_map(named) {
        take(name, Hit::Class(m));
    }
    let all: Vec<Json> = pre
        .into_iter()
        .chain(sub)
        .take(MAX_SEARCH)
        .filter(|x| kind == "all" || x.get("kind").and_then(Json::as_str) == Some(kind))
        .collect();
    let more = all.len() > SEARCH_LIMIT;
    let date = index
        .get("date")
        .filter(|d| truthy(d))
        .cloned()
        .unwrap_or(Json::Null);
    object(vec![
        ("index", true.into()),
        ("date", date),
        (
            "items",
            Json::Array(all.into_iter().take(SEARCH_LIMIT).collect()),
        ),
        ("more", more.into()),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(text: &str) -> Json {
        json::parse(text.as_bytes(), 1 << 26, "test").unwrap()
    }

    /// Key order free equality: Node and this port agree on the data; the order is checked on
    /// the top level separately.
    fn same(a: &Json, b: &Json) -> bool {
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

    fn text(v: &Json) -> String {
        json::to_string(v, json::JsonStyle::COMPACT)
    }

    /// The Node reference cases (`cases.json` of the port script) are not in the repository:
    /// the test runs when `TURBOUX_UNREAL_CASES` names the file.
    #[test]
    fn equals_the_node_reference_on_every_case() {
        let Ok(path) = std::env::var("TURBOUX_UNREAL_CASES") else {
            return;
        };
        let cases = parse(&std::fs::read_to_string(path).unwrap());
        let mut n = 0;
        for c in cases.as_array().unwrap() {
            let name = c.get("name").unwrap().as_str().unwrap();
            let file = |k: &str| c.get(k).and_then(Json::as_str).map(parse);
            let manifest = file("manifest").unwrap();
            let (bindings, tracker, index) = (file("bindings"), file("tracker"), file("index"));
            let screens: Vec<&str> = c
                .get("flowScreens")
                .unwrap()
                .as_array()
                .unwrap()
                .iter()
                .map(|s| s.as_str().unwrap())
                .collect();
            let maps: Vec<MapIds<'_>> = c
                .get("maps")
                .unwrap()
                .as_array()
                .unwrap()
                .iter()
                .map(|m| MapIds {
                    screen: m.get("screen").unwrap().as_str().unwrap(),
                    ids: m
                        .get("ids")
                        .unwrap()
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|s| s.as_str().unwrap())
                        .collect(),
                })
                .collect();
            let got = bindings_view(
                &manifest,
                bindings.as_ref(),
                tracker.as_ref(),
                index.as_ref(),
                &screens,
                &maps,
            );
            let want = c.get("expected").unwrap();
            assert!(
                same(&got, want),
                "{name}\n got {}\nwant {}",
                text(&got),
                text(want)
            );
            let keys = |v: &Json| -> Vec<String> {
                v.as_object()
                    .unwrap()
                    .keys()
                    .map(ToString::to_string)
                    .collect()
            };
            assert_eq!(keys(&got), keys(want), "{name}: top level key order");
            for s in c.get("searches").unwrap().as_array().unwrap() {
                let q = s.get("query").unwrap().as_str().unwrap();
                let k = s.get("kind").unwrap().as_str().unwrap();
                let got = search(index.as_ref(), q, k);
                let want = s.get("expected").unwrap();
                assert!(
                    same(&got, want),
                    "{name} search {q} {k}\n got {}\nwant {}",
                    text(&got),
                    text(want)
                );
            }
            n += 1;
        }
        assert_eq!(n, 5);
    }

    /// The assertions of `tests/live-service-wave.test.js` on the bindings of the wave fixture.
    #[test]
    #[allow(clippy::too_many_lines)]
    fn wave_fixture_resolves_as_the_reference_test_expects() {
        let bindings = parse(
            r#"{"format":"turboux-bindings","version":1,"adapter":"unreal",
            "screens":{"shop":{"widget":"WBP_Shop","class":"UShopWidget","note":"store screen"},"home":"WBP_Gone"},
            "elements":{"shop.buy":{"widget":"BuyButton","class":"UShopWidget","asset":"WBP_Dup","verdict":"REUSE","note":""}},
            "assets":{}}"#,
        );
        let tracker = parse(
            r#"{"version":1,"screens":{"home":{"evidence":"E1","native":["WBP_Home"]},"shop":{"evidence":"E0"}}}"#,
        );
        let index = parse(
            r#"{"date":"2026-12-04T00:00:00.000Z","assets":[
            {"name":"WBP_Dup","path":"Content/A/WBP_Dup.uasset","modified":"m","size":16},
            {"name":"WBP_Dup","path":"Content/B/WBP_Dup.uasset","modified":"m","size":16},
            {"name":"WBP_Shop","path":"Content/UI/Shop/WBP_Shop.uasset","modified":"m","size":16},
            {"name":"WBP_Home","path":"Content/UI/WBP_Home.uasset","modified":"m","size":16}],
            "classes":[{"name":"UShopWidget","kind":"UCLASS","file":"Source/Mini/Public/ShopWidget.h","line":2}],
            "headers":["Source/Mini/Public/ShopWidget.h"]}"#,
        );
        let maps = [MapIds {
            screen: "shop",
            ids: vec!["shop.tabs", "shop.buy"],
        }];
        let screens = ["home", "shop", "pop"];
        let none = bindings_view(
            &Json::Null,
            Some(&bindings),
            Some(&tracker),
            None,
            &screens,
            &maps,
        );
        let at = |v: &Json, path: &str| -> Json {
            path.split('.')
                .fold(v.clone(), |x, k| x.get(k).cloned().unwrap_or(Json::Null))
        };
        assert_eq!(at(&none, "index.present"), Json::Bool(false));
        let r = none.get("resolved").unwrap().get("screens").unwrap();
        assert_eq!(at(r, "shop.widget.status"), Json::from("no-index"));

        let v = bindings_view(
            &Json::Null,
            Some(&bindings),
            Some(&tracker),
            Some(&index),
            &screens,
            &maps,
        );
        assert_eq!(at(&v, "index.present"), Json::Bool(true));
        let r = v.get("resolved").unwrap();
        let s = r.get("screens").unwrap();
        assert_eq!(at(s, "shop.widget.status"), Json::from("found"));
        assert_eq!(
            at(s, "shop.widget.path"),
            Json::from("Content/UI/Shop/WBP_Shop.uasset")
        );
        assert_eq!(at(s, "shop.class.status"), Json::from("found"));
        assert_eq!(at(s, "home.widget.status"), Json::from("missing"));
        assert_eq!(at(&v, "entryStatus.screens.home"), Json::from("missing"));
        let buy = r.get("elements").unwrap().get("shop.buy").unwrap();
        assert_eq!(at(buy, "asset.status"), Json::from("ambiguous"));
        assert_eq!(
            at(buy, "asset.candidates").as_array().map(Vec::len),
            Some(2)
        );
        assert!(
            buy.get("widget").is_none(),
            "a widget inside a blueprint is not a file"
        );
        assert_eq!(
            v.get("entryStatus")
                .unwrap()
                .get("elements")
                .unwrap()
                .get("shop.buy"),
            Some(&Json::from("ambiguous"))
        );
        let native = r
            .get("native")
            .unwrap()
            .get("home")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(at(&native[0], "status"), Json::from("found"));
        let cov = v.get("coverage").unwrap();
        assert_eq!(
            text(cov.get("shop").unwrap()),
            r#"{"ids":2,"bound":1,"screen":true,"missing":[]}"#
        );
        assert_eq!(text(&at(cov, "home.missing")), r#"["WBP_Gone"]"#);

        let names = |q: &str, k: &str| -> Vec<String> {
            let r = search(Some(&index), q, k);
            r.get("items")
                .unwrap()
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.get("name").unwrap().as_str().unwrap().to_owned())
                .collect()
        };
        let mut all = names("wbp", "all");
        all.sort();
        assert_eq!(all, ["WBP_Dup", "WBP_Dup", "WBP_Home", "WBP_Shop"]);
        assert_eq!(names("shop", "class"), ["UShopWidget"]);
        assert_eq!(
            text(&search(None, "x", "all")),
            r#"{"index":false,"items":[]}"#
        );
    }

    #[test]
    fn names_parse_as_the_reference() {
        assert_eq!(
            parse_name(" /Game/A/WBP_X.WBP_X "),
            ("WBP_X".to_owned(), Some("a/wbp_x".to_owned()))
        );
        assert_eq!(
            parse_name("Content\\B\\T_I.uasset"),
            ("T_I".to_owned(), None)
        );
        assert_eq!(parse_name("Shop.H"), ("Shop.H".to_owned(), None));
        assert_eq!(
            parse_name("/Game/.x"),
            (".x".to_owned(), Some(".x".to_owned()))
        );
        assert_eq!(
            parse_name("/Game/a.b.c"),
            ("a".to_owned(), Some("a.b".to_owned()))
        );
        assert_eq!(parse_name("/Ga-me/a"), ("a".to_owned(), None));
        assert_eq!(parse_name(""), (String::new(), None));
    }

    #[test]
    fn hostile_trees_never_panic() {
        let weird = [
            "null",
            "true",
            "0",
            "\"x\"",
            "[1,2]",
            "{}",
            r#"{"assets":"abc","classes":{"a":1},"headers":[1,null]}"#,
            r#"{"assets":[null,{"name":3},{"name":"WBP_A","path":7}],"classes":[{"name":"U"},{"name":"UA"}],"date":5}"#,
            r#"{"screens":{"a":{"widget":["x"]}},"elements":"zz","assets":[{"asset":"WBP_A"}]}"#,
            r#"{"screens":{"a":{"native":["", "/", "//", "/a/", "2028"]}}}"#,
        ];
        let docs: Vec<Json> = weird.iter().map(|t| parse(t)).collect();
        let manifest = Json::Null;
        let maps = [MapIds {
            screen: "",
            ids: vec!["", "a"],
        }];
        for a in &docs {
            for b in &docs {
                for c in &docs {
                    let v =
                        bindings_view(&manifest, Some(a), Some(b), Some(c), &["a", "a", ""], &maps);
                    assert!(v.get("coverage").is_some());
                    let _ = search(Some(c), "", "all");
                    let _ = search(Some(a), "a", "class");
                }
            }
        }
    }

    #[test]
    fn search_bounds_the_answer() {
        let assets: Vec<String> = (0..700)
            .map(|i| format!(r#"{{"name":"WBP_{i}","path":"Content/WBP_{i}.uasset"}}"#))
            .collect();
        let index = parse(&format!(
            r#"{{"assets":[{}],"classes":[{{"name":"UWBP"}}]}}"#,
            assets.join(",")
        ));
        let r = search(Some(&index), "wbp", "all");
        assert_eq!(r.get("items").unwrap().as_array().unwrap().len(), 50);
        assert_eq!(r.get("more"), Some(&Json::Bool(true)));
        assert_eq!(r.get("date"), Some(&Json::Null));
        // The class is the 701st match: the 500 cut of the reference drops it before the filter.
        let r = search(Some(&index), "wbp", "class");
        assert_eq!(r.get("items").unwrap().as_array().unwrap().len(), 0);
    }
}
