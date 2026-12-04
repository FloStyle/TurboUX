//! Scene document of a frozen contract (`contractToScene` and `validateScene` of
//! `tux/lib/scene.mjs`), as the route `GET /api/live/<id>/scene/<screen>` uses them.
//!
//! The format is `turboui-scene` version 1 of `src/interchange.js`. The contract is a file on
//! disk, so every value is untrusted: the port follows the JavaScript semantics of the reference
//! (truthiness, `+` on strings, comparisons, `parseFloat`, `Number`) for the values that it reads,
//! and returns an error where the reference throws a `TypeError`.
//!
//! Differences from the reference, on purpose:
//! - An element ID that is not a string, with a visible instance, is an error (the reference
//!   throws for a number and goes on with an array).
//! - A string used as an array or an object (`rect: "abc"`, `states: { s: "x" }`) reads as
//!   `undefined`; the reference indexes its characters.
//! - A name cut at 80 UTF-16 units drops a cut surrogate pair; the reference keeps half of it.
//! - The tree has a depth limit and a node budget ([`MAX_DEPTH`], [`MAX_NODES`]): duplicate
//!   element IDs can multiply a subtree, and the reference has no bound.
//! - `validate_scene` reports a `nodes` value that is not iterable as an error; the reference
//!   throws.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use turboux_core::json::{is_js_space, js_len, js_number_text, js_trim, Json, ObjectMap};

/// Format marker of a scene document.
pub const SCENE_FORMAT: &str = "turboui-scene";
/// Largest count of top frames (`LIMITS.frames` of the reference).
pub const MAX_FRAMES: usize = 100;
/// Largest count of children of one node (`LIMITS.children`).
pub const MAX_CHILDREN: usize = 80;
/// Deepest level of children that `validate_scene` reads (`LIMITS.depth`).
pub const MAX_VALIDATE_DEPTH: usize = 40;
/// Largest count of loss notes (`LIMITS.losses`).
pub const MAX_LOSSES: usize = 100;
/// Longest loss note in UTF-16 units (`LIMITS.loss`).
pub const MAX_LOSS: usize = 1000;
/// Deepest parent chain that [`contract_to_scene`] builds.
pub const MAX_DEPTH: usize = 256;
/// Largest count of nodes that [`contract_to_scene`] builds.
pub const MAX_NODES: usize = 200_000;

/// Options of `contractToScene`: the arguments that `scene()` of `server/live.js` passes.
#[derive(Clone, Debug)]
pub struct SceneOptions<'a> {
    /// Live project ID (`projectId` of the document).
    pub project_id: &'a str,
    /// State to export; `None` or an empty text: the first state of the contract.
    pub state: Option<&'a str>,
    /// Token name to value, in registry order.
    pub tokens: &'a ObjectMap,
    /// Frame name; `None` or an empty text: the contract screen.
    pub title: Option<&'a str>,
    /// Viewport width (design pixels).
    pub width: f64,
    /// Viewport height (design pixels).
    pub height: f64,
    /// Safe area ratio of the viewport.
    pub safe_area: f64,
}

// ---------------------------------------------------------------------------------------------
// JavaScript value rules

fn num(x: f64) -> Json {
    serde_json::Number::from_f64(x).map_or(Json::Null, Json::Number)
}

fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) => false,
        Some(Json::Bool(b)) => *b,
        Some(Json::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Json::String(s)) => !s.is_empty(),
        Some(Json::Array(_) | Json::Object(_)) => true,
    }
}

fn number_text(x: f64) -> String {
    if x.is_nan() {
        "NaN".to_owned()
    } else if x.is_infinite() {
        if x > 0.0 { "Infinity" } else { "-Infinity" }.to_owned()
    } else {
        js_number_text(x)
    }
}

/// `String(v)` of JavaScript. Depth-bounded for nested arrays.
fn js_str(v: Option<&Json>) -> String {
    fn go(v: Option<&Json>, depth: usize) -> String {
        match v {
            None => "undefined".to_owned(),
            Some(Json::Null) => "null".to_owned(),
            Some(Json::Bool(b)) => b.to_string(),
            Some(Json::Number(n)) => number_text(n.as_f64().unwrap_or(f64::NAN)),
            Some(Json::String(s)) => s.to_string(),
            Some(Json::Object(_)) => "[object Object]".to_owned(),
            Some(Json::Array(items)) => {
                if depth > 32 {
                    return String::new();
                }
                items
                    .iter()
                    .map(|x| match x {
                        Json::Null => String::new(),
                        other => go(Some(other), depth + 1),
                    })
                    .collect::<Vec<_>>()
                    .join(",")
            }
        }
    }
    go(v, 0)
}

/// Property read `v[key]`. `Err` where JavaScript throws (`undefined` or `null` base).
fn js_get<'a>(v: Option<&'a Json>, key: &str) -> Result<Option<&'a Json>, String> {
    match v {
        None => Err(format!(
            "Cannot read properties of undefined (reading '{key}')"
        )),
        Some(Json::Null) => Err(format!("Cannot read properties of null (reading '{key}')")),
        Some(Json::Object(m)) => Ok(m.get(key)),
        Some(Json::Array(items)) => Ok(array_index(key).and_then(|i| items.get(i))),
        Some(_) => Ok(None),
    }
}

/// Property read on a value known to be present; a missing key is `undefined`.
fn prop<'a>(v: &'a Json, key: &str) -> Option<&'a Json> {
    js_get(Some(v), key).ok().flatten()
}

fn array_index(key: &str) -> Option<usize> {
    if key.is_empty() || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    if !key.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    key.parse().ok()
}

/// `Number(text)` of JavaScript.
fn js_number(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    for (prefix, radix) in [
        ("0x", 16),
        ("0X", 16),
        ("0o", 8),
        ("0O", 8),
        ("0b", 2),
        ("0B", 2),
    ] {
        if let Some(rest) = t.strip_prefix(prefix) {
            if rest.is_empty() || !rest.chars().all(|c| c.is_digit(radix)) {
                return f64::NAN;
            }
            let mut acc = 0.0f64;
            for c in rest.chars() {
                acc = acc * f64::from(radix) + f64::from(c.to_digit(radix).unwrap_or(0));
            }
            return acc;
        }
    }
    match decimal_prefix(t) {
        Some(n) if n == t.len() => t.parse().unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

/// Length of the longest prefix that is a decimal literal (`[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?`).
fn decimal_prefix(t: &str) -> Option<usize> {
    let b = t.as_bytes();
    let mut i = 0;
    if matches!(b.first(), Some(b'+' | b'-')) {
        i = 1;
    }
    let int_start = i;
    while b.get(i).is_some_and(u8::is_ascii_digit) {
        i += 1;
    }
    let int_digits = i - int_start;
    let mut frac_digits = 0;
    if b.get(i) == Some(&b'.') {
        let mut j = i + 1;
        while b.get(j).is_some_and(u8::is_ascii_digit) {
            j += 1;
        }
        frac_digits = j - i - 1;
        if int_digits > 0 || frac_digits > 0 {
            i = j;
        }
    }
    if int_digits == 0 && frac_digits == 0 {
        return None;
    }
    if matches!(b.get(i), Some(b'e' | b'E')) {
        let mut j = i + 1;
        if matches!(b.get(j), Some(b'+' | b'-')) {
            j += 1;
        }
        let exp_start = j;
        while b.get(j).is_some_and(u8::is_ascii_digit) {
            j += 1;
        }
        if j > exp_start {
            i = j;
        }
    }
    Some(i)
}

/// `parseFloat(text)` of JavaScript.
fn js_parse_float(s: &str) -> f64 {
    let t = s.trim_start_matches(is_js_space);
    for (lit, v) in [
        ("Infinity", f64::INFINITY),
        ("+Infinity", f64::INFINITY),
        ("-Infinity", f64::NEG_INFINITY),
    ] {
        if t.starts_with(lit) {
            return v;
        }
    }
    match decimal_prefix(t) {
        Some(n) => t.get(..n).and_then(|p| p.parse().ok()).unwrap_or(f64::NAN),
        None => f64::NAN,
    }
}

/// `Number(v)` of JavaScript for a JSON value.
fn to_number(v: Option<&Json>) -> f64 {
    match v {
        None | Some(Json::Object(_)) => f64::NAN,
        Some(Json::Null) => 0.0,
        Some(Json::Bool(b)) => f64::from(u8::from(*b)),
        Some(Json::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Json::String(s)) => js_number(s),
        Some(other @ Json::Array(_)) => js_number(&js_str(Some(other))),
    }
}

/// A primitive after `ToPrimitive`: the operand of `+` and of the comparisons.
#[derive(Clone, Debug)]
enum Prim {
    Num(f64),
    Str(String),
}

impl Prim {
    fn of(v: Option<&Json>) -> Prim {
        match v {
            Some(Json::String(s)) => Prim::Str(s.to_string()),
            Some(a @ (Json::Array(_) | Json::Object(_))) => Prim::Str(js_str(Some(a))),
            other => Prim::Num(to_number(other)),
        }
    }
    fn num(&self) -> f64 {
        match self {
            Prim::Num(n) => *n,
            Prim::Str(s) => js_number(s),
        }
    }
    fn text(&self) -> String {
        match self {
            Prim::Num(n) => number_text(*n),
            Prim::Str(s) => s.clone(),
        }
    }
}

fn add(a: &Prim, b: &Prim) -> Prim {
    match (a, b) {
        (Prim::Num(x), Prim::Num(y)) => Prim::Num(x + y),
        _ => Prim::Str(a.text() + &b.text()),
    }
}

/// `a <= b` of JavaScript.
fn le(a: &Prim, b: &Prim) -> bool {
    match (a, b) {
        (Prim::Str(x), Prim::Str(y)) => x.encode_utf16().cmp(y.encode_utf16()).is_le(),
        _ => a.num() <= b.num(),
    }
}

fn ge(a: &Prim, b: &Prim) -> bool {
    le(b, a)
}

fn rect_part(r: &Json, i: usize) -> Prim {
    Prim::of(prop(r, &i.to_string()))
}

// ---------------------------------------------------------------------------------------------
// Colors and appearance

fn hex2(n: f64) -> String {
    let r = (n + 0.5).floor();
    // Math.max / Math.min of JavaScript propagate NaN.
    let c = if r.is_nan() { r } else { r.clamp(0.0, 255.0) };
    if c.is_nan() {
        return "NaN".to_owned();
    }
    // The clamp above keeps the value in 0..=255.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let byte = c as u8;
    format!("{byte:02x}")
}

fn is_sep(c: char) -> bool {
    c == ',' || is_js_space(c)
}

/// Matches `^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$`.
fn match_rgb(s: &str) -> Option<([&str; 3], Option<&str>)> {
    let rest = s.strip_prefix("rgba(").or_else(|| s.strip_prefix("rgb("))?;
    let num_run = |t: &str| {
        t.find(|c: char| !(c.is_ascii_digit() || c == '.'))
            .unwrap_or(t.len())
    };
    let mut t = rest.trim_start_matches(is_js_space);
    let mut groups = [""; 3];
    for (i, g) in groups.iter_mut().enumerate() {
        if i > 0 {
            let n = t.len() - t.trim_start_matches(is_sep).len();
            if n == 0 {
                return None;
            }
            t = t.get(n..)?;
        }
        let n = num_run(t);
        if n == 0 {
            return None;
        }
        *g = t.get(..n)?;
        t = t.get(n..)?;
    }
    let close = |u: &str| u.trim_start_matches(is_js_space) == ")";
    let after_sep = t.trim_start_matches(|c: char| is_sep(c) || c == '/');
    if after_sep.len() < t.len() {
        let n = num_run(after_sep);
        if n > 0 {
            let mut end = n;
            if after_sep.get(n..).is_some_and(|x| x.starts_with('%')) {
                end += 1;
            }
            if let (Some(alpha), Some(tail)) = (after_sep.get(..end), after_sep.get(end..)) {
                if close(tail) {
                    return Some((groups, Some(alpha)));
                }
            }
        }
    }
    if close(t) {
        Some((groups, None))
    } else {
        None
    }
}

fn is_hex6(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s.bytes().skip(1).all(|c| c.is_ascii_hexdigit())
}

/// `cssColorToHex`: `rgb()` / `rgba()` to `#rrggbb` (alpha dropped), `None` for a transparent
/// color or an unknown form. `Err` where the reference throws (a non-text hex value).
fn css_color_to_hex(v: Option<&Json>) -> Result<Option<String>, String> {
    let raw = if truthy(v) { js_str(v) } else { String::new() };
    if let Some((g, alpha)) = match_rgb(js_trim(&raw)) {
        if alpha.is_some_and(|a| js_parse_float(a) == 0.0) {
            return Ok(None);
        }
        return Ok(Some(format!(
            "#{}{}{}",
            hex2(js_number(g[0])),
            hex2(js_number(g[1])),
            hex2(js_number(g[2]))
        )));
    }
    if !is_hex6(&raw) {
        return Ok(None);
    }
    match v {
        Some(Json::String(s)) => Ok(Some(s.to_lowercase())),
        _ => Err("v.toLowerCase is not a function".to_owned()),
    }
}

fn px(v: Option<&Json>) -> Option<f64> {
    let n = js_parse_float(&js_str(v));
    n.is_finite().then_some(n)
}

fn appearance(style: &Json) -> Result<ObjectMap, String> {
    let mut a = ObjectMap::new();
    if let Some(fill) = css_color_to_hex(prop(style, "backgroundColor"))? {
        a.insert("fill".into(), fill.into());
    }
    if let Some(ink) = css_color_to_hex(prop(style, "color"))? {
        a.insert("ink".into(), ink.into());
    }
    if let Some(fs) = px(prop(style, "fontSize")) {
        a.insert("fontSize".into(), num(fs));
    }
    if let Some(r) = px(prop(style, "borderRadius")) {
        if r != 0.0 {
            a.insert("radius".into(), num(r));
        }
    }
    let family = prop(style, "fontFamily");
    if truthy(family) {
        a.insert("fontFamily".into(), family.cloned().unwrap_or_default());
    }
    if let Some(op) = prop(style, "opacity") {
        let n = to_number(Some(op));
        // NaN !== 1 in JavaScript: a broken opacity is written, as null.
        if n.to_bits() != 1.0f64.to_bits() {
            a.insert("opacity".into(), num(n));
        }
    }
    Ok(a)
}

fn type_of(component: &Json) -> &'static str {
    let c = if truthy(Some(component)) {
        js_str(Some(component))
    } else {
        String::new()
    };
    if c.starts_with("button") {
        "button"
    } else if c.starts_with("toggle") {
        "toggle"
    } else if c.starts_with("slider") {
        "slider"
    } else if c.starts_with("image") || c.starts_with("icon") || c.starts_with("glyph") {
        "image"
    } else if c.starts_with("text") {
        "text"
    } else {
        "card"
    }
}

// ---------------------------------------------------------------------------------------------
// Contract to scene

struct Instance<'a> {
    nid: String,
    id: String,
    component: Json,
    rect: &'a Json,
    text: Json,
    style: Json,
}

fn contains(o: &Json, i: &Json) -> bool {
    let (o0, o1, o2, o3) = (
        rect_part(o, 0),
        rect_part(o, 1),
        rect_part(o, 2),
        rect_part(o, 3),
    );
    let (i0, i1, i2, i3) = (
        rect_part(i, 0),
        rect_part(i, 1),
        rect_part(i, 2),
        rect_part(i, 3),
    );
    let half = Prim::Num(0.5);
    le(&o0, &add(&i0, &half))
        && le(&o1, &add(&i1, &half))
        && ge(&add(&o0, &o2), &Prim::Num(add(&i0, &i2).num() - 0.5))
        && ge(&add(&o1, &o3), &Prim::Num(add(&i1, &i3).num() - 0.5))
}

fn center(r: &Json) -> (Prim, Prim) {
    (
        add(&rect_part(r, 0), &Prim::Num(rect_part(r, 2).num() / 2.0)),
        add(&rect_part(r, 1), &Prim::Num(rect_part(r, 3).num() / 2.0)),
    )
}

fn inside(o: &Json, p: &(Prim, Prim)) -> bool {
    let (o0, o1, o2, o3) = (
        rect_part(o, 0),
        rect_part(o, 1),
        rect_part(o, 2),
        rect_part(o, 3),
    );
    ge(&p.0, &o0) && ge(&p.1, &o1) && le(&p.0, &add(&o0, &o2)) && le(&p.1, &add(&o1, &o3))
}

fn area(r: &Json) -> f64 {
    rect_part(r, 2).num() * rect_part(r, 3).num()
}

/// The text of a name: the first 80 UTF-16 units of a text, or the first 80 entries of a list.
fn slice80(v: &Json) -> Result<Json, String> {
    match v {
        Json::String(s) => {
            let mut units = 0;
            let mut out = String::new();
            for c in s.chars() {
                units += c.len_utf16();
                if units > 80 {
                    break;
                }
                out.push(c);
            }
            Ok(out.into())
        }
        Json::Array(items) => Ok(Json::Array(items.iter().take(80).cloned().collect())),
        _ => Err("x.text.slice is not a function".to_owned()),
    }
}

/// `contractInstances`: the visible instances of one state.
fn instances<'a>(contract: &'a Json, state_key: &str) -> Result<Vec<Instance<'a>>, String> {
    let mut out = Vec::new();
    let elements = js_get(Some(contract), "elements")?;
    let list: &[Json] = match elements {
        Some(Json::Array(items)) => items,
        Some(Json::String(_)) => &[],
        e if !truthy(e) => &[],
        _ => return Err("contract.elements is not iterable".to_owned()),
    };
    for e in list {
        let states = js_get(Some(e), "states")?;
        let per_state = if truthy(states) {
            states.and_then(|s| prop(s, state_key))
        } else {
            None
        };
        let entries: &[Json] = match per_state {
            Some(Json::Array(items)) => items,
            v if !truthy(v) => &[],
            _ => return Err("list.forEach is not a function".to_owned()),
        };
        let id_value = prop(e, "id");
        let repeated = js_str(id_value).contains("[*]");
        for (n, x) in entries.iter().enumerate() {
            let visible = js_get(Some(x), "visible")?;
            let rect = prop(x, "rect");
            let (true, true, Some(rect)) = (truthy(visible), truthy(rect), rect) else {
                continue;
            };
            let Some(Json::String(id)) = id_value else {
                return Err("s.lastIndexOf is not a function".to_owned());
            };
            let component = prop(e, "component");
            let text = prop(x, "text");
            let style = prop(x, "style");
            out.push(Instance {
                nid: if repeated {
                    format!("{id}#{n}")
                } else {
                    id.to_string()
                },
                id: id.to_string(),
                component: if truthy(component) {
                    component.cloned().unwrap_or_default()
                } else {
                    Json::Null
                },
                rect,
                text: if truthy(text) {
                    text.cloned().unwrap_or_default()
                } else {
                    Json::from("")
                },
                style: if truthy(style) {
                    style.cloned().unwrap_or_default()
                } else {
                    Json::Object(ObjectMap::new())
                },
            });
        }
    }
    Ok(out)
}

/// The IDs of the parents of an ID, nearest first: each prefix before a `.` that has an instance.
fn parent_defs<'s>(id: &'s str, def_ids: &HashSet<&str>) -> Vec<&'s str> {
    let mut out = Vec::new();
    let mut s = id;
    while let Some(i) = s.rfind('.') {
        s = s.get(..i).unwrap_or("");
        if def_ids.contains(s) {
            out.push(s);
        }
    }
    out
}

struct Builder<'a> {
    kids: HashMap<Option<&'a str>, Vec<&'a Instance<'a>>>,
    screen: Option<&'a Json>,
    overflow: u64,
    built: usize,
}

impl<'a> Builder<'a> {
    fn node(&mut self, x: &'a Instance<'a>, depth: usize) -> Result<Json, String> {
        let ch = self.build(Some(&x.nid), depth + 1)?;
        let mut n = ObjectMap::new();
        n.insert("id".into(), x.nid.as_str().into());
        let kind = if ch.is_empty() {
            type_of(&x.component)
        } else {
            "group"
        };
        n.insert("type".into(), kind.into());
        let name = if truthy(Some(&x.text)) {
            slice80(&x.text)?
        } else {
            x.id.as_str().into()
        };
        n.insert("name".into(), name);
        let mut b = ObjectMap::new();
        for (i, k) in ["x", "y", "width", "height"].into_iter().enumerate() {
            if let Some(v) = prop(x.rect, &i.to_string()) {
                b.insert(k.into(), v.clone());
            }
        }
        n.insert("box".into(), Json::Object(b));
        n.insert("appearance".into(), Json::Object(appearance(&x.style)?));
        n.insert("preset".into(), x.component.clone());
        n.insert("children".into(), Json::Array(ch));
        Ok(Json::Object(n))
    }

    // A level holds at most MAX_CHILDREN nodes: the rest goes into derived groups.
    fn build(&mut self, pid: Option<&'a str>, depth: usize) -> Result<Vec<Json>, String> {
        if depth > MAX_DEPTH {
            return Err(format!(
                "the element tree is deeper than {MAX_DEPTH} levels"
            ));
        }
        let members: Vec<&'a Instance<'a>> = self.kids.get(&pid).cloned().unwrap_or_default();
        self.built += members.len();
        if self.built > MAX_NODES {
            return Err(format!("the scene would have more than {MAX_NODES} nodes"));
        }
        let mut list = Vec::with_capacity(members.len());
        for x in members {
            list.push(self.node(x, depth)?);
        }
        if list.len() <= MAX_CHILDREN {
            return Ok(list);
        }
        self.overflow += 1;
        let total = list.len();
        let head = match pid {
            Some(p) if !p.is_empty() => p.to_owned(),
            _ => js_str(self.screen),
        };
        let mut out: Vec<Json> = Vec::new();
        for part in list.chunks(MAX_CHILDREN - 1) {
            let field = |n: &Json, k: &str| Prim::of(n.get("box").and_then(|b| b.get(k)));
            let fold = |f: &dyn Fn(&Json) -> f64, min: bool| -> f64 {
                part.iter().map(f).fold(
                    if min {
                        f64::INFINITY
                    } else {
                        f64::NEG_INFINITY
                    },
                    |acc, v| {
                        if acc.is_nan() || v.is_nan() {
                            f64::NAN
                        } else if min {
                            acc.min(v)
                        } else {
                            acc.max(v)
                        }
                    },
                )
            };
            let x0 = fold(&|n| field(n, "x").num(), true);
            let y0 = fold(&|n| field(n, "y").num(), true);
            let x1 = fold(&|n| add(&field(n, "x"), &field(n, "width")).num(), false);
            let y1 = fold(&|n| add(&field(n, "y"), &field(n, "height")).num(), false);
            let k = out.len() + 1;
            let mut g = ObjectMap::new();
            g.insert("id".into(), format!("{head}~part{k}").into());
            g.insert("type".into(), "group".into());
            g.insert("name".into(), format!("part {k}").into());
            let mut b = ObjectMap::new();
            b.insert("x".into(), num(x0));
            b.insert("y".into(), num(y0));
            b.insert("width".into(), num(x1 - x0));
            b.insert("height".into(), num(y1 - y0));
            g.insert("box".into(), Json::Object(b));
            g.insert("children".into(), Json::Array(part.to_vec()));
            out.push(Json::Object(g));
        }
        if out.len() > MAX_CHILDREN {
            let at = pid.filter(|p| !p.is_empty()).unwrap_or("the frame");
            return Err(format!("too many nodes under {at} ({total})"));
        }
        Ok(out)
    }
}

/// The state to export: the given state, else the ID of the first contract state.
fn pick_state<'a>(states: &'a [Json], opts: &'a SceneOptions<'_>) -> Result<Cow<'a, Json>, String> {
    let given = opts.state.filter(|s| !s.is_empty());
    let sid: Option<Cow<'a, Json>> = match given {
        Some(s) => Some(Cow::Owned(Json::from(s))),
        None => match states.first() {
            Some(first) if truthy(Some(first)) => prop(first, "id").map(Cow::Borrowed),
            _ => None,
        },
    };
    let fail = || -> Result<Cow<'a, Json>, String> {
        let mut ids = Vec::with_capacity(states.len());
        for s in states {
            ids.push(match js_get(Some(s), "id")? {
                None | Some(Json::Null) => String::new(),
                v => js_str(v),
            });
        }
        let shown = opts.state.map_or_else(|| "null".to_owned(), str::to_owned);
        Err(format!(
            "state \"{shown}\" is not in the contract (states: {})",
            ids.join(", ")
        ))
    };
    let Some(sid) = sid.filter(|s| truthy(Some(s))) else {
        return fail();
    };
    for s in states {
        if js_get(Some(s), "id")? == Some(sid.as_ref()) {
            return Ok(sid);
        }
    }
    fail()
}

/// `contractToScene`: the scene document of one state of a frozen contract.
///
/// The document is a frame with the visible element instances of the state as a tree (a child
/// sits under the smallest instance of its nearest ID prefix that holds it). `Err(message)` where
/// the reference throws: an unknown state, a contract of the wrong shape, more than 80 x 79
/// nodes on one level, and the bounds [`MAX_DEPTH`] and [`MAX_NODES`] of this port. No date and
/// no random value: the output depends on the inputs only.
pub fn contract_to_scene(contract: &Json, opts: &SceneOptions<'_>) -> Result<Json, String> {
    let states: &[Json] = match js_get(Some(contract), "states")? {
        Some(Json::Array(items)) => items,
        None => return Err("Cannot read properties of undefined (reading '0')".to_owned()),
        Some(_) => return Err("contract.states.map is not a function".to_owned()),
    };
    let sid = pick_state(states, opts)?;
    let state_key = js_str(Some(sid.as_ref()));
    let inst = instances(contract, &state_key)?;
    let def_ids: HashSet<&str> = inst.iter().map(|x| x.id.as_str()).collect();
    let mut by_def: HashMap<&str, Vec<&Instance<'_>>> = HashMap::new();
    for x in &inst {
        by_def.entry(x.id.as_str()).or_default().push(x);
    }
    let mut parent_of: HashMap<&str, &str> = HashMap::new();
    for x in &inst {
        for pid in parent_defs(&x.id, &def_ids) {
            let c = center(x.rect);
            let mut cands: Vec<&Instance<'_>> = by_def
                .get(pid)
                .map(|list| {
                    list.iter()
                        .copied()
                        .filter(|p| contains(p.rect, x.rect) || inside(p.rect, &c))
                        .collect()
                })
                .unwrap_or_default();
            if let Some(best) = {
                cands.sort_by(|a, b| {
                    area(a.rect)
                        .partial_cmp(&area(b.rect))
                        .unwrap_or(std::cmp::Ordering::Equal)
                });
                cands.first()
            } {
                parent_of.insert(x.nid.as_str(), best.nid.as_str());
                break;
            }
        }
    }
    let mut kids: HashMap<Option<&str>, Vec<&Instance<'_>>> = HashMap::new();
    kids.insert(None, Vec::new());
    for x in &inst {
        let p = parent_of.get(x.nid.as_str()).copied();
        kids.entry(p).or_default().push(x);
    }
    let screen = prop(contract, "screen");
    let mut builder = Builder {
        kids,
        screen,
        overflow: 0,
        built: 0,
    };
    let children = builder.build(None, 0)?;
    Ok(document(
        contract,
        opts,
        sid.into_owned(),
        &state_key,
        children,
        builder.overflow,
    ))
}

/// The document around the frame children (`return { format, ... }` of the reference).
fn document(
    contract: &Json,
    opts: &SceneOptions<'_>,
    sid: Json,
    state_key: &str,
    children: Vec<Json>,
    overflow: u64,
) -> Json {
    let screen = prop(contract, "screen");
    let revision = prop(contract, "revision");
    let mut losses: Vec<Json> = vec![
        format!(
            "Measured contract {} revision {}, state {state_key}. Geometry is in artboard (design) pixels.",
            js_str(screen),
            js_str(revision)
        )
        .into(),
        "Live screen elements have no TurboUX control type: the type is derived from the component name.".into(),
        "Pictures, fonts, gradients, shadows and animations are not embedded. Only solid colors, font size and radius are carried.".into(),
        "Hidden elements and element IDs with no instance in this state are left out.".into(),
    ];
    if overflow > 0 {
        losses.push(
            format!(
                "{overflow} level(s) had more than {MAX_CHILDREN} nodes: they are split into derived groups named \"~part<n>\".",
            )
            .into(),
        );
    }
    let mut viewport = ObjectMap::new();
    viewport.insert("width".into(), num(opts.width));
    viewport.insert("height".into(), num(opts.height));
    viewport.insert("safeArea".into(), num(opts.safe_area));
    let mut frame = ObjectMap::new();
    if let Some(s) = screen {
        frame.insert("id".into(), s.clone());
    }
    frame.insert("type".into(), "frame".into());
    match opts.title.filter(|t| !t.is_empty()) {
        Some(t) => {
            frame.insert("name".into(), t.into());
        }
        None => {
            if let Some(s) = screen {
                frame.insert("name".into(), s.clone());
            }
        }
    }
    frame.insert("grid".into(), Json::Null);
    frame.insert("children".into(), Json::Array(children));
    let source_of = prop(contract, "source");
    let sha = if truthy(source_of) {
        source_of.and_then(|s| prop(s, "sha256"))
    } else {
        None
    };
    let mut source = ObjectMap::new();
    source.insert("kind".into(), "contract".into());
    if let Some(s) = screen {
        source.insert("screen".into(), s.clone());
    }
    if let Some(r) = revision {
        source.insert("revision".into(), r.clone());
    }
    source.insert("state".into(), sid);
    if let Some(d) = prop(contract, "date") {
        source.insert("date".into(), d.clone());
    }
    source.insert(
        "sha256".into(),
        if truthy(sha) {
            sha.cloned().unwrap_or_default()
        } else {
            Json::Null
        },
    );
    let mut doc = ObjectMap::new();
    doc.insert("format".into(), SCENE_FORMAT.into());
    doc.insert("version".into(), 1u64.into());
    doc.insert("coordinateSpace".into(), "artboard".into());
    doc.insert("projectId".into(), opts.project_id.into());
    if let Some(r) = revision {
        doc.insert("baseRevision".into(), r.clone());
    }
    doc.insert("viewport".into(), Json::Object(viewport));
    doc.insert("tokens".into(), Json::Object(opts.tokens.clone()));
    doc.insert("gridPresets".into(), Json::Array(Vec::new()));
    doc.insert("nodes".into(), Json::Array(vec![Json::Object(frame)]));
    doc.insert("losses".into(), Json::Array(losses));
    doc.insert("source".into(), Json::Object(source));
    Json::Object(doc)
}

// ---------------------------------------------------------------------------------------------
// Validation

/// `validateScene`: the structural checks of `importScene` of `src/interchange.js` (format,
/// version, coordinate space, frame, child, depth and loss limits, unique IDs, finite boxes).
/// Returns the list of problems; an empty list means valid. Never fails.
pub fn validate_scene(doc: &Json) -> Vec<String> {
    let format_ok = doc.get("format").and_then(Json::as_str) == Some(SCENE_FORMAT)
        && doc.get("version").and_then(Json::as_f64) == Some(1.0);
    if !format_ok {
        return vec!["format must be turboui-scene version 1".to_owned()];
    }
    let mut errs = Vec::new();
    if let Some(space) = doc.get("coordinateSpace") {
        if space.as_str() != Some("artboard") {
            errs.push("coordinateSpace must be artboard".to_owned());
        }
    }
    let nodes = doc.get("nodes");
    if nodes
        .and_then(Json::as_array)
        .is_none_or(|n| n.len() > MAX_FRAMES)
    {
        errs.push(format!(
            "nodes must be an array of at most {MAX_FRAMES} frames"
        ));
    }
    if let Some(losses) = doc.get("losses") {
        let ok = losses.as_array().is_some_and(|l| {
            l.len() <= MAX_LOSSES
                && l.iter()
                    .all(|x| x.as_str().is_some_and(|s| js_len(s) <= MAX_LOSS))
        });
        if !ok {
            errs.push("losses must be short strings".to_owned());
        }
    }
    let mut seen = Seen::default();
    let frames: Vec<Json> = match nodes {
        Some(Json::Array(items)) => items.clone(),
        // for...of on a text iterates its characters.
        Some(Json::String(s)) => s.chars().map(|c| Json::from(c.to_string())).collect(),
        n if !truthy(n) => Vec::new(),
        _ => {
            errs.push("nodes is not iterable".to_owned());
            Vec::new()
        }
    };
    for f in &frames {
        if !truthy(Some(f)) || prop(f, "type").and_then(Json::as_str) != Some("frame") {
            errs.push("each top node must be a frame".to_owned());
            continue;
        }
        let id = prop(f, "id");
        if !seen.add(id) {
            errs.push(format!("duplicate scene ID {}", js_str(id)));
        }
        visit(prop(f, "children"), 0, &js_str(id), &mut seen, &mut errs);
    }
    errs
}

/// The IDs seen so far, with the `SameValueZero` rule of a JavaScript `Set`: an object or a list
/// equals only itself, so it is never a duplicate here.
#[derive(Default)]
struct Seen(HashSet<String>);

impl Seen {
    /// Adds an ID; false when it was there.
    fn add(&mut self, id: Option<&Json>) -> bool {
        let key = match id {
            None => "u".to_owned(),
            Some(Json::Null) => "n".to_owned(),
            Some(Json::Bool(b)) => format!("b{b}"),
            Some(Json::Number(n)) => format!("#{}", number_text(n.as_f64().unwrap_or(f64::NAN))),
            Some(Json::String(s)) => format!("s{s}"),
            Some(Json::Array(_) | Json::Object(_)) => return true,
        };
        self.0.insert(key)
    }
}

fn visit(items: Option<&Json>, depth: usize, at: &str, seen: &mut Seen, errs: &mut Vec<String>) {
    let list = match items {
        Some(Json::Array(list)) if list.len() <= MAX_CHILDREN && depth <= MAX_VALIDATE_DEPTH => {
            list
        }
        _ => {
            errs.push(format!(
                "{at}: children must be an array of at most {MAX_CHILDREN}, depth {MAX_VALIDATE_DEPTH}"
            ));
            return;
        }
    };
    for it in list {
        let id = if truthy(Some(it)) {
            prop(it, "id")
                .and_then(Json::as_str)
                .filter(|s| !s.is_empty())
        } else {
            None
        };
        let Some(id) = id else {
            errs.push(format!("{at}: a node has no id"));
            continue;
        };
        if !seen.add(Some(&Json::from(id))) {
            errs.push(format!("duplicate scene ID {id}"));
        }
        match prop(it, "box") {
            None | Some(Json::Null) => {}
            Some(b) => {
                let finite = ["x", "y", "width", "height"]
                    .iter()
                    .all(|k| matches!(prop(b, k), Some(Json::Number(_))));
                if !finite {
                    errs.push(format!("{id}: box needs finite x, y, width, height"));
                }
            }
        }
        if let Some(children) = prop(it, "children") {
            visit(Some(children), depth + 1, id, seen, errs);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use turboux_core::json::{parse, to_string, JsonStyle};

    fn tree(text: &str) -> Json {
        parse(text.as_bytes(), 1 << 20, "test").unwrap()
    }

    fn opts<'a>(tokens: &'a ObjectMap, state: Option<&'a str>) -> SceneOptions<'a> {
        SceneOptions {
            project_id: "mini.live",
            state,
            tokens,
            title: None,
            width: 1920.0,
            height: 1080.0,
            safe_area: 0.06,
        }
    }

    // Expected text: JSON.stringify of the reference on the same input.
    #[test]
    fn mini_contract_equals_the_reference() {
        let c = tree(
            r#"{"format":"turboux-contract","version":1,"screen":"shop","revision":1,"date":"2026-12-02T00:00:00Z","states":[{"id":"shop.main","title":"Shop","stateKey":"shop"}],"elements":[{"id":"shop.buy","component":"button","selector":".buy","repeat":1,"states":{}}],"assets":[],"unmapped":{},"lint":{}}"#,
        );
        let tokens = ObjectMap::new();
        let doc = contract_to_scene(&c, &opts(&tokens, None)).unwrap();
        let expected = r#"{"format":"turboui-scene","version":1,"coordinateSpace":"artboard","projectId":"mini.live","baseRevision":1,"viewport":{"width":1920,"height":1080,"safeArea":0.06},"tokens":{},"gridPresets":[],"nodes":[{"id":"shop","type":"frame","name":"shop","grid":null,"children":[]}],"losses":["Measured contract shop revision 1, state shop.main. Geometry is in artboard (design) pixels.","Live screen elements have no TurboUX control type: the type is derived from the component name.","Pictures, fonts, gradients, shadows and animations are not embedded. Only solid colors, font size and radius are carried.","Hidden elements and element IDs with no instance in this state are left out."],"source":{"kind":"contract","screen":"shop","revision":1,"state":"shop.main","date":"2026-12-02T00:00:00Z","sha256":null}}"#;
        assert_eq!(to_string(&doc, JsonStyle::COMPACT), expected);
        assert!(validate_scene(&doc).is_empty());
        let err = contract_to_scene(&c, &opts(&tokens, Some("nope"))).unwrap_err();
        assert_eq!(
            err,
            "state \"nope\" is not in the contract (states: shop.main)"
        );
    }

    #[test]
    fn colors_and_nesting_follow_javascript() {
        let c = tree(
            r##"{"screen":"c","revision":1,"states":[{"id":"s1"}],"elements":[
            {"id":"a","component":"icon","states":{"s1":[{"visible":true,"rect":[0,0,10,10],"text":"","style":{"backgroundColor":"rgb(1 2 3 / 0)","color":"#ABCDEF","opacity":"0.30","fontSize":" 12.5px","borderRadius":"-0px"}}]}},
            {"id":"a.k","component":"text.label","states":{"s1":[{"visible":true,"rect":[1.5,2.5,1,1],"style":{"color":"rgba(1.6, 2, 300, 0.5)","backgroundColor":"rgba(1.2.3, 2, 3)","opacity":"nope"}}]}}]}"##,
        );
        let tokens = ObjectMap::new();
        let doc = contract_to_scene(&c, &opts(&tokens, None)).unwrap();
        let text = to_string(&doc, JsonStyle::COMPACT);
        assert!(text.contains(r##""children":[{"id":"a","type":"group","name":"a","box":{"x":0,"y":0,"width":10,"height":10},"appearance":{"ink":"#abcdef","fontSize":12.5,"opacity":0.3},"preset":"icon","children":[{"id":"a.k","type":"text","name":"a.k","box":{"x":1.5,"y":2.5,"width":1,"height":1},"appearance":{"fill":"#NaN0203","ink":"#0202ff","opacity":null},"preset":"text.label","children":[]}]}]"##), "{text}");
    }

    #[test]
    fn hostile_contracts_give_errors_not_panics() {
        let tokens = ObjectMap::new();
        for bad in [
            "null",
            "5",
            r#"{"screen":"x"}"#,
            r#"{"states":{}}"#,
            r#"{"states":[null]}"#,
            r#"{"states":[]}"#,
            r#"{"states":[{"id":"s"}],"elements":{"a":1}}"#,
            r#"{"states":[{"id":"s"}],"elements":[null]}"#,
            r#"{"states":[{"id":"s"}],"elements":[{"id":"a","states":{"s":"zz"}}]}"#,
            r#"{"states":[{"id":"s"}],"elements":[{"id":5,"states":{"s":[{"visible":true,"rect":[1,1,1,1]}]}}]}"#,
        ] {
            assert!(
                contract_to_scene(&tree(bad), &opts(&tokens, None)).is_err(),
                "{bad}"
            );
        }
        let mut els = Vec::new();
        let mut id = String::from("p0");
        for i in 1..300 {
            els.push(format!(
                r#"{{"id":"{id}","states":{{"s":[{{"visible":true,"rect":[0,0,9,9]}}]}}}}"#
            ));
            id = format!("{id}.p{i}");
        }
        let c = tree(&format!(
            r#"{{"states":[{{"id":"s"}}],"elements":[{}]}}"#,
            els.join(",")
        ));
        assert!(contract_to_scene(&c, &opts(&tokens, None)).is_err());
    }

    #[test]
    fn validation_reports_each_problem() {
        let doc = tree(
            r#"{"format":"turboui-scene","version":1,"coordinateSpace":"screen","nodes":[{"id":"f","type":"frame","children":[{"id":"f"},{"id":""},null,{"id":"b","box":{"x":"1","y":2,"width":3,"height":4}},{"id":"c","children":null}]},{"id":"f","type":"frame","children":[]},{"type":"group"}]}"#,
        );
        assert_eq!(
            validate_scene(&doc),
            vec![
                "coordinateSpace must be artboard",
                "duplicate scene ID f",
                "f: a node has no id",
                "f: a node has no id",
                "b: box needs finite x, y, width, height",
                "c: children must be an array of at most 80, depth 40",
                "duplicate scene ID f",
                "each top node must be a frame",
            ]
        );
        assert_eq!(
            validate_scene(&Json::Null),
            vec!["format must be turboui-scene version 1"]
        );
    }
}
