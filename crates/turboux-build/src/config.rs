//! The parts of the page config (`window.__TUX__`) that come from project files
//! (`liveStates`, `screenTable`, `screenOrder`, `normalizeGrid`, `loadComponents`, `loadTokens`,
//! `loadOverrides` of `tux/commands/build.mjs`).
//!
//! The values are JavaScript values: the reference reads hand-written files with loose
//! JavaScript rules, and the config must be byte-equal to the one of the reference. Where the
//! reference throws on a value (a `for...of` over a number), the build fails with a message.

use std::collections::HashSet;
use std::path::Path;

use turboux_core::json::js_len;
use turboux_core::model::records::{CssProperty, OverrideRecord};
use turboux_core::storage::ProjectPath;
use turboux_core::validate::css::{forbidden_selector, forbidden_value, value_form_ok};
use turboux_core::validate::overrides::{limits, normalize_record, style_text, RecordContext};

use crate::error::{BuildError, BuildResult};
use crate::js::{self, js_slice, same_value_zero, JsObject, JsValue};
use crate::project::{read_json_soft, read_limited, Project, MAX_JSON};
use crate::sanitize::sanitize_template;

/// Collects the warnings of a build.
pub type Warn<'a> = dyn FnMut(String) + 'a;

fn not_iterable(what: &str) -> BuildError {
    BuildError::fail(format!("{what} is not iterable"))
}

/// The items of `for (const x of v)`: an array, the characters of a string, or a failure.
fn iterate(v: &JsValue, what: &str) -> BuildResult<Vec<JsValue>> {
    match v {
        JsValue::Arr(a) => Ok(a.clone()),
        JsValue::Str(s) => Ok(s.encode_utf16().map(|u| JsValue::Units(vec![u])).collect()),
        _ => Err(not_iterable(what)),
    }
}

/// `v.prop` with the `TypeError` of JavaScript on `null` and `undefined`.
fn prop<'a>(v: &'a JsValue, key: &str, what: &str) -> BuildResult<&'a JsValue> {
    match v {
        JsValue::Null | JsValue::Undefined => Err(BuildError::fail(format!(
            "cannot read \"{key}\" of {} in {what}",
            if matches!(v, JsValue::Null) {
                "null"
            } else {
                "undefined"
            }
        ))),
        _ => Ok(v.get(key)),
    }
}

/// States for live entry (`liveStates`): `(list, defaults)`.
pub fn live_states(project: &Project, flow: Option<&JsValue>) -> BuildResult<(JsValue, JsValue)> {
    let states_file = project.named("states", "states.json")?;
    let doc = read_json_soft(&project.path(&states_file)?);
    let empty_defaults = || {
        let mut d = JsObject::new();
        d.push("before", JsValue::Arr(Vec::new()));
        d.push("settleMs", 0.0.into());
        JsValue::Obj(d)
    };
    let Some(doc) = doc.filter(JsValue::truthy) else {
        return Ok((JsValue::Arr(Vec::new()), empty_defaults()));
    };
    let Some(states) = doc.get("states").as_array() else {
        return Ok((JsValue::Arr(Vec::new()), empty_defaults()));
    };
    // screenOf: the first screen that lists a state (string IDs only can be looked up).
    let mut screen_of: Vec<(String, JsValue)> = Vec::new();
    // (flow && flow.screens) || []
    let screens = match flow {
        Some(f) if f.truthy() => f.get("screens").clone(),
        _ => JsValue::Undefined,
    };
    if screens.truthy() {
        for sc in iterate(&screens, "flow.screens")? {
            let list = prop(&sc, "states", "flow.screens")?;
            let list = list.or(&JsValue::Undefined);
            if !list.truthy() {
                continue;
            }
            for id in iterate(list, "flow.screens[].states")? {
                if let Some(s) = id.as_str() {
                    if !screen_of.iter().any(|(k, _)| k == s) {
                        screen_of.push((s.to_owned(), sc.get("id").clone()));
                    }
                }
            }
        }
    }
    let d = doc.get("defaults");
    let mut list = Vec::with_capacity(states.len());
    for s in states {
        let Some(id) = s.get("id").as_str().filter(|_| s.truthy()) else {
            continue;
        };
        let mut o = JsObject::new();
        o.push("id", id.into());
        o.push("title", s.get("title").or(&JsValue::from("")).clone());
        let from_flow = screen_of
            .iter()
            .find(|(k, _)| k == id)
            .map_or(&JsValue::Undefined, |(_, v)| v);
        let screen = from_flow.or(s.get("screen")).or(&JsValue::Null).clone();
        o.push("screen", screen);
        let setup = s.get("setup");
        o.push(
            "setup",
            if setup.as_array().is_some() {
                setup.clone()
            } else {
                JsValue::Arr(Vec::new())
            },
        );
        // Own "before" steps replace defaults.before (the golden runner does the same).
        if s.get("before").as_array().is_some() {
            o.push("before", s.get("before").clone());
        }
        if !matches!(s.get("settleMs"), JsValue::Undefined) {
            o.push("settleMs", s.get("settleMs").clone());
        }
        if s.get("expect").truthy() {
            o.push("expect", s.get("expect").clone());
        }
        list.push(JsValue::Obj(o));
    }
    let mut defaults = JsObject::new();
    let before = d.get("before");
    defaults.push(
        "before",
        if before.as_array().is_some() {
            before.clone()
        } else {
            JsValue::Arr(Vec::new())
        },
    );
    let settle = d.get("settleMs").to_number();
    defaults.push(
        "settleMs",
        JsValue::Num(if settle.is_nan() || settle == 0.0 {
            0.0
        } else {
            settle
        }),
    );
    Ok((JsValue::Arr(list), JsValue::Obj(defaults)))
}

/// A primitive key of a JavaScript `Map` (objects never match a lookup here).
fn map_key(v: &JsValue) -> Option<JsValue> {
    match v {
        JsValue::Arr(_) | JsValue::Obj(_) => None,
        JsValue::Num(n) if *n == 0.0 => Some(JsValue::Num(0.0)),
        other => Some(other.clone()),
    }
}

/// The screen table of the live bridge (`screenTable`): each flow screen with the state keys of
/// its states, read from the `index.json` of a golden folder.
pub fn screen_table(
    flow: Option<&JsValue>,
    golden_dir: Option<&Path>,
    warn: &mut Warn<'_>,
) -> BuildResult<JsValue> {
    let Some(screens) = flow
        .filter(|f| f.truthy())
        .and_then(|f| f.get("screens").as_array())
    else {
        return Ok(JsValue::Arr(Vec::new()));
    };
    let idx = golden_dir.and_then(|g| read_json_soft(&g.join("index.json")));
    let mut key: Vec<(JsValue, String)> = Vec::new();
    match idx
        .as_ref()
        .filter(|i| i.truthy())
        .and_then(|i| i.get("states").as_array())
    {
        Some(states) => {
            for s in states {
                if s.truthy() && s.get("id").truthy() {
                    if let (Some(k), Some(sk)) = (map_key(s.get("id")), s.get("stateKey").as_str())
                    {
                        match key.iter_mut().find(|(x, _)| same_value_zero(x, &k)) {
                            Some(slot) => sk.clone_into(&mut slot.1),
                            None => key.push((k, sk.to_owned())),
                        }
                    }
                }
            }
        }
        None => warn(format!(
            "no golden index.json in {}: the screen table has no state keys",
            golden_dir.map_or_else(|| "(none)".to_owned(), |g| g.display().to_string())
        )),
    }
    let mut rows = Vec::with_capacity(screens.len());
    for sc in screens {
        let sc_states = prop(sc, "states", "flow.screens")?;
        let states: Vec<JsValue> = sc_states
            .as_array()
            .map(<[JsValue]>::to_vec)
            .unwrap_or_default();
        let mut keys: Vec<JsValue> = Vec::new();
        for id in &states {
            let found = map_key(id).and_then(|k| {
                key.iter()
                    .find(|(x, _)| same_value_zero(x, &k))
                    .map(|(_, v)| v.clone())
            });
            if let Some(v) = found.filter(|v| !v.is_empty()) {
                let v = JsValue::Str(v);
                if !keys.iter().any(|k| same_value_zero(k, &v)) {
                    keys.push(v);
                }
            }
        }
        let mut row = JsObject::new();
        row.push("id", sc.get("id").clone());
        row.push("title", sc.get("title").or(sc.get("id")).clone());
        row.push("group", sc.get("group").or(&JsValue::Null).clone());
        let first = states.first().cloned().unwrap_or(JsValue::Undefined);
        row.push(
            "default",
            sc.get("default").or(&first).or(&JsValue::Null).clone(),
        );
        row.push("states", JsValue::Arr(states));
        row.push("keys", JsValue::Arr(keys));
        if let Some(w) = sc.get("when").as_str() {
            if !js::trim(w).is_empty() {
                row.push("when", w.into());
            }
        }
        rows.push(JsValue::Obj(row));
    }
    Ok(JsValue::Arr(rows))
}

/// Evaluation order of the `when` expressions (`screenOrder`): `flow.screenOrder` (screens
/// with a `when`, each once), then the other screens with a `when`, in flow order.
pub fn screen_order(flow: Option<&JsValue>) -> Vec<JsValue> {
    let Some(screens) = flow
        .filter(|f| f.truthy())
        .and_then(|f| f.get("screens").as_array())
    else {
        return Vec::new();
    };
    let with_when: Vec<JsValue> = screens
        .iter()
        .filter(|s| {
            s.truthy()
                && s.get("when")
                    .as_str()
                    .is_some_and(|w| !js::trim(w).is_empty())
        })
        .map(|s| s.get("id").clone())
        .collect();
    let mut given: Vec<JsValue> = Vec::new();
    if let Some(order) = flow.and_then(|f| f.get("screenOrder").as_array()) {
        for (i, id) in order.iter().enumerate() {
            let first = order.iter().position(|x| same_value_zero(x, id)) == Some(i);
            if first && with_when.iter().any(|w| same_value_zero(w, id)) {
                given.push(id.clone());
            }
        }
    }
    let rest: Vec<JsValue> = with_when
        .into_iter()
        .filter(|id| !given.iter().any(|g| same_value_zero(g, id)))
        .collect();
    given.extend(rest);
    given
}

/// A JavaScript primitive in the grid arithmetic of the reference.
#[derive(Clone, Debug)]
enum Prim {
    Num(f64),
    Text(String),
}

impl Prim {
    /// `ToPrimitive`: arrays and objects become their text.
    fn of(v: &JsValue) -> Prim {
        match v {
            JsValue::Str(_) | JsValue::Units(_) | JsValue::Arr(_) | JsValue::Obj(_) => {
                Prim::Text(v.to_js_string())
            }
            other => Prim::Num(other.to_number()),
        }
    }
    fn num(&self) -> f64 {
        match self {
            Prim::Num(n) => *n,
            Prim::Text(s) => js::string_to_number(s),
        }
    }
    fn text(&self) -> String {
        match self {
            Prim::Num(n) => JsValue::Num(*n).to_js_string(),
            Prim::Text(s) => s.clone(),
        }
    }
    /// `a + b`: a text when one side is a text.
    fn add(&self, b: &Prim) -> Prim {
        match (self, b) {
            (Prim::Num(x), Prim::Num(y)) => Prim::Num(x + y),
            _ => Prim::Text(self.text() + &b.text()),
        }
    }
}

/// Largest column count of a grid: a bound for a loop that has none in the reference.
const MAX_GRID_COLUMNS: f64 = 10_000.0;

/// `[...new Set(values)].sort((a, b) => a - b).filter(Number.isFinite)` for the values that
/// stay: finite numbers, each once, in ascending order.
fn finite_set(values: impl IntoIterator<Item = Prim>) -> Vec<f64> {
    let mut seen: Vec<f64> = Vec::new();
    for p in values {
        if let Prim::Num(n) = p {
            let n = if n == 0.0 { 0.0 } else { n };
            if n.is_finite() && !seen.contains(&n) {
                seen.push(n);
            }
        }
    }
    seen.sort_by(f64::total_cmp);
    seen
}

/// `rules/grid.json` -> `{ design, v, h, step, tolerance }`, or `null` when it names no line
/// (`normalizeGrid` and `gridLines`).
///
/// Difference from the reference: more than 10000 columns fail the build (the reference loops
/// without a bound). With values that are not numbers the reference sorts with an inconsistent
/// comparator; here the lines that stay are in ascending order.
// One function in the order of the reference, so a review can compare it step by step.
#[allow(clippy::too_many_lines)]
pub fn normalize_grid(raw: &JsValue) -> BuildResult<JsValue> {
    if !raw.truthy() || !raw.is_object_type() {
        return Ok(JsValue::Null);
    }
    let (v, h): (Vec<f64>, Vec<f64>) =
        if raw.get("vertical").truthy() || raw.get("horizontal").truthy() {
            let vertical = raw.get("vertical");
            let horizontal = raw.get("horizontal");
            // W = (design || [1920, 1080])[0]
            let design = raw.get("design");
            let w = if design.truthy() {
                match design {
                    JsValue::Arr(a) => a.first().map_or(Prim::Num(f64::NAN), Prim::of),
                    JsValue::Str(s) => Prim::of(&js_slice(s, 1)),
                    JsValue::Obj(o) => o.get("0").map_or(Prim::Num(f64::NAN), Prim::of),
                    _ => Prim::Num(f64::NAN),
                }
            } else {
                Prim::Num(1920.0)
            };
            let mut vals: Vec<Prim> = vec![Prim::Num(0.0), w.clone()];
            let extra = vertical.get("extra");
            if extra.truthy() {
                for x in iterate(extra, "rules/grid.json vertical.extra")? {
                    vals.push(Prim::of(&x));
                }
            }
            // const { margin = 0, columns = 0, columnWidth = 0, gutter = 0 } = vertical
            let field = |key: &str| -> (Prim, bool) {
                match vertical.get(key) {
                    JsValue::Undefined => (Prim::Num(0.0), false),
                    x => (Prim::of(x), x.truthy()),
                }
            };
            let (margin, _) = field("margin");
            let (columns, columns_truthy) = field("columns");
            let (cw, _) = field("columnWidth");
            let (gutter, _) = field("gutter");
            if columns_truthy {
                vals.push(margin.clone());
                vals.push(Prim::Num(w.num() - margin.num()));
                let n = columns.num();
                if n > MAX_GRID_COLUMNS {
                    return Err(BuildError::fail(format!(
                        "rules/grid.json: more than {MAX_GRID_COLUMNS} columns"
                    )));
                }
                let step = cw.add(&gutter).num();
                let mut i = 0.0;
                while i < n {
                    let x = margin.add(&Prim::Num(i * step));
                    vals.push(x.add(&cw));
                    vals.push(x);
                    i += 1.0;
                }
            }
            let lines = horizontal.get("lines");
            let hs = if lines.truthy() {
                iterate(lines, "rules/grid.json horizontal.lines")?
                    .iter()
                    .map(Prim::of)
                    .collect()
            } else {
                Vec::new()
            };
            (finite_set(vals), finite_set(hs))
        } else {
            (
                raw.get("v")
                    .as_array()
                    .unwrap_or(&[])
                    .iter()
                    .filter_map(JsValue::finite)
                    .collect(),
                raw.get("h")
                    .as_array()
                    .unwrap_or(&[])
                    .iter()
                    .filter_map(JsValue::finite)
                    .collect(),
            )
        };
    if v.is_empty() && h.is_empty() {
        return Ok(JsValue::Null);
    }
    let pos = |k: &str| raw.get(k).finite().filter(|n| *n > 0.0);
    let step = pos("step").or_else(|| pos("unit")).unwrap_or(8.0);
    let mut o = JsObject::new();
    let design = raw.get("design");
    o.push(
        "design",
        if design.as_array().is_some() {
            design.clone()
        } else {
            JsValue::Null
        },
    );
    o.push("v", JsValue::Arr(v.into_iter().map(JsValue::Num).collect()));
    o.push("h", JsValue::Arr(h.into_iter().map(JsValue::Num).collect()));
    o.push("step", step.into());
    o.push(
        "tolerance",
        raw.get("tolerance").finite().unwrap_or(0.5).into(),
    );
    Ok(JsValue::Obj(o))
}

/// `^[A-Za-z0-9_.:\-]{1,120}$`.
pub fn is_component_id(s: &str) -> bool {
    (1..=120).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b':' | b'-'))
}

/// `^[A-Za-z0-9_.\-]{1,40}$`.
fn is_prop_name(s: &str) -> bool {
    (1..=40).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b'-'))
}

/// The component registry of the config.
#[derive(Clone, Debug, Default)]
pub struct Components {
    /// Every component ID of the registry (for the insert records).
    pub ids: Vec<String>,
    /// The config list: components with a clean template.
    pub list: Vec<JsValue>,
}

/// Reads a template under the components folder: `None` when the name is not a plain relative
/// path inside the folder, or the file is absent.
fn read_template(project: &Project, rel: &str) -> Option<String> {
    // The reference refuses an absolute path, a drive letter and a ".." part.
    let b = rel.as_bytes();
    if b.first().is_some_and(|c| *c == b'/' || *c == b'\\')
        || (b.len() >= 2
            && b.first().is_some_and(u8::is_ascii_alphabetic)
            && b.get(1) == Some(&b':'))
        || rel.split(['/', '\\']).any(|seg| seg == "..")
    {
        return None;
    }
    let clean: Vec<&str> = rel
        .split(['/', '\\'])
        .filter(|seg| !seg.is_empty() && *seg != ".")
        .collect();
    if clean.is_empty() {
        return None;
    }
    let path = ProjectPath::new(&format!("components/{}", clean.join("/"))).ok()?;
    let p = project.path(&path).ok()?;
    if !p.is_file() {
        return None;
    }
    let bytes = read_limited(&p, MAX_JSON as u64).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// `PROJ/components/components.json` for the config (`loadComponents` + `configComponents`).
/// `None` when the file is absent or has no component list.
// One function in the order of the reference, so a review can compare it step by step.
#[allow(clippy::too_many_lines)]
pub fn load_components(project: &Project, warn: &mut Warn<'_>) -> BuildResult<Option<Components>> {
    let f = project.path(&ProjectPath::new("components/components.json")?)?;
    if !f.exists() {
        return Ok(None);
    }
    let raw = read_json_soft(&f);
    let Some(list) = raw
        .as_ref()
        .filter(|r| r.truthy())
        .and_then(|r| r.get("components").as_array())
    else {
        warn("components/components.json is not { components: [...] }: ignored".to_owned());
        return Ok(None);
    };
    let ids: Vec<String> = list
        .iter()
        .filter(|c| c.truthy())
        .filter_map(|c| c.get("id").as_str().map(str::to_owned))
        .collect();
    let mut out = Vec::new();
    let mut bytes = 0usize;
    for c in list {
        let (Some(id), Some(template)) = (c.get("id").as_str(), c.get("template").as_str()) else {
            continue;
        };
        if !c.truthy() || !is_component_id(id) || template.is_empty() {
            continue;
        }
        let Some(html) = read_template(project, template) else {
            warn(format!("component {id}: template {template} not found"));
            continue;
        };
        if js_len(&html) > limits::TEMPLATE {
            warn(format!(
                "component {id}: template larger than {} characters, left out",
                limits::TEMPLATE
            ));
            continue;
        }
        let clean = sanitize_template(&html);
        let starts_with_element = {
            let t = clean.trim_start_matches(js::is_space).as_bytes();
            t.first() == Some(&b'<') && t.get(1).is_some_and(u8::is_ascii_alphabetic)
        };
        if !starts_with_element {
            warn(format!("component {id}: template has no element, left out"));
            continue;
        }
        let len = js_len(&clean);
        if bytes + len > limits::TEMPLATES {
            warn(format!(
                "components: templates over {} characters, the rest left out",
                limits::TEMPLATES
            ));
            break;
        }
        bytes += len;
        let mut props = Vec::new();
        for p in c.get("props").as_array().unwrap_or(&[]) {
            if props.len() >= limits::PROPS {
                break;
            }
            let name = p.get("name");
            let kind = p.get("kind");
            let name_ok = is_prop_name(&name.or(&JsValue::from("")).to_js_string());
            let kind_ok = matches!(kind.as_str(), Some("text" | "image"));
            if !p.truthy() || !name_ok || !kind_ok {
                continue;
            }
            let mut o = JsObject::new();
            o.push("name", name.clone());
            o.push("kind", kind.clone());
            if let Some(sel) = p.get("selector").as_str() {
                if js_len(sel) <= 200 && !forbidden_selector(sel) {
                    o.push("selector", sel.into());
                }
            }
            props.push(JsValue::Obj(o));
        }
        let mut o = JsObject::new();
        o.push("id", id.into());
        o.push(
            "title",
            c.get("title")
                .as_str()
                .map_or_else(|| id.into(), |t| js_slice(t, 200)),
        );
        o.push(
            "pattern",
            c.get("pattern")
                .as_str()
                .map_or(JsValue::Null, |t| js_slice(t, 120)),
        );
        o.push(
            "status",
            if c.get("status").as_str() == Some("candidate") {
                "candidate"
            } else {
                "mapped"
            }
            .into(),
        );
        o.push("template", clean.into());
        o.push("props", JsValue::Arr(props));
        out.push(JsValue::Obj(o));
    }
    Ok(Some(Components { ids, list: out }))
}

/// `PROJ/tokens/tokens.json` for the config (`loadTokens` + `configTokens`): name and value
/// per group. `None` when the file is absent or has no groups.
pub fn load_tokens(project: &Project, warn: &mut Warn<'_>) -> BuildResult<Option<JsValue>> {
    let f = project.path(&ProjectPath::new("tokens/tokens.json")?)?;
    if !f.exists() {
        return Ok(None);
    }
    let raw = read_json_soft(&f).unwrap_or_default();
    let t = config_tokens(&raw);
    if t.is_none() {
        warn("tokens/tokens.json has no groups: ignored".to_owned());
    }
    Ok(t)
}

fn bad_font_family(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    lower.contains("url(")
        || lower.contains("expression")
        || lower.contains("@import")
        || lower.contains("/*")
        || s.chars().any(|c| {
            matches!(c, '<' | '>' | '{' | '}' | ';' | '\\') || (c as u32) < 0x20 || c == '\u{7f}'
        })
}

/// `configTokens`: the token groups of the config, or `None`.
pub fn config_tokens(doc: &JsValue) -> Option<JsValue> {
    let g = doc.get("groups");
    if !doc.truthy() || !g.truthy() || !g.is_object_type() {
        return None;
    }
    let mut out = JsObject::new();
    for group in ["color", "fontSize", "radius", "fontFamily"] {
        let list = g.get(group).as_array().unwrap_or(&[]);
        let form: Option<CssProperty> = match group {
            "color" => Some(CssProperty::Color),
            "fontSize" => Some(CssProperty::FontSize),
            "radius" => Some(CssProperty::BorderRadius),
            _ => None,
        };
        let mut kept: Vec<(f64, &str, &str)> = Vec::new();
        for t in list {
            let (Some(name), Some(value)) = (t.get("name").as_str(), t.get("value").as_str())
            else {
                continue;
            };
            let name_ok = !name.is_empty()
                && js_len(name) <= limits::TOKEN
                && !name
                    .chars()
                    .any(|c| (c as u32) < 0x20 || matches!(c, '\u{7f}' | '<' | '>' | '{' | '}'));
            let bad = if group == "fontFamily" {
                bad_font_family(value)
            } else {
                forbidden_value(value)
            };
            let form_ok = form.is_none_or(|p| value_form_ok(p, js::trim(value)));
            if !t.truthy() || !name_ok || js_len(value) > limits::VALUE || bad || !form_ok {
                continue;
            }
            let uses = t.get("uses").to_number();
            kept.push((if uses.is_nan() { 0.0 } else { uses }, name, value));
        }
        // (b.uses || 0) - (a.uses || 0): a stable sort, most used first; two infinities tie.
        kept.sort_by(|a, b| {
            let d = b.0 - a.0;
            if d.is_nan() || d == 0.0 {
                std::cmp::Ordering::Equal
            } else if d < 0.0 {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            }
        });
        let items: Vec<JsValue> = kept
            .into_iter()
            .take(limits::TOKENS)
            .map(|(_, name, value)| {
                let mut o = JsObject::new();
                o.push("name", name.into());
                o.push("value", js::trim(value).into());
                JsValue::Obj(o)
            })
            .collect();
        out.push(group, JsValue::Arr(items));
    }
    Some(JsValue::Obj(out))
}

/// The overrides of the config: the valid records, and the records for the style text.
#[derive(Clone, Debug, Default)]
pub struct Overrides {
    /// `{ version, revision, records }` as the config shows it.
    pub doc: JsValue,
    /// The valid records.
    pub records: Vec<OverrideRecord>,
}

fn empty_overrides() -> JsValue {
    let mut o = JsObject::new();
    o.push("version", 1.0.into());
    o.push("revision", 0.0.into());
    o.push("records", JsValue::Arr(Vec::new()));
    JsValue::Obj(o)
}

/// `PROJ/overrides.json`, validated (`loadOverrides` + `validateOverrides`). A missing file is
/// an empty list. An invalid record is left out with a warning. `components`: the registry IDs;
/// an insert record of an unknown component is left out. `now` and `nonce`: the date of a record
/// with no valid date and the random part of a new insert ID.
pub fn load_overrides(
    project: &Project,
    warn: &mut Warn<'_>,
    components: &[String],
    now: &str,
    nonce: &str,
) -> BuildResult<Overrides> {
    let f = project.path(&ProjectPath::new("overrides.json")?)?;
    if !f.exists() {
        return Ok(Overrides {
            doc: empty_overrides(),
            records: Vec::new(),
        });
    }
    let Some(raw) = read_json_soft(&f) else {
        warn("overrides.json is not valid JSON: ignored".to_owned());
        return Ok(Overrides {
            doc: empty_overrides(),
            records: Vec::new(),
        });
    };
    let Some(list) = raw.as_object().and(raw.get("records").as_array()) else {
        warn(
            "overrides.json overrides: not { version, revision, records: [] }: record skipped"
                .to_owned(),
        );
        return Ok(Overrides {
            doc: empty_overrides(),
            records: Vec::new(),
        });
    };
    if list.len() > limits::RECORDS {
        warn(format!(
            "overrides.json overrides: more than {} records: record skipped",
            limits::RECORDS
        ));
    }
    let known: HashSet<String> = components.iter().cloned().collect();
    let ctx = RecordContext {
        now,
        nonce,
        components: Some(&known),
    };
    let mut seen: HashSet<String> = HashSet::new();
    let mut records = Vec::new();
    let mut tree = Vec::new();
    for (i, rec) in list.iter().take(limits::RECORDS).enumerate() {
        match normalize_record(&js::to_core(rec), &ctx) {
            Err(errors) => warn(format!(
                "overrides.json records[{i}]: {}: record skipped",
                errors.join("; ")
            )),
            Ok(r) => {
                if !seen.insert(r.id.as_str().to_owned()) {
                    warn(format!(
                        "overrides.json records[{i}]: duplicate id {}: record skipped",
                        r.id
                    ));
                    continue;
                }
                let t = turboux_core::json::to_tree(&r)?;
                tree.push(js::from_core(&t));
                records.push(r);
            }
        }
    }
    let revision = raw
        .get("revision")
        .finite()
        .filter(|n| n.fract() == 0.0)
        .unwrap_or(0.0);
    let mut o = JsObject::new();
    o.push("version", 1.0.into());
    o.push("revision", revision.into());
    o.push("records", JsValue::Arr(tree));
    Ok(Overrides {
        doc: JsValue::Obj(o),
        records,
    })
}

/// The text of `<style id="tux-overrides">` (`styleText`: one cascade layer) with the ID maps
/// of the side data. An element ID takes the selector of the first map entry with that ID and a
/// text selector (`findIdEntry`).
pub fn overrides_css(records: &[OverrideRecord], id_maps: &[JsValue], stage: &str) -> String {
    let selector_of = |id: &str| -> Option<String> {
        for m in id_maps {
            for e in m.get("elements").as_array().unwrap_or(&[]) {
                if e.get("id").as_str() == Some(id) {
                    if let Some(sel) = e.get("selector").as_str() {
                        return Some(sel.to_owned());
                    }
                }
            }
        }
        None
    };
    style_text(records, &selector_of, stage)
}
