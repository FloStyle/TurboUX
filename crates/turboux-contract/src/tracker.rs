//! Integration tracker (`tracker-data.mjs`, `tracker-page.mjs` and `commands/tracker.mjs` of the
//! reference): the authored status of each screen merged with what the tools measure (golden
//! geometry, ID maps, provenance, contracts, lint, feedback), and its self-contained page.

use std::collections::{HashMap, HashSet};

use turboux_core::json::{Json, ObjectMap};
use turboux_core::model::capture::GeomElement;
use turboux_core::validate::project::FlowCheck;

use crate::flow::{json_for_script, LoadedFlow};
use crate::js::{self, esc_page, try_re};
use crate::jsonv::{self, get_list, int, s, truthy, Obj};
use crate::project::glob_to_regex;

/// CSS of the tracker page.
pub const TRACKER_CSS: &str = include_str!("assets/tracker.css");
/// Script of the tracker page.
pub const TRACKER_SCRIPT: &str = include_str!("assets/tracker.js");
/// Evidence levels.
pub const EVIDENCE: [&str; 6] = ["E0", "E1", "E2", "E3", "E4", "E5"];
/// Provenance values.
pub const PROVENANCE: [&str; 5] = [
    "game",
    "authored",
    "ai-placeholder",
    "ai-accepted",
    "unknown",
];
/// Provenance values that ask for a review.
pub const REVIEW: [&str; 2] = ["ai-placeholder", "unknown"];
/// Compound parts of a selector that the offline matcher accepts.
pub const MAX_SELECTOR_PARTS: usize = 32;

// ---------------------------------------------------------------------------------------------
// CSS selectors on golden geometry

fn split_top(s: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut cur = String::new();
    let mut q: Option<char> = None;
    for c in s.chars() {
        if let Some(qc) = q {
            cur.push(c);
            if c == qc {
                q = None;
            }
            continue;
        }
        if c == '"' || c == '\'' {
            q = Some(c);
            cur.push(c);
            continue;
        }
        if c == '(' || c == '[' {
            depth += 1;
        }
        if c == ')' || c == ']' {
            depth -= 1;
        }
        if c == sep && depth == 0 {
            out.push(std::mem::take(&mut cur));
            continue;
        }
        cur.push(c);
    }
    out.push(cur);
    out.into_iter()
        .map(|x| js::js_trim(&x).to_owned())
        .filter(|x| !x.is_empty())
        .collect()
}

/// One part of a parsed selector.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Part {
    /// The stage.
    Root,
    /// Tag (none: any) and classes.
    Compound(Option<String>, Vec<String>),
    /// `>` or descendant (` `).
    Comb(bool),
}

js::static_re!(
    compound_re,
    r"^([a-zA-Z][a-zA-Z0-9-]*|\*)?((?:\.[A-Za-z_][A-Za-z0-9_-]*)*)$"
);

/// The alternatives of a selector; `None` for an alternative that the geometry cannot check
/// (attributes, pseudo-classes, ...) (`parseSelector`).
pub fn parse_selector(sel: &str, stage: Option<&str>) -> Vec<Option<Vec<Part>>> {
    split_top(sel, ',')
        .into_iter()
        .map(|alt| {
            let spaced = {
                let mut o = String::with_capacity(alt.len() + 4);
                for (i, part) in alt.split('>').enumerate() {
                    if i > 0 {
                        while o.ends_with(char::is_whitespace) {
                            o.pop();
                        }
                        o.push_str(" > ");
                        o.push_str(part.trim_start());
                    } else {
                        o.push_str(part);
                    }
                }
                o
            };
            let mut out: Vec<Part> = Vec::new();
            for t in spaced.split_whitespace() {
                if t == ">" {
                    if out.is_empty() || matches!(out.last(), Some(Part::Comb(_))) {
                        return None;
                    }
                    out.push(Part::Comb(true));
                    continue;
                }
                if !out.is_empty() && !matches!(out.last(), Some(Part::Comb(_))) {
                    out.push(Part::Comb(false));
                }
                if stage.is_some_and(|st| !st.is_empty() && t == st) {
                    out.push(Part::Root);
                    continue;
                }
                let m = compound_re().captures(t)?;
                let tag = m.get(1).map(|g| g.as_str());
                let cls = m.get(2).map_or("", |g| g.as_str());
                if tag.is_none() && cls.is_empty() {
                    return None;
                }
                out.push(Part::Compound(
                    tag.filter(|t| *t != "*").map(str::to_lowercase),
                    if cls.is_empty() {
                        Vec::new()
                    } else {
                        cls.get(1..)
                            .unwrap_or("")
                            .split('.')
                            .map(str::to_owned)
                            .collect()
                    },
                ));
                if out.len() > MAX_SELECTOR_PARTS * 2 {
                    return None;
                }
            }
            (!out.is_empty() && !matches!(out.last(), Some(Part::Comb(_)))).then_some(out)
        })
        .collect()
}

fn parent_path(p: &str) -> &str {
    crate::project::parent_path(p)
}

fn compound_ok(c: &Part, el: Option<&GeomElement>) -> bool {
    match (c, el) {
        (Part::Root, None) => true,
        (_, None) | (Part::Root, Some(_)) | (Part::Comb(_), _) => false,
        (Part::Compound(tag, cls), Some(el)) => {
            if tag.as_ref().is_some_and(|t| *t != el.tag) {
                return false;
            }
            if !cls.is_empty() {
                let have: HashSet<&str> = el.cls.split(char::is_whitespace).collect();
                if !cls.iter().all(|x| have.contains(x.as_str())) {
                    return false;
                }
            }
            true
        }
    }
}

fn match_at(parts: &[Part], k: usize, path: &str, by_path: &HashMap<&str, &GeomElement>) -> bool {
    let Some(part) = parts.get(k) else {
        return false;
    };
    let el = if path.is_empty() {
        None
    } else {
        by_path.get(path).copied()
    };
    if !compound_ok(part, el) {
        return false;
    }
    if k == 0 {
        return true;
    }
    if path.is_empty() || k < 2 {
        return false;
    }
    match parts.get(k - 1) {
        Some(Part::Comb(true)) => match_at(parts, k - 2, parent_path(path), by_path),
        _ => {
            let mut p = parent_path(path);
            loop {
                if match_at(parts, k - 2, p, by_path) {
                    return true;
                }
                if p.is_empty() {
                    return false;
                }
                p = parent_path(p);
            }
        }
    }
}

/// The elements that a selector selects (`selectAll`); `None` when it cannot be checked.
pub fn select_all<'a>(
    sel: &str,
    elements: &'a [GeomElement],
    stage: Option<&str>,
    by_path: &HashMap<&str, &'a GeomElement>,
) -> Option<Vec<&'a GeomElement>> {
    let alts = parse_selector(sel, stage);
    let alts: Vec<Vec<Part>> = alts.into_iter().collect::<Option<Vec<_>>>()?;
    Some(
        elements
            .iter()
            .filter(|e| {
                alts.iter()
                    .any(|parts| match_at(parts, parts.len().saturating_sub(1), &e.path, by_path))
            })
            .collect(),
    )
}

// ---------------------------------------------------------------------------------------------
// Assets and rules

js::static_re!(url_re, r#"url\(\s*["']?([^"')]+)["']?\s*\)"#);

/// Asset paths and inline values of one element (`elementAssets`).
pub fn element_assets(el: &GeomElement) -> (Vec<String>, usize) {
    let mut paths = Vec::new();
    let mut inline = 0;
    let mut add = |v: &str| {
        if v.is_empty() || v == "none" {
            return;
        }
        if v.starts_with("hash:") || v.starts_with("data:") {
            inline += 1;
        } else {
            let p = v.strip_prefix("./").unwrap_or(v);
            let p = p.find(['?', '#']).map_or(p, |i| p.get(..i).unwrap_or(""));
            paths.push(p.to_owned());
        }
    };
    if let Some(src) = &el.src {
        add(src);
    }
    if let Some(bg) = el.style.background_image.as_deref() {
        if !bg.is_empty() && bg != "none" && !bg.starts_with("hash:") {
            for c in url_re().captures_iter(bg) {
                if let Some(g) = c.get(1) {
                    add(g.as_str());
                }
            }
        }
    }
    (paths, inline)
}

/// One provenance rule (`compileProvenance`).
#[derive(Debug, Clone)]
pub struct Rule {
    /// `asset` or `element`.
    pub kind: &'static str,
    /// `asset:<glob>` or `element:<selector>`.
    pub key: String,
    /// Glob or selector.
    pub matcher: String,
    /// The record as written.
    pub raw: Json,
    /// Provenance value.
    pub provenance: String,
    re: Option<regex::Regex>,
}

/// The rules of `provenance.json`: element rules and asset rules.
pub fn compile_provenance(prov: Option<&Json>) -> (Vec<Rule>, Vec<Rule>) {
    let mut assets = Vec::new();
    let mut elements = Vec::new();
    if let Some(p) = prov {
        for a in get_list(p, "assets") {
            let m = jsonv::js_string(a.get("match"));
            assets.push(Rule {
                kind: "asset",
                key: format!("asset:{m}"),
                re: glob_to_regex(&m),
                matcher: m,
                raw: a.clone(),
                provenance: jsonv::js_string(a.get("provenance")),
            });
        }
        for e in get_list(p, "elements") {
            let sel = jsonv::js_string(e.get("selector"));
            elements.push(Rule {
                kind: "element",
                key: format!("element:{sel}"),
                re: None,
                matcher: sel,
                raw: e.clone(),
                provenance: jsonv::js_string(e.get("provenance")),
            });
        }
    }
    (elements, assets)
}

fn asset_rule<'a>(rules: &'a [Rule], path: &str) -> Option<&'a Rule> {
    rules
        .iter()
        .find(|r| r.re.as_ref().is_some_and(|re| re.is_match(path)))
}

/// What one screen uses of one rule.
#[derive(Debug, Clone, Default)]
pub struct ProvUse {
    /// Elements that use it.
    pub elements: usize,
    /// Asset files.
    pub files: Vec<String>,
    /// The selector cannot be checked offline.
    pub unresolved: bool,
}

/// Measures of one screen (`measureScreens`).
#[derive(Debug, Clone, Default)]
pub struct Measures {
    /// Rule key -> use, in first-seen order.
    pub prov: Vec<(String, ProvUse)>,
    /// Asset paths with no rule.
    pub unclassified: Vec<String>,
    /// Inline pictures.
    pub inline: usize,
    /// Element ID -> found (`None`: cannot be checked).
    pub id_hits: Vec<(String, Option<bool>)>,
    /// States measured.
    pub measured: usize,
}

impl Measures {
    fn prov_mut(&mut self, key: &str) -> &mut ProvUse {
        let at = match self.prov.iter().position(|x| x.0 == key) {
            Some(i) => i,
            None => {
                self.prov.push((key.to_owned(), ProvUse::default()));
                self.prov.len() - 1
            }
        };
        &mut self.prov[at].1
    }
}

/// The ID maps of the tracker: every map of every file, as written (`screen` field only).
pub struct TrackerMap {
    /// The `screen` field.
    pub screen: Option<String>,
    /// Element IDs and selectors.
    pub elements: Vec<(String, String)>,
}

/// Per screen measures from the golden geometry.
#[allow(clippy::indexing_slicing)]
pub fn measure_screens(
    screen_states: &[(String, Vec<String>)],
    geoms: &HashMap<String, Vec<GeomElement>>,
    rules: &(Vec<Rule>, Vec<Rule>),
    maps: &[TrackerMap],
    stage: Option<&str>,
) -> Vec<(String, Measures)> {
    let (el_rules, asset_rules) = rules;
    let mut out = Vec::new();
    for (screen, list) in screen_states {
        let mut m = Measures::default();
        let ids: Vec<&(String, String)> = maps
            .iter()
            .filter(|x| x.screen.as_deref() == Some(screen.as_str()))
            .flat_map(|x| x.elements.iter())
            .collect();
        for st in list {
            let Some(els) = geoms.get(st) else { continue };
            m.measured += 1;
            let by_path: HashMap<&str, &GeomElement> =
                els.iter().map(|e| (e.path.as_str(), e)).collect();
            let mut claimed: HashSet<&str> = HashSet::new();
            for rule in el_rules {
                match select_all(&rule.matcher, els, stage, &by_path) {
                    None => {
                        if !m.prov.iter().any(|x| x.0 == rule.key) {
                            m.prov.push((
                                rule.key.clone(),
                                ProvUse {
                                    unresolved: true,
                                    ..ProvUse::default()
                                },
                            ));
                        }
                    }
                    Some(hits) => {
                        for el in hits {
                            if claimed.insert(el.path.as_str()) {
                                m.prov_mut(&rule.key).elements += 1;
                            }
                        }
                    }
                }
            }
            for el in els {
                if claimed.contains(el.path.as_str()) {
                    continue;
                }
                let (paths, inline) = element_assets(el);
                m.inline += inline;
                for p in paths {
                    match asset_rule(asset_rules, &p) {
                        Some(r) => {
                            let u = m.prov_mut(&r.key);
                            u.elements += 1;
                            if !u.files.contains(&p) {
                                u.files.push(p);
                            }
                        }
                        None => {
                            if !m.unclassified.contains(&p) {
                                m.unclassified.push(p);
                            }
                        }
                    }
                }
            }
            for (id, sel) in &ids {
                let r = select_all(sel, els, stage, &by_path);
                let at = m.id_hits.iter().position(|x| x.0 == *id);
                match (r, at) {
                    (None, None) => m.id_hits.push((id.clone(), None)),
                    (None, Some(_)) => {}
                    (Some(hits), at) => {
                        let prev = at.and_then(|i| m.id_hits[i].1).unwrap_or(false);
                        let v = Some(prev || !hits.is_empty());
                        match at {
                            Some(i) => m.id_hits[i].1 = v,
                            None => m.id_hits.push((id.clone(), v)),
                        }
                    }
                }
            }
        }
        for (id, _) in &ids {
            if !m.id_hits.iter().any(|x| x.0 == *id) {
                m.id_hits.push((id.clone(), None));
            }
        }
        out.push((screen.clone(), m));
    }
    out
}

/// Asset paths named in the project sources (`sourceAssetRefs`): path -> files.
pub fn source_asset_refs(
    texts: &[(String, String)],
    dirs: &[String],
) -> Vec<(String, Vec<String>)> {
    let alt: Vec<String> = dirs.iter().map(|d| regex::escape(d)).collect();
    let Some(re) = try_re(&format!(
        r"(?:{})/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+",
        alt.join("|")
    )) else {
        return Vec::new();
    };
    let mut refs: Vec<(String, Vec<String>)> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for (file, text) in texts {
        for m in re.find_iter(text) {
            let p = m.as_str().to_owned();
            let i = *at.entry(p.clone()).or_insert_with(|| {
                refs.push((p, Vec::new()));
                refs.len() - 1
            });
            if let Some(r) = refs.get_mut(i) {
                if !r.1.contains(file) {
                    r.1.push(file.clone());
                }
            }
        }
    }
    refs
}

/// `latestRevision` of a `latest.json` value.
pub fn latest_revision(v: Option<&Json>) -> Option<f64> {
    match v? {
        Json::Null => None,
        Json::Number(n) => n.as_f64(),
        Json::String(t) => {
            let d: String = t
                .chars()
                .skip_while(|c| !c.is_ascii_digit())
                .take_while(char::is_ascii_digit)
                .collect();
            if d.is_empty() {
                None
            } else {
                d.parse().ok()
            }
        }
        Json::Object(_) => ["revision", "rev", "latest"]
            .iter()
            .find_map(|k| {
                v?.get(k)
                    .filter(|x| !x.is_null())
                    .map(|x| latest_revision(Some(x)))
            })
            .flatten(),
        _ => None,
    }
}

fn norm_id(id: &str) -> String {
    let mut out = String::with_capacity(id.len());
    let mut rest = id;
    while let Some(i) = rest.find('[') {
        out.push_str(rest.get(..i).unwrap_or(""));
        let tail = rest.get(i + 1..).unwrap_or("");
        let digits = tail.bytes().take_while(u8::is_ascii_digit).count();
        if digits > 0 && tail.as_bytes().get(digits) == Some(&b']') {
            out.push_str("[*]");
            rest = tail.get(digits + 1..).unwrap_or("");
        } else {
            out.push('[');
            rest = tail;
        }
    }
    out.push_str(rest);
    out
}

/// Inputs of [`build_tracker`].
pub struct TrackerInput<'a> {
    /// `{ id, title }` of the project.
    pub project: Json,
    /// The flow and its states.
    pub flow: &'a LoadedFlow,
    /// The flow check.
    pub check: &'a FlowCheck,
    /// `tracker/status.json`.
    pub status: Option<&'a Json>,
    /// ID maps.
    pub maps: &'a [TrackerMap],
    /// Rules of `provenance.json`.
    pub rules: &'a (Vec<Rule>, Vec<Rule>),
    /// Measures per screen.
    pub measures: &'a [(String, Measures)],
    /// Contracts per screen: `{ revision, date, elements, states }`.
    pub contracts: &'a [(String, Json)],
    /// Lint document.
    pub lint: Option<&'a Json>,
    /// Merged feedback comments.
    pub comments: &'a [Json],
    /// Golden index.
    pub golden_index: Option<&'a Json>,
    /// Asset paths named in the sources.
    pub source_refs: &'a [(String, Vec<String>)],
    /// State -> state key.
    pub state_keys: &'a [(String, String)],
}

fn opt_key(o: &mut Obj, k: &str, v: Option<&Json>) {
    if let Some(v) = v {
        o.put(k, v.clone());
    }
}

fn or_value(v: Option<&Json>, d: Json) -> Json {
    match v {
        Some(x) if truthy(Some(x)) => x.clone(),
        _ => d,
    }
}

/// Merges the authored status with the measures (`buildTracker`).
#[allow(clippy::too_many_lines)]
pub fn build_tracker(i: &TrackerInput<'_>) -> Json {
    let flow = &i.flow.doc.value;
    let flow_ids: HashSet<&str> = flow.screens.iter().map(|x| x.id.as_str()).collect();
    let empty = Json::Object(ObjectMap::new());
    let status_screens = i
        .status
        .and_then(|s| s.get("screens"))
        .filter(|v| truthy(Some(v)))
        .unwrap_or(&empty);
    let mut warnings: Vec<String> = Vec::new();
    if let Some(m) = status_screens.as_object() {
        for k in m.keys() {
            if !flow_ids.contains(k.as_ref()) {
                warnings.push(format!("status.json: screen \"{k}\" is not in flow.json"));
            }
        }
    }
    for (id, _) in i.contracts {
        if !flow_ids.contains(id.as_str()) {
            warnings.push(format!(
                "contract for screen \"{id}\", which is not in flow.json"
            ));
        }
    }
    let screen_states: Vec<(String, Vec<String>)> = flow
        .screens
        .iter()
        .map(|x| {
            (
                x.id.to_string(),
                crate::flow::screen_states(i.check, x.id.as_str()).to_vec(),
            )
        })
        .collect();
    let mut state_screen: HashMap<&str, &str> = HashMap::new();
    for (sc, list) in &screen_states {
        for st in list {
            state_screen.insert(st, sc);
        }
    }
    let golden_status: HashMap<String, &Json> = i
        .golden_index
        .map(|g| get_list(g, "states"))
        .unwrap_or(&[])
        .iter()
        .map(|s| (jsonv::js_string(s.get("id")), s))
        .collect();

    // Lint per screen.
    let findings: Option<Vec<Json>> = i.lint.filter(|l| truthy(Some(l))).map(|l| match l {
        Json::Array(a) => a.clone(),
        other => other
            .get("findings")
            .and_then(Json::as_array)
            .cloned()
            .unwrap_or_default(),
    });
    #[derive(Default, Clone)]
    struct Bucket {
        error: usize,
        warning: usize,
        info: usize,
        fresh: usize,
        rules: Vec<(String, usize)>,
    }
    let mut lint_by: HashMap<String, Bucket> = HashMap::new();
    let mut lint_project = Bucket::default();
    let has_screen = |x: &str| screen_states.iter().any(|s| s.0 == x);
    for f in findings.as_deref().unwrap_or(&[]) {
        let fs = f
            .get("screen")
            .filter(|v| truthy(Some(v)))
            .map(|v| jsonv::js_string(Some(v)));
        let sc = fs.filter(|x| has_screen(x)).or_else(|| {
            f.get("state")
                .filter(|v| truthy(Some(v)))
                .and_then(|v| state_screen.get(jsonv::js_string(Some(v)).as_str()))
                .map(|x| (*x).to_owned())
        });
        let status = jsonv::get_str(f, "status");
        let sev = if status == Some("exception") {
            "info"
        } else {
            match jsonv::get_str(f, "severity") {
                Some(x @ ("error" | "warning" | "info")) => x,
                _ => "info",
            }
        };
        let fresh = status != Some("accepted") && status != Some("exception");
        let rule = jsonv::js_string(f.get("rule"));
        let b = match &sc {
            Some(sc) => lint_by.entry(sc.clone()).or_default(),
            None => &mut lint_project,
        };
        match sev {
            "error" => b.error += 1,
            "warning" => b.warning += 1,
            _ => b.info += 1,
        }
        if fresh {
            b.fresh += 1;
        }
        if sc.is_some() {
            match b.rules.iter_mut().find(|x| x.0 == rule) {
                Some(x) => x.1 += 1,
                None => b.rules.push((rule, 1)),
            }
        }
    }
    let bucket_json = |b: &Bucket, rules: bool| {
        let mut o = Obj::new()
            .set("error", int(b.error))
            .set("warning", int(b.warning))
            .set("info", int(b.info))
            .set("fresh", int(b.fresh));
        if rules {
            o.put(
                "rules",
                Json::Object(
                    b.rules
                        .iter()
                        .map(|(k, n)| (k.as_str().into(), int(*n)))
                        .collect(),
                ),
            );
        }
        o.build()
    };

    // Comments per screen.
    let mut id_screen: HashMap<String, String> = HashMap::new();
    for m in i.maps {
        if let Some(sc) = m
            .screen
            .as_deref()
            .filter(|x| !x.is_empty() && *x != "_shared")
        {
            for (id, _) in &m.elements {
                id_screen.insert(norm_id(id), sc.to_owned());
            }
        }
    }
    let mut key_screens: HashMap<&str, Vec<&str>> = HashMap::new();
    for (st, key) in i.state_keys {
        let Some(sc) = state_screen.get(st.as_str()) else {
            continue;
        };
        let e = key_screens.entry(key.as_str()).or_default();
        if !e.contains(sc) {
            e.push(sc);
        }
    }
    let comment_list: Vec<(Json, Option<String>)> = i
        .comments
        .iter()
        .map(|c| {
            let by_id = id_screen
                .get(&norm_id(&match c.get("elementId") {
                    Some(v) if truthy(Some(v)) => jsonv::js_string(Some(v)),
                    _ => String::new(),
                }))
                .cloned();
            let sc = by_id.or_else(|| {
                let k = jsonv::js_string(c.get("stateKey"));
                key_screens
                    .get(k.as_str())
                    .filter(|l| l.len() == 1)
                    .and_then(|l| l.first())
                    .map(|x| (*x).to_owned())
            });
            (c.clone(), sc)
        })
        .collect();

    let measures: HashMap<&str, &Measures> =
        i.measures.iter().map(|(k, m)| (k.as_str(), m)).collect();
    let default_m = Measures::default();
    let all_rules: Vec<&Rule> = i.rules.0.iter().chain(i.rules.1.iter()).collect();
    let mut screens: Vec<Json> = Vec::new();
    let mut summary: Vec<(
        String,
        String,
        Option<String>,
        usize,
        usize,
        bool,
        bool,
        Option<String>,
    )> = Vec::new();
    let flow_screens = get_list(&i.flow.doc.source, "screens");
    for (idx, sc) in flow.screens.iter().enumerate() {
        let raw = flow_screens.get(idx).unwrap_or(&empty);
        let id = sc.id.to_string();
        let st = status_screens
            .get(&id)
            .filter(|v| truthy(Some(v)))
            .unwrap_or(&empty);
        let list = crate::flow::screen_states(i.check, &id);
        let m = measures.get(id.as_str()).copied().unwrap_or(&default_m);
        let mut prov = Obj::new();
        for p in PROVENANCE {
            prov.put(p, int(0));
        }
        for (key, u) in &m.prov {
            if u.unresolved || u.elements == 0 {
                continue;
            }
            let Some(rule) = all_rules.iter().find(|r| r.key == *key) else {
                continue;
            };
            let n = prov
                .0
                .get(&rule.provenance)
                .and_then(Json::as_f64)
                .unwrap_or(0.0);
            prov.put(&rule.provenance, jsonv::num(n + 1.0));
        }
        let hits: Vec<Option<bool>> = m.id_hits.iter().map(|x| x.1).collect();
        let contract = i.contracts.iter().find(|x| x.0 == id).map(|x| x.1.clone());
        let errors: usize = list
            .iter()
            .map(|st| {
                golden_status
                    .get(st)
                    .map_or(0, |g| get_list(g, "errors").len())
            })
            .sum();
        let failed = list
            .iter()
            .filter(|st| {
                golden_status
                    .get(*st)
                    .is_some_and(|g| jsonv::get_str(g, "status") != Some("ok"))
            })
            .count();
        let cm: Vec<&(Json, Option<String>)> = comment_list
            .iter()
            .filter(|c| c.1.as_deref() == Some(id.as_str()))
            .collect();
        let default_state = sc
            .default
            .as_ref()
            .map(|d| d.to_string())
            .filter(|d| list.contains(d))
            .or_else(|| list.first().cloned());
        let evidence = jsonv::get_str(st, "evidence").filter(|e| EVIDENCE.contains(e));
        let pattern = match raw.get("pattern") {
            Some(Json::Array(a)) => Json::Array(a.clone()),
            v => Json::Array(vec![or_value(v, s("unknown"))]),
        };
        let issues: Vec<Json> = get_list(st, "issues")
            .iter()
            .map(|x| {
                let mut o = Obj::new();
                opt_key(&mut o, "id", x.get("id"));
                opt_key(&mut o, "text", x.get("text"));
                o.put("state", or_value(x.get("state"), s("open")));
                o.put("source", or_value(x.get("source"), Json::Null));
                o.put("class", or_value(x.get("class"), Json::Null));
                o.build()
            })
            .collect();
        let open_issues = issues
            .iter()
            .filter(|x| !matches!(jsonv::get_str(x, "state"), Some("fixed" | "closed")))
            .count();
        let mut unclassified = m.unclassified.clone();
        unclassified.sort_by(|a, b| js::cmp16(a, b));
        let review: Vec<Json> = m
            .prov
            .iter()
            .filter(|(key, u)| {
                u.elements > 0
                    && all_rules
                        .iter()
                        .find(|r| r.key == *key)
                        .is_some_and(|r| REVIEW.contains(&r.provenance.as_str()))
            })
            .map(|(k, _)| s(k))
            .collect();
        let game = or_value(st.get("game"), Json::Null);
        summary.push((
            id.clone(),
            sc.title
                .clone()
                .filter(|t| !t.is_empty())
                .unwrap_or_else(|| id.clone()),
            evidence.map(str::to_owned),
            list.len(),
            open_issues,
            hits.iter().any(|_| true),
            contract.is_some(),
            game.as_str().map(str::to_owned),
        ));
        let mut o = Obj::new()
            .set("id", s(&id))
            .set("title", or_value(raw.get("title"), s(&id)))
            .set("group", or_value(raw.get("group"), s("")))
            .set("pattern", pattern)
            .set("states", int(list.len()))
            .set("measured", int(m.measured))
            .set("defaultState", jsonv::opt_s(default_state.as_deref()))
            .set(
                "golden",
                Obj::new()
                    .set("failed", int(failed))
                    .set("errors", int(errors)),
            )
            .set(
                "ids",
                Obj::new()
                    .set("defined", int(hits.len()))
                    .set(
                        "found",
                        int(hits.iter().filter(|x| **x == Some(true)).count()),
                    )
                    .set(
                        "missing",
                        int(hits.iter().filter(|x| **x == Some(false)).count()),
                    )
                    .set(
                        "unresolved",
                        int(hits.iter().filter(|x| x.is_none()).count()),
                    )
                    .set(
                        "missingIds",
                        Json::Array(
                            m.id_hits
                                .iter()
                                .filter(|x| x.1 == Some(false))
                                .map(|x| s(&x.0))
                                .collect(),
                        ),
                    ),
            )
            .set("contract", contract.unwrap_or(Json::Null));
        o.put(
            "lint",
            if findings.is_some() {
                bucket_json(&lint_by.get(&id).cloned().unwrap_or_default(), true)
            } else {
                Json::Null
            },
        );
        o.put(
            "comments",
            Obj::new()
                .set(
                    "open",
                    int(cm
                        .iter()
                        .filter(|c| jsonv::get_str(&c.0, "status") == Some("open"))
                        .count()),
                )
                .set("total", int(cm.len())),
        );
        o.put("provenance", prov);
        o.put(
            "unclassifiedAssets",
            jsonv::str_list(unclassified.iter().map(String::as_str)),
        );
        o.put("inlineImages", int(m.inline));
        o.put("review", Json::Array(review));
        o.put("evidence", jsonv::opt_s(evidence));
        o.put("game", game);
        o.put("owner", or_value(st.get("owner"), Json::Null));
        o.put(
            "native",
            or_value(st.get("native"), Json::Array(Vec::new())),
        );
        o.put("notes", or_value(st.get("notes"), s("")));
        o.put("issues", Json::Array(issues));
        screens.push(o.build());
    }
    for x in &screens {
        if x.get("evidence").is_none_or(Json::is_null) {
            warnings.push(format!(
                "screen \"{}\" has no evidence level in status.json",
                jsonv::js_string(x.get("id"))
            ));
        }
    }

    // AI content and unknown provenance: one row per rule, with the screens that use it.
    let review: Vec<Json> = all_rules
        .iter()
        .filter(|r| REVIEW.contains(&r.provenance.as_str()))
        .map(|r| {
            let mut used = Vec::new();
            let mut files: Vec<String> = Vec::new();
            let mut elements = 0;
            let mut unresolved = false;
            for (sc, m) in i.measures {
                let Some((_, x)) = m.prov.iter().find(|p| p.0 == r.key) else {
                    continue;
                };
                if x.unresolved {
                    unresolved = true;
                }
                if x.elements > 0 {
                    used.push(sc.clone());
                    elements += x.elements;
                    for f in &x.files {
                        if !files.contains(f) {
                            files.push(f.clone());
                        }
                    }
                }
            }
            files.sort_by(|a, b| js::cmp16(a, b));
            let src: Vec<&(String, Vec<String>)> = if r.kind == "asset" {
                i.source_refs
                    .iter()
                    .filter(|(p, _)| r.re.as_ref().is_some_and(|re| re.is_match(p)))
                    .collect()
            } else {
                Vec::new()
            };
            let mut source_files: Vec<&str> = src.iter().map(|x| x.0.as_str()).collect();
            source_files.sort_by(|a, b| js::cmp16(a, b));
            let mut source_in: Vec<&str> = Vec::new();
            for (_, fl) in &src {
                for f in fl {
                    if !source_in.contains(&f.as_str()) {
                        source_in.push(f);
                    }
                }
            }
            source_in.sort_by(|a, b| js::cmp16(a, b));
            Obj::new()
                .set("kind", s(r.kind))
                .set("match", s(&r.matcher))
                .set(
                    "provenance",
                    r.raw.get("provenance").cloned().unwrap_or(Json::Null),
                )
                .set("hint", or_value(r.raw.get("hint"), s("")))
                .set("standsFor", or_value(r.raw.get("standsFor"), s("")))
                .set("screens", jsonv::str_list(used.iter().map(String::as_str)))
                .set("elements", int(elements))
                .set("files", jsonv::str_list(files.iter().map(String::as_str)))
                .set("sourceFiles", jsonv::str_list(source_files))
                .set("sourceIn", jsonv::str_list(source_in))
                .set(
                    "resolved",
                    if unresolved {
                        Json::Bool(false)
                    } else if used.is_empty() {
                        Json::Null
                    } else {
                        Json::Bool(true)
                    },
                )
                .build()
        })
        .collect();

    let mut game_count: Vec<(String, usize)> = Vec::new();
    for x in &screens {
        let k = match x.get("game") {
            Some(v) if truthy(Some(v)) => jsonv::js_string(Some(v)),
            _ => "none".to_owned(),
        };
        match game_count.iter_mut().find(|g| g.0 == k) {
            Some(g) => g.1 += 1,
            None => game_count.push((k, 1)),
        }
    }
    let mut prov_rules = Obj::new();
    for p in PROVENANCE {
        prov_rules.put(
            p,
            int(all_rules.iter().filter(|r| r.provenance == p).count()),
        );
    }
    let open_comments = comment_list
        .iter()
        .filter(|c| jsonv::get_str(&c.0, "status") == Some("open"))
        .count();
    let mut totals = Obj::new()
        .set("screens", int(screens.len()))
        .set("states", int(i.flow.states.states.len()))
        .set("statesMapped", int(state_screen.len()))
        .set(
            "goldenStates",
            int(i.golden_index.map_or(0, |g| get_list(g, "states").len())),
        )
        .set(
            "goldenFailed",
            int(screens
                .iter()
                .map(|x| {
                    x.get("golden")
                        .and_then(|g| g.get("failed"))
                        .and_then(Json::as_u64)
                        .unwrap_or(0) as usize
                })
                .sum()),
        )
        .set("ids", int(i.maps.iter().map(|m| m.elements.len()).sum()))
        .set("idMaps", int(i.maps.len()))
        .set(
            "screensWithIds",
            int(screens
                .iter()
                .filter(|x| {
                    x.get("ids")
                        .and_then(|v| v.get("defined"))
                        .and_then(Json::as_u64)
                        .unwrap_or(0)
                        > 0
                })
                .count()),
        )
        .set(
            "contracts",
            int(screens.iter().filter(|x| truthy(x.get("contract"))).count()),
        )
        .set(
            "comments",
            Obj::new()
                .set("open", int(open_comments))
                .set("total", int(comment_list.len()))
                .set(
                    "unassigned",
                    int(comment_list.iter().filter(|c| c.1.is_none()).count()),
                ),
        )
        .set("provenanceRules", prov_rules)
        .set("review", int(review.len()))
        .set(
            "reviewUsed",
            int(review.iter().filter(|r| truthy(r.get("resolved"))).count()),
        );
    let mut ev = Obj::new();
    for e in EVIDENCE {
        ev.put(
            e,
            int(screens
                .iter()
                .filter(|x| jsonv::get_str(x, "evidence") == Some(e))
                .count()),
        );
    }
    totals.put("evidence", ev);
    totals.put(
        "game",
        Json::Object(
            game_count
                .iter()
                .map(|(k, n)| (k.as_str().into(), int(*n)))
                .collect(),
        ),
    );
    let issue_list = |x: &Json| get_list(x, "issues").to_vec();
    totals.put(
        "issues",
        Obj::new()
            .set(
                "open",
                int(screens
                    .iter()
                    .flat_map(issue_list)
                    .filter(|x| !matches!(jsonv::get_str(x, "state"), Some("fixed" | "closed")))
                    .count()),
            )
            .set(
                "total",
                int(screens.iter().map(|x| get_list(x, "issues").len()).sum()),
            ),
    );
    totals.put(
        "lint",
        match &findings {
            None => Json::Null,
            Some(fs) => {
                let sev = |f: &Json| -> String {
                    if jsonv::get_str(f, "status") == Some("exception") {
                        "info".to_owned()
                    } else {
                        match f.get("severity") {
                            Some(v) if truthy(Some(v)) => jsonv::js_string(Some(v)),
                            _ => "info".to_owned(),
                        }
                    }
                };
                let n = |k: &str| int(fs.iter().filter(|f| sev(f) == k).count());
                Obj::new()
                    .set("error", n("error"))
                    .set("warning", n("warning"))
                    .set("info", n("info"))
                    .set(
                        "fresh",
                        int(fs
                            .iter()
                            .filter(|f| {
                                !matches!(
                                    jsonv::get_str(f, "status"),
                                    Some("accepted" | "exception")
                                )
                            })
                            .count()),
                    )
                    .set("project", bucket_json(&lint_project, false))
                    .build()
            }
        },
    );
    let _ = summary;
    let comments: Vec<Json> = comment_list
        .iter()
        .map(|(c, sc)| {
            let mut o = Obj::new();
            opt_key(&mut o, "elementId", c.get("elementId"));
            o.put("screen", jsonv::opt_s(sc.as_deref()));
            opt_key(&mut o, "status", c.get("status"));
            opt_key(&mut o, "text", c.get("text"));
            opt_key(&mut o, "author", c.get("author"));
            o.put("createdAt", or_value(c.get("createdAt"), Json::Null));
            opt_key(&mut o, "stateKey", c.get("stateKey"));
            opt_key(&mut o, "file", c.get("file"));
            o.build()
        })
        .collect();
    Obj::new()
        .set("format", s("turboux-tracker"))
        .set("version", Json::from(1u64))
        .set("project", i.project.clone())
        .set("totals", totals)
        .set("screens", Json::Array(screens))
        .set("review", Json::Array(review))
        .set("comments", Json::Array(comments))
        .set(
            "warnings",
            jsonv::str_list(warnings.iter().map(String::as_str)),
        )
        .build()
}

// ---------------------------------------------------------------------------------------------
// Page

fn n(v: Option<&Json>) -> f64 {
    v.and_then(Json::as_f64).unwrap_or(0.0)
}

fn t(v: Option<&Json>) -> String {
    jsonv::js_string(v)
}

fn questions(tr: &Json) -> String {
    let screens = get_list(tr, "screens");
    let totals = tr.get("totals");
    let game = |x: &Json, g: &str| jsonv::get_str(x, "game") == Some(g);
    let in_prog: Vec<&Json> = screens.iter().filter(|x| game(x, "in-progress")).collect();
    let older = screens.iter().filter(|x| game(x, "older-version")).count();
    let none = screens.iter().filter(|x| game(x, "none-known")).count();
    let above = screens
        .iter()
        .filter(|x| jsonv::get_text(x, "evidence").is_some_and(|e| e != "E0" && e != "E1"))
        .count();
    let no_state: Vec<&Json> = screens
        .iter()
        .filter(|x| n(x.get("states")) == 0.0)
        .collect();
    let no_ids = screens
        .iter()
        .filter(|x| n(x.get("ids").and_then(|v| v.get("defined"))) == 0.0)
        .count();
    let no_contract = screens
        .iter()
        .filter(|x| !truthy(x.get("contract")))
        .count();
    let review = get_list(tr, "review");
    let ai = review
        .iter()
        .filter(|r| jsonv::get_str(r, "provenance") == Some("ai-placeholder"))
        .count();
    let unk = review
        .iter()
        .filter(|r| jsonv::get_str(r, "provenance") == Some("unknown"))
        .count();
    let mut review_screens: HashSet<String> = HashSet::new();
    for r in review {
        for x in get_list(r, "screens") {
            review_screens.insert(t(Some(x)));
        }
    }
    let total = screens.len();
    let lis: String = in_prog
        .iter()
        .map(|x| {
            let ev = jsonv::get_text(x, "evidence").unwrap_or("-");
            format!(
                "<li>{} <span class=\"muted\">({} issue(s), {})</span></li>",
                esc_page(&t(x.get("title"))),
                get_list(x, "issues").len(),
                esc_page(ev)
            )
        })
        .collect();
    let proven = if above > 0 {
        format!("{above} screen(s) proven in the game (E2 or above).")
    } else {
        "<b>No screen is proven in the game (E2 or above)</b>: no geometry diff or runtime capture is recorded.".to_owned()
    };
    let no_state_text = if no_state.is_empty() {
        String::new()
    } else {
        format!(
            ": {}",
            no_state
                .iter()
                .map(|x| esc_page(&t(x.get("title"))))
                .collect::<Vec<_>>()
                .join(", ")
        )
    };
    let lint = totals
        .and_then(|x| x.get("lint"))
        .filter(|v| truthy(Some(v)));
    let lint_text = match lint {
        None => "no lint run given (--lint)".to_owned(),
        Some(l) => {
            let p = l.get("project");
            let pn = n(p.and_then(|x| x.get("error")))
                + n(p.and_then(|x| x.get("warning")))
                + n(p.and_then(|x| x.get("info")));
            format!(
                "lint: {} error(s), {} warning(s), {} info; {} not in the accepted baseline; {} not tied to one screen",
                t(l.get("error")),
                t(l.get("warning")),
                t(l.get("info")),
                t(l.get("fresh")),
                js::num(pn)
            )
        }
    };
    let unseen = review
        .iter()
        .filter(|r| r.get("resolved").is_some_and(Json::is_null))
        .count();
    let unres = review
        .iter()
        .filter(|r| matches!(r.get("resolved"), Some(Json::Bool(false))))
        .count();
    format!(
        "<div class=\"qs\">
  <div class=\"q\"><h3>What is in the game?</h3>
    <div class=\"big\">{} <span class=\"muted\" style=\"font-size:14px;font-weight:400\">of {total} screens in progress</span></div>
    <ul>{lis}</ul>
    <div style=\"margin-top:6px\">{proven}</div>
    <div class=\"muted\">{older} screens have an older game version named in the mockup sources (not this design). <a href=\"#\" data-filter=\"#fm=older-version\">Show</a></div></div>
  <div class=\"q\"><h3>What is missing?</h3>
    <div class=\"big\">{} <span class=\"muted\" style=\"font-size:14px;font-weight:400\">screens with no integration work</span></div>
    <ul>
      <li>{none} with no game screen named in the sources <a href=\"#\" data-filter=\"#fm=none-known\">show</a></li>
      <li>{no_contract} of {total} with no frozen contract</li>
      <li>{no_ids} of {total} with no element ID map</li>
      <li>{} with no golden state{no_state_text}</li>
      <li>{} open issue(s) recorded</li>
      <li>{lint_text}</li>
    </ul></div>
  <div class=\"q\"><h3>AI content nobody reviewed</h3>
    <div class=\"big\">{} <span class=\"muted\" style=\"font-size:14px;font-weight:400\">provenance rules to review</span></div>
    <ul><li>{ai} marked ai-placeholder</li><li>{unk} marked unknown (source not stated)</li>
      <li>used in {} of {total} screens; {unseen} not seen in the golden states, {unres} not resolvable offline</li>
      <li>{} rule(s) ai-accepted by the owner</li></ul>
    <div style=\"margin-top:4px\"><a href=\"#review\">Go to the review list</a></div></div>
</div>",
        in_prog.len(),
        none + older,
        no_state.len(),
        t(totals.and_then(|x| x.get("issues")).and_then(|x| x.get("open"))),
        ai + unk,
        review_screens.len(),
        t(totals.and_then(|x| x.get("provenanceRules")).and_then(|x| x.get("ai-accepted")))
    )
}

fn game_text(k: &str) -> &str {
    match k {
        "in-progress" => "in progress",
        "older-version" => "older game version",
        "none-known" => "not in game",
        other => other,
    }
}

#[allow(clippy::cast_possible_truncation)]
fn stats(tr: &Json) -> String {
    let tt = tr.get("totals");
    let g = |k: &str| tt.and_then(|x| x.get(k));
    let ev: Vec<(String, f64)> = g("evidence")
        .and_then(Json::as_object)
        .map(|m| m.iter().map(|(k, v)| (k.to_string(), n(Some(v)))).collect())
        .unwrap_or_default();
    let max = ev.iter().map(|x| x.1).fold(1.0, f64::max);
    let hist: String = ev
        .iter()
        .map(|(e, c)| {
            format!(
                "<div title=\"{} screen(s) at {e}\"><i class=\"{}\" style=\"height:{}px\"></i>{e}<br>{}</div>",
                js::num(*c),
                if *c != 0.0 { "hi" } else { "" },
                js::num(js::js_round(26.0 * c / max) + 1.0),
                js::num(*c)
            )
        })
        .collect();
    let pr = g("provenanceRules");
    let p = |k: &str| t(pr.and_then(|x| x.get(k)));
    let st = |b: &str, s2: &str| format!("<div class=\"st\"><b>{b}</b><span>{s2}</span></div>");
    let gf = n(g("goldenFailed"));
    let games: Vec<(String, String)> = g("game")
        .and_then(Json::as_object)
        .map(|m| m.iter().map(|(k, v)| (k.to_string(), t(Some(v)))).collect())
        .unwrap_or_default();
    let comments = g("comments");
    format!(
        "<div class=\"stats\">
  {}
  {}
  {}
  {}
  {}
  {}
  <div class=\"st\"><b>{} / {} / {} / {} / {}</b><span>provenance rules: game / authored / AI / AI ok / unknown</span></div>
  <div class=\"st\"><span>Evidence per screen</span><div class=\"hist\">{hist}</div></div>
  <div class=\"st\"><b>{}</b><span>{}</span></div>
</div>",
        st(&t(g("screens")), "screens"),
        st(
            &t(g("states")),
            &format!(
                "states ({} in golden{})",
                t(g("goldenStates")),
                if gf != 0.0 { format!(", {} failed", js::num(gf)) } else { String::new() }
            )
        ),
        st(&t(g("ids")), &format!("element IDs in {} maps", t(g("idMaps")))),
        st(&format!("{} / {}", t(g("contracts")), t(g("screens"))), "screens with a contract"),
        st(
            &t(comments.and_then(|x| x.get("open"))),
            &format!("open comments ({} total)", t(comments.and_then(|x| x.get("total"))))
        ),
        st(&t(g("issues").and_then(|x| x.get("open"))), "open issues"),
        p("game"),
        p("authored"),
        p("ai-placeholder"),
        p("ai-accepted"),
        p("unknown"),
        games.iter().map(|x| x.1.clone()).collect::<Vec<_>>().join(" / "),
        // A game status is project text: escaped here (the reference writes it raw).
        games
            .iter()
            .map(|x| esc_page(game_text(&x.0)))
            .collect::<Vec<_>>()
            .join(" / ")
    )
}

fn review_table(tr: &Json) -> String {
    let titles: HashMap<String, String> = get_list(tr, "screens")
        .iter()
        .map(|x| (t(x.get("id")), t(x.get("title"))))
        .collect();
    let rows: String = get_list(tr, "review")
        .iter()
        .map(|r| {
            let files = get_list(r, "files");
            let use_ = match r.get("resolved") {
                Some(Json::Bool(true)) => {
                    let chips: String = get_list(r, "screens")
                        .iter()
                        .map(|x| {
                            let id = t(Some(x));
                            format!(
                                "<span class=\"chip\" title=\"{}\">{}</span>",
                                esc_page(&id),
                                esc_page(titles.get(&id).map_or(&id, |v| v))
                            )
                        })
                        .collect();
                    format!(
                        "{chips}<div class=\"muted\">{} element(s) in the golden states{}</div>",
                        t(r.get("elements")),
                        if files.is_empty() {
                            String::new()
                        } else {
                            format!(", {} file(s)", files.len())
                        }
                    )
                }
                Some(Json::Bool(false)) => "<span class=\"warn\">use not resolved</span><div class=\"muted\">The selector needs attributes or pseudo-classes that the golden geometry does not keep.</div>".to_owned(),
                _ => {
                    let sf = get_list(r, "sourceFiles");
                    format!(
                        "<span class=\"na\">not seen in any golden state</span>{}",
                        if sf.is_empty() {
                            "<div class=\"muted\">use not resolved</div>".to_owned()
                        } else {
                            format!(
                                "<div class=\"muted\">{} matching path(s) named in {}</div>",
                                sf.len(),
                                get_list(r, "sourceIn")
                                    .iter()
                                    .map(|x| esc_page(&t(Some(x))))
                                    .collect::<Vec<_>>()
                                    .join(", ")
                            )
                        }
                    )
                }
            };
            let files_html = if files.is_empty() {
                String::new()
            } else {
                format!(
                    "<details><summary class=\"muted\">{} file(s)</summary>{}</details>",
                    files.len(),
                    files
                        .iter()
                        .map(|f| format!("<div><code>{}</code></div>", esc_page(&t(Some(f)))))
                        .collect::<String>()
                )
            };
            let prov = t(r.get("provenance"));
            format!(
                "<tr><td><span class=\"badge {}\">{}</span></td><td>{}</td><td><code>{}</code>{files_html}</td><td>{}</td><td class=\"muted\">{}</td><td>{use_}</td></tr>",
                if prov == "ai-placeholder" { "g-none" } else { "g-older-version" },
                esc_page(&prov),
                esc_page(&t(r.get("kind"))),
                esc_page(&t(r.get("match"))),
                esc_page(&t(r.get("standsFor"))),
                esc_page(&t(r.get("hint")))
            )
        })
        .collect();
    format!(
        "<table><thead><tr><th class=\"nos\">Provenance</th><th class=\"nos\">Kind</th><th class=\"nos\">Asset glob or selector</th><th class=\"nos\">Stands for</th><th class=\"nos\">Hint</th><th class=\"nos\">Used in</th></tr></thead><tbody>{}</tbody></table>",
        if rows.is_empty() {
            "<tr><td colspan=\"6\" class=\"na\">No ai-placeholder or unknown entry in provenance.json.</td></tr>".to_owned()
        } else {
            rows
        }
    )
}

fn comments_block(tr: &Json) -> String {
    let all = get_list(tr, "comments");
    let open: Vec<&Json> = all
        .iter()
        .filter(|c| jsonv::get_str(c, "status") == Some("open"))
        .collect();
    if all.is_empty() {
        return "<div class=\"na\">No feedback file in the project (feedback folder empty or missing). Comments come from the overlay export, imported with \"tux feedback import\".</div>".to_owned();
    }
    if open.is_empty() {
        return format!(
            "<div class=\"muted\">{} comment(s), none open.</div>",
            all.len()
        );
    }
    let mut order: Vec<String> = Vec::new();
    let mut by: HashMap<String, Vec<&Json>> = HashMap::new();
    for c in open {
        let id = t(c.get("elementId"));
        by.entry(id.clone())
            .or_insert_with(|| {
                order.push(id.clone());
                Vec::new()
            })
            .push(c);
    }
    order.sort_by(|a, b| js::cmp16(a, b));
    let opt = |v: Option<&Json>| match v {
        Some(x) if truthy(Some(x)) => t(Some(x)),
        _ => String::new(),
    };
    order
        .iter()
        .map(|id| {
            let list = by.get(id).map_or(&[][..], Vec::as_slice);
            let screen = list
                .first()
                .and_then(|c| c.get("screen"))
                .filter(|v| truthy(Some(v)))
                .map_or_else(|| "screen not resolved".to_owned(), |v| t(Some(v)));
            let items: String = list
                .iter()
                .map(|c| {
                    format!(
                        "<li>{} <span class=\"muted\">- {}, {}, state {}</span></li>",
                        esc_page(&t(c.get("text"))),
                        esc_page(&opt(c.get("author"))),
                        esc_page(js::head16(&opt(c.get("createdAt")), 10)),
                        esc_page(&opt(c.get("stateKey")))
                    )
                })
                .collect();
            format!(
                "<div style=\"margin:8px 0\"><code><b>{}</b></code> <span class=\"muted\">{}</span><ul class=\"iss\">{items}</ul></div>",
                esc_page(id),
                esc_page(&screen)
            )
        })
        .collect()
}

/// Page meta data.
pub struct PageMeta<'a> {
    /// Project title.
    pub title: &'a str,
    /// Build date (`YYYY-MM-DD HH:MM`).
    pub date: &'a str,
    /// Golden folder name.
    pub golden: Option<&'a str>,
    /// Lint file name.
    pub lint: Option<&'a str>,
    /// Status file name.
    pub status: Option<&'a str>,
}

/// The tracker page (`trackerPage`).
pub fn tracker_page(
    tr: &Json,
    groups: &Json,
    images: &[(String, String)],
    meta: &PageMeta<'_>,
) -> String {
    let payload = Obj::new()
        .set(
            "screens",
            tr.get("screens")
                .cloned()
                .unwrap_or(Json::Array(Vec::new())),
        )
        .set("groups", groups.clone())
        .set(
            "images",
            Json::Object(
                images
                    .iter()
                    .map(|(k, v)| (k.as_str().into(), s(v)))
                    .collect(),
            ),
        )
        .build();
    let warn = get_list(tr, "warnings");
    let warn_html = if warn.is_empty() {
        String::new()
    } else {
        format!(
            "<h2>Data warnings ({})</h2><ul>{}</ul>",
            warn.len(),
            warn.iter()
                .map(|w| format!("<li>{}</li>", esc_page(&t(Some(w)))))
                .collect::<String>()
        )
    };
    let title = esc_page(meta.title);
    format!(
        "<!doctype html>
<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">
<title>{title} - integration tracker</title>
<style>{TRACKER_CSS}</style></head>
<body><main>
<div class=\"top\"><h1>Integration tracker: {title}</h1>
<span class=\"muted\">Built {}. Golden: {}. Lint: {}. Status: {}.</span></div>
{}
{}
<h2 id=\"screens\">Screens</h2>
<div class=\"filters\"><select id=\"fg\"></select><select id=\"fe\"></select><select id=\"fm\"></select><input type=\"search\" id=\"fq\" placeholder=\"Search screens, notes, game names\"><span id=\"nrows\" class=\"muted\"></span>
<span class=\"muted\">Click a row for notes, game names and issues. Click a header to sort.</span></div>
<table id=\"tbl\"></table>
<h2 id=\"review\">AI content and unknown provenance to review ({})</h2>
<div class=\"muted\" style=\"margin-bottom:6px\">Each entry of provenance.json with the value ai-placeholder or unknown. \"Used in\" comes from the golden geometry: <code>src</code> and <code>backgroundImage</code> for an asset glob, the CSS selector for an element rule.</div>
{}
<h2>Open feedback comments ({})</h2>
{}
{warn_html}
</main>
<script type=\"application/json\" id=\"tracker-data\">{}</script>
<script>{TRACKER_SCRIPT}</script>
</body></html>
",
        esc_page(meta.date),
        esc_page(meta.golden.unwrap_or("none")),
        esc_page(meta.lint.unwrap_or("no lint run")),
        esc_page(meta.status.unwrap_or("no status.json")),
        questions(tr),
        stats(tr),
        get_list(tr, "review").len(),
        review_table(tr),
        t(tr.get("totals").and_then(|x| x.get("comments")).and_then(|x| x.get("open"))),
        comments_block(tr),
        json_for_script(&payload)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selectors_parse() {
        let _ = compound_re();
        let _ = url_re();
        assert!(parse_selector("#stage .a > img.b", Some("#stage"))[0].is_some());
        assert!(parse_selector("a[href]", None)[0].is_none());
        assert!(parse_selector("> a", None)[0].is_none());
        assert_eq!(parse_selector("a, b", None).len(), 2);
        let long = vec!["a"; 200].join(" ");
        assert!(parse_selector(&long, None)[0].is_none());
    }

    #[test]
    fn ids_normalize() {
        assert_eq!(norm_id("list[3].name"), "list[*].name");
        assert_eq!(norm_id("a[x]"), "a[x]");
        assert_eq!(norm_id("a["), "a[");
    }

    #[test]
    fn latest_revisions() {
        assert_eq!(latest_revision(Some(&s("rev-12"))), Some(12.0));
        assert_eq!(
            latest_revision(Some(&Obj::new().set("rev", Json::from(3u64)).build())),
            Some(3.0)
        );
        assert_eq!(latest_revision(None), None);
    }
}
