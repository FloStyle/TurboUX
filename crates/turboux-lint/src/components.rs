//! Component registry (`SPEC_TURBOUX2` 9.2), data part. Mapped components come from the
//! `component` field of the element ID maps; candidates are clusters of repeated elements with
//! no ID and the same class signature. Pure functions on golden geometry.
//!
//! The template capture runs in a browser (another tool). This module gives that tool its jobs
//! ([`template_jobs`]) and the browser expression of the reference ([`template_expression`]), and
//! takes the captured result back as input of [`build_registry`] ([`Templates`]).

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::sync::OnceLock;

use regex::bytes::Regex as BytesRegex;
use regex::Regex;
use turboux_core::json::Json;
use turboux_core::storage::FolderStore;
use turboux_core::validate::MAX_AUTHORED_FILE;

use crate::error::{LintError, LintResult};
use crate::golden::{class_list, GeomView, Golden};
use crate::idmap::IdMap;
use crate::js::{self, JsObject, Obj};
use crate::project::{list_dir, read_bytes, read_json_lenient, MAX_SOURCE_FILE};

/// Registry file name.
pub const COMPONENTS_FILE: &str = "components/components.json";
/// Vocabulary file name.
pub const VOCABULARY_FILE: &str = "components/vocabulary.json";
/// Note of the registry document.
pub const NOTE: &str = "Derived by tux components extract. mapped = a component name of the ID maps; candidate = a repeated unmapped cluster (possible one-off). Templates are sanitized outer HTML of one instance.";

/// State ID to screen ID: `flow.json` `screens[].states` first, then `states.json` `screen`.
/// A broken file counts as missing. The value is `None` when the flow screen has no text ID.
pub fn state_screen_map(store: &FolderStore) -> HashMap<String, Option<String>> {
    let mut out: HashMap<String, Option<String>> = HashMap::new();
    if let Some(flow) = read_json_lenient(store, "flow.json", MAX_AUTHORED_FILE) {
        for sc in js::get_arr(&flow, "screens").into_iter().flatten() {
            let screen = sc.get("id").filter(|v| !v.is_null()).map(js::string_of);
            for id in js::get_arr(sc, "states")
                .into_iter()
                .flatten()
                .filter_map(Json::as_str)
            {
                out.entry(id.to_owned()).or_insert_with(|| screen.clone());
            }
        }
    }
    if let Some(st) = read_json_lenient(store, "states.json", MAX_AUTHORED_FILE) {
        for s in js::get_arr(&st, "states").into_iter().flatten() {
            let (Some(id), Some(screen)) = (
                js::get(s, "id").and_then(Json::as_str),
                js::get(s, "screen"),
            ) else {
                continue;
            };
            out.entry(id.to_owned())
                .or_insert_with(|| Some(js::string_of(screen)));
        }
    }
    out
}

/// Screen of a state, or `unknown`.
pub fn screen_of(map: &HashMap<String, Option<String>>, state: &str) -> String {
    map.get(state)
        .and_then(Option::as_deref)
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_owned()
}

/// `safeId`: lower case, runs of other characters than `a-z 0-9 . _ -` become `-`, no `-` at the
/// ends, 80 characters at most, `x` when empty.
pub fn safe_id(s: &str) -> String {
    let lower = s.to_lowercase();
    let mut out = String::with_capacity(lower.len());
    let mut run = false;
    for c in lower.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-') {
            out.push(c);
            run = false;
        } else if !run {
            out.push('-');
            run = true;
        }
    }
    let t = out.trim_matches('-');
    let t = js::prefix(t, 80);
    if t.is_empty() {
        "x".to_owned()
    } else {
        t.to_owned()
    }
}

/// `tag.class1.class2` with the classes in sort order.
pub fn signature(tag: &str, classes: &[String]) -> String {
    let mut c: Vec<&str> = classes.iter().map(String::as_str).collect();
    js::sort_strings(&mut c);
    format!("{tag}.{}", c.join("."))
}

/// One cluster of one geometry.
#[derive(Clone, Debug, PartialEq)]
pub struct GeomCluster {
    /// Signature.
    pub sig: String,
    /// Top-level instances.
    pub count: usize,
    /// Path of the first instance.
    pub path: String,
    /// Tag of the first instance.
    pub tag: String,
    /// Class attribute of the first instance.
    pub cls: String,
}

/// Repeated unmapped elements of one geometry, in first-seen order. Only the top cluster
/// counts: the label inside each repeated tile is part of the tile, not a second cluster.
pub fn clusters_of_geom(view: &GeomView, min_repeat: f64) -> Vec<GeomCluster> {
    let mut by_sig: Vec<(String, Vec<usize>)> = Vec::new();
    let mut sig_index: HashMap<String, usize> = HashMap::new();
    let mut sig_of_path: HashMap<&str, usize> = HashMap::new();
    for (i, e) in view.elements() {
        let anc = view.ancestor_has_id.get(i).copied().unwrap_or(false);
        if !view.is_visible(i) || e.id.is_some() || anc || js::trim(&e.cls).is_empty() {
            continue;
        }
        let sig = signature(&e.tag, view.classes_of(i));
        let si = *sig_index.entry(sig.clone()).or_insert_with(|| {
            by_sig.push((sig, Vec::new()));
            by_sig.len() - 1
        });
        sig_of_path.insert(&e.path, si);
        if let Some(l) = by_sig.get_mut(si) {
            l.1.push(i);
        }
    }
    let repeated: HashSet<usize> = by_sig
        .iter()
        .enumerate()
        .filter(|(_, (_, l))| js::countf(l.len()) >= min_repeat)
        .map(|(i, _)| i)
        .collect();
    let mut out = Vec::new();
    for (si, (sig, list)) in by_sig.iter().enumerate() {
        if !repeated.contains(&si) {
            continue;
        }
        let top: Vec<usize> = list
            .iter()
            .copied()
            .filter(|&i| {
                let Some(e) = view.geom.elements.get(i) else {
                    return false;
                };
                let mut p = crate::golden::parent_path(&e.path);
                while !p.is_empty() {
                    if sig_of_path.get(p).is_some_and(|s| repeated.contains(s)) {
                        return false;
                    }
                    p = crate::golden::parent_path(p);
                }
                true
            })
            .collect();
        if js::countf(top.len()) >= min_repeat {
            if let Some(first) = top.first().and_then(|&i| view.geom.elements.get(i)) {
                out.push(GeomCluster {
                    sig: sig.clone(),
                    count: top.len(),
                    path: first.path.clone(),
                    tag: first.tag.clone(),
                    cls: first.cls.clone(),
                });
            }
        }
    }
    out
}

/// One cluster of one screen over the states.
#[derive(Clone, Debug, PartialEq)]
pub struct ScreenCluster {
    /// Largest count over the states.
    pub count: usize,
    /// States that show the cluster.
    pub states: Vec<String>,
    /// Path in the state with the largest count.
    pub path: String,
    /// Tag of the first instance seen.
    pub tag: String,
    /// Class attribute of the first instance seen.
    pub cls: String,
    /// State with the largest count (the first one on a tie).
    pub state: String,
}

/// Clusters per screen, screens and signatures in the order of `Object.entries`.
pub type ScreenClusters = Vec<(String, Vec<(String, ScreenCluster)>)>;

/// `anonymousClusters`: per screen, per signature, the largest count over the states.
pub fn anonymous_clusters(
    golden: &Golden,
    state_screen: &HashMap<String, Option<String>>,
    min_repeat: f64,
) -> LintResult<ScreenClusters> {
    let mut screens: Vec<(String, Vec<(String, ScreenCluster)>)> = Vec::new();
    let mut screen_index: HashMap<String, usize> = HashMap::new();
    let mut sig_index: Vec<HashMap<String, usize>> = Vec::new();
    for (si, sid) in golden.ids.iter().enumerate() {
        let screen = screen_of(state_screen, sid);
        let view = golden.geom(si)?;
        for c in clusters_of_geom(&view, min_repeat) {
            let s = *screen_index.entry(screen.clone()).or_insert_with(|| {
                screens.push((screen.clone(), Vec::new()));
                sig_index.push(HashMap::new());
                screens.len() - 1
            });
            let (Some((_, list)), Some(index)) = (screens.get_mut(s), sig_index.get_mut(s)) else {
                continue;
            };
            let k = *index.entry(c.sig.clone()).or_insert_with(|| {
                list.push((
                    c.sig.clone(),
                    ScreenCluster {
                        count: 0,
                        states: Vec::new(),
                        path: c.path.clone(),
                        tag: c.tag.clone(),
                        cls: c.cls.clone(),
                        state: sid.clone(),
                    },
                ));
                list.len() - 1
            });
            if let Some((_, x)) = list.get_mut(k) {
                if c.count > x.count {
                    x.count = c.count;
                    x.path.clone_from(&c.path);
                    x.state.clone_from(sid);
                }
                x.states.push(sid.clone());
            }
        }
    }
    // Object.entries order: integer-like screen names first.
    if screens.iter().any(|(s, _)| js::is_index_key(s)) {
        let (mut ints, rest): (Vec<_>, Vec<_>) =
            screens.into_iter().partition(|(s, _)| js::is_index_key(s));
        ints.sort_by_key(|(s, _)| s.parse::<u64>().unwrap_or(0));
        ints.extend(rest);
        screens = ints;
    }
    Ok(screens)
}

/// One mapped component.
#[derive(Clone, Debug, PartialEq)]
pub struct Mapped {
    /// The `component` value of the maps (a text in practice).
    pub name: Json,
    /// Distinct selectors of its entries, in map order.
    pub selectors: Vec<Json>,
    /// Element IDs of its entries, in map order.
    pub ids: Vec<Json>,
    /// Largest visible instance count per screen.
    pub instances: JsObject,
    /// State with the most instances, and the count.
    pub best: Option<(String, usize)>,
}

impl Mapped {
    /// The name as text.
    pub fn name_text(&self) -> String {
        js::string_of(&self.name)
    }
}

/// `mappedComponents`: one entry per `component` name of the ID maps, with the instance
/// counts of the golden set.
pub fn mapped_components(
    maps: &[IdMap],
    golden: Option<&Golden>,
    state_screen: &HashMap<String, Option<String>>,
) -> LintResult<Vec<Mapped>> {
    let mut comps: Vec<Mapped> = Vec::new();
    let mut by_name: HashMap<String, usize> = HashMap::new();
    let mut comp_of_id: HashMap<&str, usize> = HashMap::new();
    for m in maps {
        for e in &m.elements {
            let Some(component) = js::get(e, "component") else {
                continue;
            };
            let key = js::compact(component);
            let ci = *by_name.entry(key).or_insert_with(|| {
                comps.push(Mapped {
                    name: component.clone(),
                    selectors: Vec::new(),
                    ids: Vec::new(),
                    instances: JsObject::new(),
                    best: None,
                });
                comps.len() - 1
            });
            if let Some(id) = IdMap::entry_id(e) {
                comp_of_id.insert(id, ci);
            }
            if let Some(c) = comps.get_mut(ci) {
                let sel = e.get("selector").cloned().unwrap_or(Json::Null);
                if !c.selectors.contains(&sel) {
                    c.selectors.push(sel);
                }
                c.ids.push(e.get("id").cloned().unwrap_or(Json::Null));
            }
        }
    }
    let Some(golden) = golden else {
        return Ok(comps);
    };
    for (si, sid) in golden.ids.iter().enumerate() {
        let view = golden.geom(si)?;
        let screen = screen_of(state_screen, sid);
        let mut n: Vec<(usize, usize)> = Vec::new();
        let mut n_index: HashMap<usize, usize> = HashMap::new();
        for (i, e) in view.elements() {
            let Some(id) = e.id.as_ref() else { continue };
            if !view.is_visible(i) {
                continue;
            }
            if let Some(&ci) = comp_of_id.get(id.as_str()) {
                let k = *n_index.entry(ci).or_insert_with(|| {
                    n.push((ci, 0));
                    n.len() - 1
                });
                if let Some(slot) = n.get_mut(k) {
                    slot.1 += 1;
                }
            }
        }
        for (ci, k) in n {
            let Some(c) = comps.get_mut(ci) else { continue };
            let old = c
                .instances
                .get(&screen)
                .and_then(Json::as_f64)
                .unwrap_or(0.0);
            c.instances.set(&screen, js::num(old.max(js::countf(k))));
            if c.best.as_ref().is_none_or(|b| k > b.1) {
                c.best = Some((sid.clone(), k));
            }
        }
    }
    Ok(comps)
}

/// A pattern `\.<class>` not followed by a name character, for any of the classes. A class with
/// a character above U+00FF can never match a latin1 text and is left out.
fn class_pattern_bytes(classes: &[String]) -> Option<BytesRegex> {
    let mut alts = Vec::new();
    for c in classes {
        let mut alt = String::new();
        let mut ok = true;
        for u in c.encode_utf16() {
            match u8::try_from(u) {
                Ok(b) if b.is_ascii_alphanumeric() => alt.push(char::from(b)),
                Ok(b) => {
                    let _ = write!(alt, "\\x{b:02X}");
                }
                Err(_) => ok = false,
            }
        }
        if ok {
            alts.push(alt);
        }
    }
    if alts.is_empty() {
        return None;
    }
    BytesRegex::new(&format!(
        r"(?-u)\.(?:{})(?:[^A-Za-z0-9_\-]|$)",
        alts.join("|")
    ))
    .ok()
}

/// The style files of a project (`styles/*`, direct files), read once for a registry build.
#[derive(Debug, Default)]
pub struct StyleFiles {
    files: Vec<(String, Vec<u8>)>,
}

impl StyleFiles {
    /// Reads the direct files of `styles/`. A missing folder gives no file.
    pub fn load(store: &FolderStore) -> LintResult<Self> {
        let mut files = Vec::new();
        for (name, is_dir) in list_dir(store, "styles")? {
            if is_dir {
                continue;
            }
            let rel = format!("styles/{name}");
            if let Some(text) = read_bytes(store, &rel, MAX_SOURCE_FILE)? {
                files.push((rel, text));
            }
        }
        Ok(StyleFiles { files })
    }

    /// `cssFilesFor`: the style files that name one of the classes.
    pub fn files_for(&self, classes: &[String]) -> Vec<String> {
        if classes.is_empty() {
            return Vec::new();
        }
        let Some(re) = class_pattern_bytes(classes) else {
            return Vec::new();
        };
        self.files
            .iter()
            .filter(|(_, t)| re.is_match(t))
            .map(|(n, _)| n.clone())
            .collect()
    }
}

/// `cssRulesFor`: the CSS rules of a text whose selector names one of the classes. Text based:
/// a rule is `selector{body}` at the top level or inside one `@media` block.
pub fn css_rules_for(css: &str, classes: &[String]) -> String {
    static COMMENT: OnceLock<Option<Regex>> = OnceLock::new();
    static RULE: OnceLock<Option<Regex>> = OnceLock::new();
    if classes.is_empty() {
        return String::new();
    }
    let alts: Vec<String> = classes.iter().map(|c| regex::escape(c)).collect();
    let Ok(cls) = Regex::new(&format!(r"\.(?:{})(?:[^A-Za-z0-9_\-]|$)", alts.join("|"))) else {
        return String::new();
    };
    let (Some(comment), Some(rule)) = (
        COMMENT.get_or_init(|| Regex::new(r"/\*[\s\S]*?\*/").ok()),
        RULE.get_or_init(|| Regex::new(r"([^{}@]+)\{([^{}]*)\}").ok()),
    ) else {
        return String::new();
    };
    let text = comment.replace_all(css, "");
    let mut out = Vec::new();
    for c in rule.captures_iter(&text) {
        let (Some(sel), Some(body)) = (c.get(1), c.get(2)) else {
            continue;
        };
        if cls.is_match(sel.as_str()) {
            out.push(format!(
                "{}{{{}}}",
                js::trim(sel.as_str()),
                js::trim(body.as_str())
            ));
        }
    }
    out.join("\n")
}

// ------------------------------------------------------------------ sanitize

const BLOCK_TAGS: [&str; 7] = [
    "script", "iframe", "object", "embed", "frame", "frameset", "noscript",
];

fn is_word(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Closing tags `</name\s*>` of the block tags, per tag, as (start, end) byte ranges.
fn closing_tags(html: &str) -> Vec<Vec<(usize, usize)>> {
    let mut out = vec![Vec::new(); BLOCK_TAGS.len()];
    let mut from = 0;
    while let Some(off) = html.get(from..).and_then(|t| t.find("</")) {
        let start = from + off;
        let rest = html.get(start + 2..).unwrap_or("");
        let run = rest.bytes().take_while(u8::is_ascii_alphabetic).count();
        let name = rest.get(..run).unwrap_or("").to_ascii_lowercase();
        if let Some(t) = BLOCK_TAGS.iter().position(|n| *n == name) {
            let after = rest.get(run..).unwrap_or("");
            let spaces: usize = after
                .chars()
                .take_while(|&c| js::is_space(c))
                .map(char::len_utf8)
                .sum();
            if after.get(spaces..).is_some_and(|a| a.starts_with('>')) {
                if let Some(list) = out.get_mut(t) {
                    list.push((start, start + 2 + run + spaces + 1));
                }
            }
        }
        from = start + 2;
    }
    out
}

fn ci(word: &str) -> String {
    word.chars()
        .map(|c| {
            if c.is_ascii_alphabetic() {
                format!("[{}{}]", c.to_ascii_lowercase(), c.to_ascii_uppercase())
            } else {
                regex::escape(&c.to_string())
            }
        })
        .collect()
}

struct SanitizeRes {
    tags: Regex,
    on: Regex,
    js_url: Regex,
}

fn sanitize_res() -> Option<&'static SanitizeRes> {
    static R: OnceLock<Option<SanitizeRes>> = OnceLock::new();
    R.get_or_init(|| {
        let s = js::JS_SPACE_CLASS;
        let names = |list: &[&str]| list.iter().map(|w| ci(w)).collect::<Vec<_>>().join("|");
        let tags = Regex::new(&format!(
            r"<(?:{})(?-u:\b)[^>]*>",
            names(&[
                "script", "iframe", "object", "embed", "frame", "frameset", "base", "meta", "link"
            ])
        ))
        .ok()?;
        let on = Regex::new(&format!(
            r#"[{s}]+{}[a-zA-Z]+[{s}]*=[{s}]*("[^"]*"|'[^']*'|[^{s}>]+)"#,
            ci("on")
        ))
        .ok()?;
        let jsu = ci("javascript:");
        let js_url = Regex::new(&format!(
            r#"[{s}]+(?:{})[{s}]*=[{s}]*("[{s}]*{jsu}[^"]*"|'[{s}]*{jsu}[^']*'|{jsu}[^{s}>]+)"#,
            names(&[
                "href",
                "src",
                "xlink:href",
                "action",
                "formaction",
                "poster"
            ])
        ))
        .ok()?;
        Some(SanitizeRes { tags, on, js_url })
    })
    .as_ref()
}

/// `sanitizeHtml`: the text-level copy of the sanitize rules, applied before a template is
/// written (no `<script>`, `<iframe>`, `<object>`, `<embed>`, `<frame>`, `<frameset>`,
/// `<noscript>` block, no `<base>`, `<meta>`, `<link>` tag, no `on*` attribute, no `javascript:`
/// URL). Linear in the text length.
pub fn sanitize_html(html: &str) -> String {
    let closers = closing_tags(html);
    let mut out = String::with_capacity(html.len());
    let mut i = 0;
    'scan: while let Some(c) = html.get(i..).and_then(|t| t.chars().next()) {
        if c == '<' {
            let rest = html.get(i + 1..).unwrap_or("");
            for (t, name) in BLOCK_TAGS.iter().enumerate() {
                let head = rest.get(..name.len());
                if !head.is_some_and(|h| h.eq_ignore_ascii_case(name)) {
                    continue;
                }
                if is_word(rest.get(name.len()..).and_then(|r| r.chars().next())) {
                    continue;
                }
                let from = i + 1 + name.len();
                let list = closers.get(t).map_or(&[][..], Vec::as_slice);
                let k = list.partition_point(|&(s, _)| s < from);
                if let Some(&(_, end)) = list.get(k) {
                    i = end;
                    continue 'scan;
                }
            }
        }
        out.push(c);
        i += c.len_utf8();
    }
    let Some(re) = sanitize_res() else {
        return String::new();
    };
    let a = re.tags.replace_all(&out, "");
    let b = re.on.replace_all(&a, "");
    re.js_url.replace_all(&b, "").into_owned()
}

// ------------------------------------------------------------------ templates

/// One template job of the browser pass.
#[derive(Clone, Debug, PartialEq)]
pub struct TemplateJob {
    /// Component ID.
    pub id: String,
    /// Selectors to try, in order.
    pub selectors: Vec<Json>,
    /// State to enter.
    pub state: String,
}

impl TemplateJob {
    /// The job as the browser expression reads it.
    pub fn to_json(&self) -> Json {
        Obj::new()
            .with("id", self.id.as_str())
            .with("selectors", Json::Array(self.selectors.clone()))
            .with("state", self.state.as_str())
            .build()
    }
}

/// The jobs of the template pass: one per mapped component with a best state, then one per
/// cluster signature (the screen with the largest count).
pub fn template_jobs(mapped: &[Mapped], clusters: &ScreenClusters) -> Vec<TemplateJob> {
    let mut jobs = Vec::new();
    for c in mapped {
        if let Some((state, _)) = &c.best {
            jobs.push(TemplateJob {
                id: safe_id(&c.name_text()),
                selectors: c.selectors.clone(),
                state: state.clone(),
            });
        }
    }
    let mut seen: Vec<(&str, &ScreenCluster)> = Vec::new();
    let mut index: HashMap<&str, usize> = HashMap::new();
    for (_, sigs) in clusters {
        for (sig, v) in sigs {
            match index.get(sig.as_str()) {
                Some(&k) => {
                    if let Some(slot) = seen.get_mut(k) {
                        if v.count > slot.1.count {
                            slot.1 = v;
                        }
                    }
                }
                None => {
                    index.insert(sig, seen.len());
                    seen.push((sig, v));
                }
            }
        }
    }
    for (sig, v) in seen {
        let classes = class_list(&v.cls);
        let sel: String = format!("{}{}", v.tag, dotted(&classes));
        jobs.push(TemplateJob {
            id: format!("anon.{}", safe_id(sig)),
            selectors: vec![Json::from(sel)],
            state: v.state.clone(),
        });
    }
    jobs
}

/// The jobs grouped by state, the state with the most jobs first (one page load per state).
pub fn jobs_by_state(jobs: &[TemplateJob]) -> Vec<(String, Vec<TemplateJob>)> {
    let mut groups: Vec<(String, Vec<TemplateJob>)> = Vec::new();
    let mut index: HashMap<&str, usize> = HashMap::new();
    for j in jobs {
        let k = *index.entry(j.state.as_str()).or_insert_with(|| {
            groups.push((j.state.clone(), Vec::new()));
            groups.len() - 1
        });
        if let Some(g) = groups.get_mut(k) {
            g.1.push(j.clone());
        }
    }
    groups.sort_by_key(|g| std::cmp::Reverse(g.1.len()));
    groups
}

/// The browser expression of the reference (`templateExpression`): for each job, the sanitized
/// outer HTML of the first match under the stage, its props, classes, tag and rectangle.
pub fn template_expression(jobs: &[TemplateJob], stage: &str, max_chars: usize) -> String {
    let jobs_json = js::compact(&Json::Array(
        jobs.iter().map(TemplateJob::to_json).collect(),
    ));
    let stage_json = js::compact(&Json::from(stage));
    let mut s = String::with_capacity(4096 + jobs_json.len());
    s.push_str(TEMPLATE_EXPRESSION_HEAD);
    let _ = write!(s, "({jobs_json}, {stage_json}, {max_chars})");
    s
}

const TEMPLATE_EXPRESSION_HEAD: &str = r"(function(jobs, stageSel, maxChars){
  var S = document.querySelector(stageSel); var out = {};
  var DROP = { SCRIPT:1, IFRAME:1, OBJECT:1, EMBED:1, FRAME:1, FRAMESET:1, BASE:1, META:1, LINK:1, NOSCRIPT:1 };
  var URLATTR = /^(href|src|xlink:href|action|formaction|poster|srcset|data|background)$/i;
  function clean(root){
    var all = [root].concat(Array.prototype.slice.call(root.querySelectorAll('*')));
    for (var i = all.length - 1; i >= 0; i--) {
      var n = all[i];
      if (DROP[n.tagName.toUpperCase()]) { if (n.parentNode) n.parentNode.removeChild(n); continue; }
      for (var k = n.attributes.length - 1; k >= 0; k--) {
        var a = n.attributes[k], nm = a.name.toLowerCase(), v = a.value || '';
        if (nm.indexOf('on') === 0 || nm.indexOf('data-tux') === 0) { n.removeAttribute(a.name); continue; }
        if (URLATTR.test(nm) && /^\s*(javascript|vbscript):/i.test(v.replace(/[\x00-\x20]/g, ''))) { n.removeAttribute(a.name); continue; }
        if (nm === 'style' && /javascript:|expression\(|behavior:/i.test(v)) n.removeAttribute(a.name);
      }
    }
    return root;
  }
  function props(el){
    var list = [], used = {};
    var nodes = [el].concat(Array.prototype.slice.call(el.querySelectorAll('*')));
    nodes.forEach(function(n){
      var own = ''; for (var c = n.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) own += c.nodeValue;
      own = own.replace(/\s+/g, ' ').trim();
      var bg = ''; try { bg = getComputedStyle(n).backgroundImage || ''; } catch (e) {}
      var kind = own ? 'text' : (n.tagName === 'IMG' || /url\(/.test(bg)) ? 'image' : null;
      if (!kind) return;
      var base = (n.classList && n.classList[0]) || n.tagName.toLowerCase();
      var name = base, i = 2; while (used[name]) name = base + '_' + (i++);
      used[name] = 1;
      list.push({ name: name, kind: kind, sample: kind === 'text' ? own.slice(0, 60) : null });
    });
    return list.slice(0, 40);
  }
  jobs.forEach(function(j){
    if (!S) return;
    var el = null;
    for (var i = 0; i < j.selectors.length && !el; i++) { try { el = S.querySelector(j.selectors[i]); } catch (e) {} }
    if (!el) return;
    var r = el.getBoundingClientRect(), sr = S.getBoundingClientRect();
    var html = clean(el.cloneNode(true)).outerHTML;
    out[j.id] = { html: html.length > maxChars ? null : html, size: html.length, props: props(el), classes: Array.prototype.slice.call(el.classList || []), tag: el.tagName.toLowerCase(),
      rect: [Math.round((r.left - sr.left) * 100) / 100, Math.round((r.top - sr.top) * 100) / 100, Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100] };
  });
  return out;
})";

/// Largest template input file.
pub const MAX_TEMPLATES_FILE: usize = 64 * 1024 * 1024;

/// Captured templates by component ID: the object that [`template_expression`] returns, merged
/// over the states. Each value: `{ html, size, props: [{ name, kind, sample }], classes, tag,
/// rect }`.
#[derive(Clone, Debug, Default)]
pub struct Templates {
    by_id: HashMap<String, Json>,
}

impl Templates {
    /// Reads the captured object. Fails when it is not an object of objects with `props` and
    /// `classes` lists, a `tag` text and a `rect` list.
    pub fn from_json(v: &Json) -> LintResult<Templates> {
        let Some(map) = v.as_object() else {
            return Err(LintError::data(
                "templates: the input must be a JSON object by component ID",
            ));
        };
        let mut by_id = HashMap::with_capacity(map.len());
        for (k, t) in map.iter() {
            let ok = t.as_object().is_some()
                && js::get_arr(t, "props").is_some()
                && js::get_arr(t, "classes").is_some()
                && t.get("tag").and_then(Json::as_str).is_some()
                && js::get_arr(t, "rect").is_some();
            if !ok {
                return Err(LintError::data(format!(
                    "templates: \"{k}\" must have props, classes, tag and rect"
                )));
            }
            by_id.insert(k.to_string(), t.clone());
        }
        Ok(Templates { by_id })
    }

    /// The captured template of a component.
    pub fn get(&self, id: &str) -> Option<&Json> {
        self.by_id.get(id)
    }

    /// The HTML of a template when it was captured (`null` above the size limit).
    pub fn html(&self, id: &str) -> Option<&str> {
        self.get(id)
            .and_then(|t| t.get("html"))
            .and_then(Json::as_str)
    }

    /// Count of templates.
    pub fn len(&self) -> usize {
        self.by_id.len()
    }

    /// True with no template.
    pub fn is_empty(&self) -> bool {
        self.by_id.is_empty()
    }
}

fn template_props(t: &Json) -> Json {
    let list = js::get_arr(t, "props").map_or(&[][..], Vec::as_slice);
    Json::Array(
        list.iter()
            .map(|p| {
                let mut o = Obj::new();
                if let Some(n) = p.get("name") {
                    o.put("name", n.clone());
                }
                if let Some(k) = p.get("kind") {
                    o.put("kind", k.clone());
                }
                o.build()
            })
            .collect(),
    )
}

fn template_classes(t: &Json) -> Vec<String> {
    js::get_arr(t, "classes")
        .into_iter()
        .flatten()
        .map(js::string_of)
        .collect()
}

fn template_size(t: &Json) -> Json {
    let rect = js::get_arr(t, "rect");
    let at = |i: usize| rect.and_then(|r| r.get(i)).cloned().unwrap_or(Json::Null);
    Json::Array(vec![at(2), at(3)])
}

/// One candidate signature over the screens.
struct BySig<'c> {
    sig: &'c str,
    instances: JsObject,
    best: (String, usize),
    tag: &'c str,
    cls: &'c str,
}

/// Input of [`build_registry`].
#[derive(Debug)]
pub struct RegistryInput<'a> {
    /// Mapped components.
    pub mapped: &'a [Mapped],
    /// Clusters per screen.
    pub clusters: &'a ScreenClusters,
    /// Captured templates.
    pub templates: &'a Templates,
    /// Style files of the project.
    pub styles: &'a StyleFiles,
    /// The registry on disk: titles, patterns and statuses that the owner edited are kept.
    pub prev: Option<&'a Json>,
}

/// `buildRegistry`: the components of the registry document, mapped first, then the
/// candidates by signature.
#[allow(clippy::too_many_lines)] // The two lists of the reference, in its order and key order.
pub fn build_registry(input: &RegistryInput<'_>) -> Vec<Json> {
    let mut prev_by_id: HashMap<String, &Json> = HashMap::new();
    for c in input
        .prev
        .and_then(|p| js::get_arr(p, "components"))
        .into_iter()
        .flatten()
    {
        if let Some(id) = c.get("id") {
            // new Map(entries): the last entry of an ID wins.
            prev_by_id.insert(js::string_of(id), c);
        }
    }
    let mut out = Vec::with_capacity(input.mapped.len() + 16);
    for c in input.mapped {
        let name = c.name_text();
        let id = safe_id(&name);
        let t = input.templates.get(&id);
        let old = prev_by_id.get(&id).copied();
        let title = old
            .and_then(|o| js::get(o, "title").cloned())
            .unwrap_or_else(|| Json::from(squash_separators(&name)));
        let pattern = name.split('.').next().unwrap_or("").to_owned();
        let classes = t.map(template_classes).unwrap_or_default();
        let recipe = Obj::new()
            .with(
                "root",
                t.map_or(Json::Null, |t| {
                    let tag = t.get("tag").map(js::string_of).unwrap_or_default();
                    Json::from(format!("{tag}{}", dotted(&classes)))
                }),
            )
            .with("size", t.map_or(Json::Null, template_size))
            .with(
                "css",
                js::str_list(&if t.is_some() {
                    input.styles.files_for(&classes)
                } else {
                    Vec::new()
                }),
            )
            .with("ids", Json::Array(c.ids.iter().take(20).cloned().collect()))
            .with(
                "state",
                c.best
                    .as_ref()
                    .map_or(Json::Null, |b| Json::from(b.0.as_str())),
            )
            .build();
        out.push(
            Obj::new()
                .with("id", id.as_str())
                .with("title", title)
                .with("pattern", pattern)
                .with("selectors", Json::Array(c.selectors.clone()))
                .with("instances", c.instances.clone().into_json())
                .with("template", template_ref(input.templates, &id))
                .with("props", t.map_or(Json::Array(Vec::new()), template_props))
                .with("recipe", recipe)
                .with("status", "mapped")
                .build(),
        );
    }
    let mut by_sig: Vec<BySig<'_>> = Vec::new();
    let mut index: HashMap<&str, usize> = HashMap::new();
    for (screen, sigs) in input.clusters {
        for (sig, v) in sigs {
            let k = *index.entry(sig.as_str()).or_insert_with(|| {
                by_sig.push(BySig {
                    sig,
                    instances: JsObject::new(),
                    best: (v.state.clone(), v.count),
                    tag: &v.tag,
                    cls: &v.cls,
                });
                by_sig.len() - 1
            });
            if let Some(x) = by_sig.get_mut(k) {
                x.instances.set(screen, js::count(v.count));
                if v.count > x.best.1 {
                    x.best = (v.state.clone(), v.count);
                }
            }
        }
    }
    by_sig.sort_by(|a, b| js::cmp(a.sig, b.sig));
    for x in by_sig {
        let id = format!("anon.{}", safe_id(x.sig));
        let old = prev_by_id.get(&id).copied();
        let classes = class_list(x.cls);
        let root = format!("{}{}", x.tag, dotted(&classes));
        let t = input.templates.get(&id);
        let title = old
            .and_then(|o| js::get(o, "title").cloned())
            .unwrap_or_else(|| Json::from(format!("{} {}", x.tag, classes.join(" "))));
        let pattern = old
            .and_then(|o| js::get(o, "pattern").cloned())
            .unwrap_or_else(|| Json::from("unknown"));
        let status = if old.and_then(|o| o.get("status")).and_then(Json::as_str) == Some("mapped") {
            "mapped"
        } else {
            "candidate"
        };
        let recipe = Obj::new()
            .with("root", root.as_str())
            .with("size", t.map_or(Json::Null, template_size))
            .with("css", js::str_list(&input.styles.files_for(&classes)))
            .with("state", x.best.0.as_str())
            .build();
        out.push(
            Obj::new()
                .with("id", id.as_str())
                .with("title", title)
                .with("pattern", pattern)
                .with("selectors", Json::Array(vec![Json::from(root)]))
                .with("instances", x.instances.into_json())
                .with("template", template_ref(input.templates, &id))
                .with("props", t.map_or(Json::Array(Vec::new()), template_props))
                .with("recipe", recipe)
                .with("status", status)
                .build(),
        );
    }
    out
}

fn template_ref(templates: &Templates, id: &str) -> Json {
    if templates.html(id).is_some_and(|h| !h.is_empty()) {
        Json::from(format!("templates/{id}.html"))
    } else {
        Json::Null
    }
}

/// `.a.b` of a class list.
fn dotted(classes: &[String]) -> String {
    let mut out = String::new();
    for c in classes {
        out.push('.');
        out.push_str(c);
    }
    out
}

/// `name.replace(/[._-]+/g, ' ')`.
fn squash_separators(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut run = false;
    for c in name.chars() {
        if matches!(c, '.' | '_' | '-') {
            if !run {
                out.push(' ');
            }
            run = true;
        } else {
            out.push(c);
            run = false;
        }
    }
    out
}

/// Merges `components/vocabulary.json` into a registry (opt-in; the reference has no such step).
/// For a component whose ID is the safe ID of a vocabulary `name` or of one of its `aliases`:
/// the vocabulary `title` replaces a generated title, and a text `pattern` and `primitive` of
/// the vocabulary are set. Owner titles (kept from the previous registry) stay. Returns the
/// count of merged components.
pub fn apply_vocabulary(
    components: &mut [Json],
    vocabulary: &Json,
    owner_titles: &HashSet<String>,
) -> usize {
    let mut by_id: HashMap<String, &Json> = HashMap::new();
    for v in js::get_arr(vocabulary, "components").into_iter().flatten() {
        let Some(name) = v.get("name").and_then(Json::as_str) else {
            continue;
        };
        by_id.entry(safe_id(name)).or_insert(v);
        for a in js::get_arr(v, "aliases")
            .into_iter()
            .flatten()
            .filter_map(Json::as_str)
        {
            by_id.entry(safe_id(a)).or_insert(v);
        }
    }
    let mut n = 0;
    for c in components.iter_mut() {
        let Some(id) = c.get("id").and_then(Json::as_str).map(str::to_owned) else {
            continue;
        };
        let Some(v) = by_id.get(&id) else { continue };
        let Some(map) = c.as_object_mut() else {
            continue;
        };
        if !owner_titles.contains(&id) {
            if let Some(t) = v.get("title").filter(|t| t.as_str().is_some()) {
                map.insert("title".into(), t.clone());
            }
        }
        if let Some(p) = v.get("pattern").filter(|p| p.as_str().is_some()) {
            map.insert("pattern".into(), p.clone());
        }
        if let Some(p) = v.get("primitive").filter(|p| p.as_str().is_some()) {
            map.insert("primitive".into(), p.clone());
        }
        n += 1;
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_matches_the_reference_test() {
        let s = sanitize_html("<div onclick=\"x()\" class=\"a\"><script>alert(1)</script><a href=\"javascript:alert(1)\">t</a><iframe src=\"x\"></iframe><object data=\"y\"></object><img src=\"img/a.png\" onerror=bad()></div>");
        let lower = s.to_lowercase();
        for bad in [
            "script",
            "onclick",
            "onerror",
            "javascript:",
            "iframe",
            "object",
        ] {
            assert!(!lower.contains(bad), "{bad} in {s}");
        }
        assert!(s.contains("<img src=\"img/a.png\""), "{s}");
        assert_eq!(sanitize_html("<frameset x>a</frameset >b"), "b");
        assert_eq!(sanitize_html("<SCRIPT>x</script\t>y"), "y");
        assert_eq!(sanitize_html("<script>no end"), "no end");
        assert_eq!(
            sanitize_html("<scripts>a</scripts>"),
            "<scripts>a</scripts>"
        );
    }

    #[test]
    fn css_rules_match_the_reference_test() {
        assert_eq!(
            css_rules_for(
                ".a{color:red}\n.b .a:hover{x:1}\n.ab{y:2}\n@media (x){.a{z:3}}",
                &["a".to_owned()]
            ),
            ".a{color:red}\n.b .a:hover{x:1}\n.a{z:3}"
        );
    }

    #[test]
    fn safe_ids() {
        assert_eq!(safe_id("Menu Item!"), "menu-item");
        assert_eq!(safe_id("--"), "x");
        assert_eq!(safe_id("div.item.row"), "div.item.row");
    }
}
