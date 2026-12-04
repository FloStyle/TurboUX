//! Screen contract (`contract.mjs` and `screen-spec.mjs` of the reference): build it from a
//! golden set with element IDs, compare two revisions by element ID, write the work pack, and
//! compare a contract with a native layout.
//!
//! A contract is a [`Json`] tree in the key order of the reference writer, so that the file is
//! byte equal to the file of the reference. A revision read back from disk keeps the key order
//! of the file; the diff compares the trees as the reference compares its objects.

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;

use turboux_core::json::{Json, ObjectMap};
use turboux_core::model::capture::{GeomElement, Geometry};

use crate::js::{self, esc_md, fmt_rect, num, round2};
use crate::jsonv::{self, get_list, get_str, int, opt_s, s, truthy, Obj};
use crate::project::{
    ancestor_has_id, element_asset_refs, elements_for_screen, has_classes, provenance_of,
    resolve_asset_ref, visibility, AssetIndex, AssetKind, Golden, IdMapEntry, ProvenanceRule,
};
use crate::Result;

/// Format marker of a contract.
pub const CONTRACT_FORMAT: &str = "turboux-contract";

/// The style keys that a contract keeps, in the order of the reference.
pub const STYLE_KEYS: [&str; 9] = [
    "color",
    "backgroundColor",
    "backgroundImage",
    "fontFamily",
    "fontSize",
    "fontWeight",
    "opacity",
    "borderRadius",
    "visibility",
];

/// The style subset of an element as an object, keys in [`STYLE_KEYS`] order.
pub fn style_object(e: &GeomElement) -> Json {
    let st = &e.style;
    let values: [&Option<String>; 9] = [
        &st.color,
        &st.background_color,
        &st.background_image,
        &st.font_family,
        &st.font_size,
        &st.font_weight,
        &st.opacity,
        &st.border_radius,
        &st.visibility,
    ];
    let mut o = Obj::new();
    for (k, v) in STYLE_KEYS.iter().zip(values) {
        if let Some(v) = v {
            o.put(k, s(v));
        }
    }
    o.build()
}

/// A rectangle as a JSON value (`null` for none).
pub fn rect_json(r: Option<&[f64; 4]>) -> Json {
    r.map_or(Json::Null, |r| {
        Json::Array(r.iter().map(|v| jsonv::num(*v)).collect())
    })
}

/// States of the golden set where the screen map was active at capture time.
pub fn states_of_screen(golden: &Golden, screen: &str) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for id in &golden.ids {
        let g = golden.geom(id)?;
        if g.id_screens
            .as_ref()
            .is_some_and(|l| l.iter().any(|x| x == screen))
        {
            out.push(id.clone());
        }
    }
    Ok(out)
}

/// Inputs of [`build_contract`].
pub struct BuildInput<'a> {
    /// Screen ID.
    pub screen: &'a str,
    /// ID maps of the project, in order.
    pub maps: &'a [IdMapEntry],
    /// The golden set with element IDs.
    pub golden: &'a Golden,
    /// States of the screen, in golden order.
    pub state_ids: &'a [String],
    /// State titles from `states.json`.
    pub state_titles: &'a HashMap<String, String>,
    /// Provenance asset rules.
    pub provenance: &'a [ProvenanceRule],
    /// Asset index of the sources.
    pub asset_index: &'a AssetIndex,
    /// Lint counts per rule, in first-seen order.
    pub lint_counts: &'a [(String, u64)],
    /// Revision of the new contract.
    pub revision: u64,
    /// Freeze date (ISO).
    pub date: &'a str,
    /// Tool name and version.
    pub tool: &'a str,
}

/// One measured instance of an element in one state.
struct Instance {
    n: u32,
    value: Json,
}

/// Builds the version 1 part of a contract (`buildContract`).
///
/// Fails when a geometry file of the set cannot be read.
pub fn build_contract(input: &BuildInput<'_>) -> Result<Json> {
    let defs = elements_for_screen(input.maps, input.screen);
    let mut per_def: HashMap<&str, HashMap<&str, Vec<Instance>>> = defs
        .iter()
        .map(|d| (d.id.as_str(), HashMap::new()))
        .collect();
    let mut states = Vec::with_capacity(input.state_ids.len());
    let mut unmapped: Vec<(Box<str>, Json)> = Vec::with_capacity(input.state_ids.len());
    let mut assets: HashSet<String> = HashSet::new();
    let mut geoms = Vec::with_capacity(input.state_ids.len());
    for sid in input.state_ids {
        geoms.push(input.golden.geom(sid)?);
    }
    for (sid, g) in input.state_ids.iter().zip(&geoms) {
        states.push(
            Obj::new()
                .set("id", s(sid))
                .set(
                    "title",
                    s(input.state_titles.get(sid).map_or("", String::as_str)),
                )
                .set("stateKey", opt_s(g.state_key.as_deref()))
                .build(),
        );
        let vis = visibility(g);
        let anc = ancestor_has_id(g);
        let mut un = 0usize;
        for (i, e) in g.elements.iter().enumerate() {
            let v = vis.get(i).copied().unwrap_or(false);
            if v && e.id.is_none() && !anc.get(i).copied().unwrap_or(false) {
                un += 1;
            }
            if v {
                for r in element_asset_refs(e) {
                    let a = resolve_asset_ref(&r, input.asset_index);
                    if matches!(a.kind, AssetKind::File | AssetKind::Embedded) {
                        assets.insert(a.path);
                    }
                }
            }
            let Some(id) = &e.id else { continue };
            let Some(slot) = per_def.get_mut(id.as_str()) else {
                continue;
            };
            let value = Obj::new()
                .set("rect", rect_json(e.rect.as_ref()))
                .set("text", s(&e.text))
                .set("style", style_object(e))
                .set("visible", Json::Bool(v))
                .build();
            slot.entry(sid.as_str()).or_default().push(Instance {
                n: e.idn.unwrap_or(0),
                value,
            });
        }
        unmapped.push((sid.as_str().into(), int(un)));
    }
    let mut elements = Vec::new();
    let mut absent = Vec::new();
    for d in &defs {
        let mut slot = per_def.remove(d.id.as_str()).unwrap_or_default();
        let mut st: Vec<(Box<str>, Json)> = Vec::new();
        let mut repeat = 0usize;
        for sid in input.state_ids {
            let Some(mut list) = slot.remove(sid.as_str()) else {
                continue;
            };
            if list.is_empty() {
                continue;
            }
            list.sort_by_key(|x| x.n);
            repeat = repeat.max(list.len());
            st.push((
                sid.as_str().into(),
                Json::Array(list.into_iter().map(|x| x.value).collect()),
            ));
        }
        if repeat == 0 {
            absent.push(s(&d.id));
            continue;
        }
        elements.push(
            Obj::new()
                .set("id", s(&d.id))
                .set("component", opt_s(d.component.as_deref()))
                .set("selector", s(&d.selector))
                .set("map", s(&d.map))
                .set("repeat", int(repeat))
                .set("states", Json::Object(st.into_iter().collect()))
                .build(),
        );
    }
    let mut asset_list: Vec<String> = assets.into_iter().collect();
    asset_list.sort_by(|a, b| js::cmp16(a, b));
    let assets_json: Vec<Json> = asset_list
        .iter()
        .map(|path| {
            let rec = provenance_of(path, input.provenance);
            Obj::new()
                .set("path", s(path))
                .set(
                    "provenance",
                    s(rec.map_or("none", |r| r.provenance.as_str())),
                )
                .set(
                    "standsFor",
                    opt_s(rec.and_then(|r| r.stands_for.as_deref())),
                )
                .build()
        })
        .collect();
    let source = input.golden.index.source.as_ref();
    let sha = source
        .and_then(|s| s.sha256.as_ref())
        .and_then(Option::as_deref)
        .filter(|v| !v.is_empty());
    let golden_date = input.golden.index.date.as_deref().filter(|v| !v.is_empty());
    let lint: ObjectMap = input
        .lint_counts
        .iter()
        .map(|(k, v)| (k.as_str().into(), Json::from(*v)))
        .collect();
    Ok(Obj::new()
        .set("format", s(CONTRACT_FORMAT))
        .set("version", Json::from(1u64))
        .set("screen", s(input.screen))
        .set("revision", Json::from(input.revision))
        .set("date", s(input.date))
        .set(
            "source",
            Obj::new()
                .set("sha256", opt_s(sha))
                .set("golden", opt_s(golden_date)),
        )
        .set("tool", s(input.tool))
        .set("states", Json::Array(states))
        .set("elements", Json::Array(elements))
        .set("absent", Json::Array(absent))
        .set("assets", Json::Array(assets_json))
        .set("unmapped", Json::Object(unmapped.into_iter().collect()))
        .set("lint", Json::Object(lint))
        .build())
}

// ---------------------------------------------------------------------------------------------
// Diff

/// One change between two contracts (`diffContracts`).
#[derive(Debug, Clone, PartialEq)]
pub struct Change {
    /// Kind: `state-added`, `moved`, `restyled`, `intent-added`, `token`, ...
    pub kind: &'static str,
    /// Element ID, asset path or intent ID.
    pub id: Option<String>,
    /// State ID.
    pub state: Option<String>,
    /// Instance index.
    pub n: Option<usize>,
    /// Old value.
    pub from: Option<Json>,
    /// New value.
    pub to: Option<Json>,
    /// Style property or spec field.
    pub prop: Option<String>,
    /// Component of an added element.
    pub component: Option<Json>,
}

impl Change {
    fn new(kind: &'static str) -> Self {
        Change {
            kind,
            id: None,
            state: None,
            n: None,
            from: None,
            to: None,
            prop: None,
            component: None,
        }
    }
    fn id(mut self, id: &str) -> Self {
        self.id = Some(id.to_owned());
        self
    }
    fn state(mut self, st: &str) -> Self {
        self.state = Some(st.to_owned());
        self
    }
    fn n(mut self, n: usize) -> Self {
        self.n = Some(n);
        self
    }
    fn with_values(mut self, from: Option<Json>, to: Option<Json>) -> Self {
        self.from = from;
        self.to = to;
        self
    }
    fn prop(mut self, p: &str) -> Self {
        self.prop = Some(p.to_owned());
        self
    }
}

/// `===` of JavaScript on JSON values (`undefined` is `None`): objects and lists are never
/// equal, as two objects of two files are never the same object.
pub fn strict_eq(a: Option<&Json>, b: Option<&Json>) -> bool {
    match (a, b) {
        (None, None) | (Some(Json::Null), Some(Json::Null)) => true,
        (Some(Json::Bool(x)), Some(Json::Bool(y))) => x == y,
        (Some(Json::Number(x)), Some(Json::Number(y))) => x.as_f64() == y.as_f64(),
        (Some(Json::String(x)), Some(Json::String(y))) => x == y,
        _ => false,
    }
}

/// `x || null` of a value.
fn or_null(v: Option<&Json>) -> Json {
    if truthy(v) {
        v.cloned().unwrap_or(Json::Null)
    } else {
        Json::Null
    }
}

/// Ordered index of a list of objects by a string key (a later item wins, the first position
/// stays), as a JavaScript `Map` built from the list.
fn index_by<'a>(list: &'a [Json], key: &str) -> (Vec<String>, HashMap<String, &'a Json>) {
    let mut order = Vec::with_capacity(list.len());
    let mut map = HashMap::with_capacity(list.len());
    for item in list {
        let k = jsonv::js_string(item.get(key));
        if map.insert(k.clone(), item).is_none() {
            order.push(k);
        }
    }
    (order, map)
}

fn same_rect(a: Option<&Json>, b: Option<&Json>, eps: f64) -> bool {
    let present = |v: Option<&Json>| truthy(v);
    match (present(a), present(b)) {
        (false, false) => true,
        (true, true) => {
            let (Some(a), Some(b)) = (a.and_then(Json::as_array), b.and_then(Json::as_array))
            else {
                return false;
            };
            a.iter().enumerate().all(|(i, v)| {
                let x = v.as_f64().unwrap_or(f64::NAN);
                let y = b.get(i).and_then(Json::as_f64).unwrap_or(f64::NAN);
                (x - y).abs() <= eps
            })
        }
        _ => false,
    }
}

fn state_ids(c: &Json) -> Vec<String> {
    let mut seen = HashSet::new();
    get_list(c, "states")
        .iter()
        .map(|x| jsonv::js_string(x.get("id")))
        .filter(|id| seen.insert(id.clone()))
        .collect()
}

/// Change list from contract `a` (old) to contract `b` (new), by element ID and state.
pub fn diff_contracts(a: &Json, b: &Json) -> Vec<Change> {
    const EPS: f64 = 0.01;
    let mut out = Vec::new();
    let sa = state_ids(a);
    let sb = state_ids(b);
    let sa_set: HashSet<&str> = sa.iter().map(String::as_str).collect();
    let sb_set: HashSet<&str> = sb.iter().map(String::as_str).collect();
    for st in &sa {
        if !sb_set.contains(st.as_str()) {
            out.push(Change::new("state-removed").state(st));
        }
    }
    for st in &sb {
        if !sa_set.contains(st.as_str()) {
            out.push(Change::new("state-added").state(st));
        }
    }
    let (ea_order, ea) = index_by(get_list(a, "elements"), "id");
    let (eb_order, eb) = index_by(get_list(b, "elements"), "id");
    for id in &ea_order {
        if !eb.contains_key(id) {
            out.push(Change::new("element-removed").id(id));
        }
    }
    for id in &eb_order {
        if !ea.contains_key(id) {
            let mut c = Change::new("element-added").id(id);
            c.component = eb.get(id).and_then(|e| e.get("component")).cloned();
            out.push(c);
        }
    }
    let empty: Vec<Json> = Vec::new();
    for id in &ea_order {
        let (Some(x), Some(y)) = (ea.get(id), eb.get(id)) else {
            continue;
        };
        for st in &sb {
            if !sa_set.contains(st.as_str()) {
                continue;
            }
            let la = x
                .get("states")
                .and_then(|m| m.get(st))
                .and_then(Json::as_array)
                .unwrap_or(&empty);
            let lb = y
                .get("states")
                .and_then(|m| m.get(st))
                .and_then(Json::as_array)
                .unwrap_or(&empty);
            if la.len() != lb.len() {
                out.push(
                    Change::new("count")
                        .id(id)
                        .state(st)
                        .with_values(Some(int(la.len())), Some(int(lb.len()))),
                );
            }
            for (n, (p, q)) in la.iter().zip(lb.iter()).enumerate() {
                if !strict_eq(p.get("visible"), q.get("visible")) {
                    let kind = if truthy(q.get("visible")) {
                        "shown"
                    } else {
                        "hidden"
                    };
                    out.push(Change::new(kind).id(id).state(st).n(n));
                }
                if !same_rect(p.get("rect"), q.get("rect"), EPS) {
                    out.push(
                        Change::new("moved")
                            .id(id)
                            .state(st)
                            .n(n)
                            .with_values(p.get("rect").cloned(), q.get("rect").cloned()),
                    );
                }
                if !strict_eq(p.get("text"), q.get("text")) {
                    out.push(
                        Change::new("text")
                            .id(id)
                            .state(st)
                            .n(n)
                            .with_values(p.get("text").cloned(), q.get("text").cloned()),
                    );
                }
                let ps = p.get("style").and_then(Json::as_object);
                let qs = q.get("style").and_then(Json::as_object);
                let mut keys: Vec<&str> = Vec::new();
                let mut seen = HashSet::new();
                for k in ps
                    .into_iter()
                    .flat_map(turboux_core::json::OrderedMap::keys)
                    .chain(
                        qs.into_iter()
                            .flat_map(turboux_core::json::OrderedMap::keys),
                    )
                {
                    if seen.insert(k.as_ref()) {
                        keys.push(k);
                    }
                }
                for k in keys {
                    let pv = ps.and_then(|m| m.get(k));
                    let qv = qs.and_then(|m| m.get(k));
                    if !strict_eq(pv, qv) {
                        out.push(
                            Change::new("restyled")
                                .id(id)
                                .state(st)
                                .n(n)
                                .prop(k)
                                .with_values(pv.cloned(), qv.cloned()),
                        );
                    }
                }
            }
        }
    }
    let (aa_order, aa) = index_by(get_list(a, "assets"), "path");
    let (ab_order, ab) = index_by(get_list(b, "assets"), "path");
    for p in &aa_order {
        if !ab.contains_key(p) {
            out.push(Change::new("asset-removed").id(p));
        }
    }
    for p in &ab_order {
        let Some(x) = ab.get(p) else { continue };
        match aa.get(p) {
            None => out.push(
                Change::new("asset-added")
                    .id(p)
                    .with_values(None, x.get("provenance").cloned()),
            ),
            Some(old) => {
                if !strict_eq(old.get("provenance"), x.get("provenance")) {
                    out.push(
                        Change::new("provenance").id(p).with_values(
                            old.get("provenance").cloned(),
                            x.get("provenance").cloned(),
                        ),
                    );
                }
            }
        }
    }
    out.extend(diff_sections(a, b));
    out
}

fn version_of(c: &Json) -> Json {
    let v = c.get("version");
    if truthy(v) {
        v.cloned().unwrap_or(Json::Null)
    } else {
        Json::from(1u64)
    }
}

fn diff_sections(a: &Json, b: &Json) -> Vec<Change> {
    let mut out = Vec::new();
    let (va, vb) = (version_of(a), version_of(b));
    if !strict_eq(Some(&va), Some(&vb)) {
        out.push(Change::new("format").with_values(Some(va), Some(vb)));
    }
    let spec_a = a.get("spec").filter(|v| truthy(Some(v)));
    let spec_b = b.get("spec").filter(|v| truthy(Some(v)));
    let intents = |sp: Option<&Json>| -> Vec<Json> {
        sp.and_then(|x| x.get("intents"))
            .filter(|v| truthy(Some(v)))
            .and_then(Json::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let la = intents(spec_a);
    let lb = intents(spec_b);
    let (ia_order, ia) = index_by(&la, "id");
    let (ib_order, ib) = index_by(&lb, "id");
    for id in &ia_order {
        if !ib.contains_key(id) {
            out.push(Change::new("intent-removed").id(id));
        }
    }
    for id in &ib_order {
        let Some(i) = ib.get(id) else { continue };
        let Some(o) = ia.get(id) else {
            let inputs: Vec<String> = [i.get("pad"), i.get("key")]
                .into_iter()
                .filter(|v| truthy(*v))
                .map(jsonv::js_string)
                .collect();
            let inputs = if inputs.is_empty() {
                "no input".to_owned()
            } else {
                inputs.join(", ")
            };
            let to = format!("{} ({inputs})", jsonv::js_string(i.get("label")));
            out.push(
                Change::new("intent-added")
                    .id(id)
                    .with_values(None, Some(s(&to))),
            );
            continue;
        };
        for k in ["label", "pad", "key"] {
            let (x, y) = (or_null(o.get(k)), or_null(i.get(k)));
            if !strict_eq(Some(&x), Some(&y)) {
                out.push(
                    Change::new("intent-changed")
                        .id(id)
                        .prop(k)
                        .with_values(Some(x), Some(y)),
                );
            }
        }
    }
    for k in ["data", "focus", "dependencies"] {
        let text =
            |sp: Option<&Json>| jsonv::compact(sp.and_then(|x| x.get(k)).unwrap_or(&Json::Null));
        if spec_a.is_some() && spec_b.is_some() && text(spec_a) != text(spec_b) {
            out.push(Change::new("spec").prop(k));
        }
    }
    let ba = a.get("bindings").filter(|v| truthy(Some(v)));
    let bb = b.get("bindings").filter(|v| truthy(Some(v)));
    if let (Some(x), Some(y)) = (ba, bb) {
        if jsonv::compact(x) != jsonv::compact(y) {
            out.push(Change::new("bindings"));
        }
    }
    let tokens = |c: &Json| -> Option<Json> {
        c.get("tokens")
            .filter(|v| truthy(Some(v)))
            .and_then(|t| t.get("elements"))
            .filter(|v| truthy(Some(v)))
            .cloned()
    };
    if let (Some(ta), Some(tb)) = (tokens(a), tokens(b)) {
        if let Some(rows) = tb.as_object() {
            for (id, row) in rows.iter() {
                let Some(row) = row.as_object() else { continue };
                for (prop, v) in row.iter() {
                    let o = ta.get(id).and_then(|r| r.get(prop));
                    let Some(o) = o.filter(|o| truthy(Some(o))) else {
                        continue;
                    };
                    let (x, y) = (or_null(o.get("token")), or_null(v.get("token")));
                    if !strict_eq(Some(&x), Some(&y)) {
                        let name = |t: &Json, val: Option<&Json>| {
                            if truthy(Some(t)) {
                                t.clone()
                            } else {
                                s(&format!("raw {}", jsonv::js_string(val)))
                            }
                        };
                        out.push(Change::new("token").id(id).prop(prop).with_values(
                            Some(name(&x, o.get("value"))),
                            Some(name(&y, v.get("value"))),
                        ));
                    }
                }
            }
        }
    }
    out
}

fn show(v: Option<&Json>) -> String {
    match v {
        Some(Json::Array(_)) => fmt_rect(rect_of(v).as_deref()),
        None | Some(Json::Null) => "-".to_owned(),
        Some(other) => format!("\"{}\"", jsonv::js_string(Some(other))),
    }
}

/// A rectangle of a JSON list: one value per item, `None` for an item that is not a number.
pub fn rect_of(v: Option<&Json>) -> Option<Vec<Option<f64>>> {
    v.and_then(Json::as_array)
        .map(|a| a.iter().map(Json::as_f64).collect())
}

/// Title of each change kind, in the order of the diff page.
const ORDER: [(&str, &str); 20] = [
    ("format", "Contract format changed"),
    ("state-added", "States added"),
    ("state-removed", "States removed"),
    ("element-added", "Elements added"),
    ("element-removed", "Elements removed"),
    ("count", "Instance count changed"),
    ("shown", "Elements shown"),
    ("hidden", "Elements hidden"),
    ("moved", "Elements moved or resized"),
    ("restyled", "Elements restyled"),
    ("text", "Text changed"),
    ("asset-added", "Assets added"),
    ("asset-removed", "Assets removed"),
    ("provenance", "Provenance changed"),
    ("intent-added", "Input intents added"),
    ("intent-removed", "Input intents removed"),
    ("intent-changed", "Input intents changed"),
    ("spec", "Screen spec changed"),
    ("bindings", "Bindings changed"),
    ("token", "Token of a style value changed"),
];

struct Group<'a> {
    c: &'a Change,
    states: Vec<&'a str>,
}

fn short_sha(c: &Json) -> String {
    let v = c.get("source").and_then(|x| x.get("sha256"));
    let text = if truthy(v) {
        jsonv::js_string(v)
    } else {
        "-".to_owned()
    };
    js::head16(&text, 12).to_owned()
}

/// The diff page (`diffMarkdown`). Changes with the same element, kind and values are one line
/// with the list of states.
pub fn diff_markdown(changes: &[Change], a: &Json, b: &Json) -> String {
    let mut lines: Vec<String> = vec![
        format!(
            "# Contract diff: {}, revision {} to {}",
            esc_md(&jsonv::js_string(a.get("screen"))),
            esc_md(&jsonv::js_string(a.get("revision"))),
            esc_md(&jsonv::js_string(b.get("revision")))
        ),
        String::new(),
        format!(
            "From {} (source {}) to {} (source {}).",
            esc_md(&jsonv::js_string(a.get("date"))),
            esc_md(&short_sha(a)),
            esc_md(&jsonv::js_string(b.get("date"))),
            esc_md(&short_sha(b))
        ),
        String::new(),
    ];
    if changes.is_empty() {
        lines.push("No change.".to_owned());
        return lines.join("\n") + "\n";
    }
    let mut groups: Vec<Group<'_>> = Vec::new();
    let mut by_sig: HashMap<String, usize> = HashMap::new();
    for c in changes {
        let opt = |v: &Option<Json>| v.clone().unwrap_or(Json::Null);
        let sig = jsonv::compact(&Json::Array(vec![
            s(c.kind),
            c.id.as_deref().map_or(Json::Null, s),
            c.n.map_or(Json::Null, int),
            c.prop.as_deref().map_or(Json::Null, s),
            opt(&c.from),
            opt(&c.to),
        ]));
        let at = *by_sig.entry(sig).or_insert_with(|| {
            groups.push(Group {
                c,
                states: Vec::new(),
            });
            groups.len() - 1
        });
        if let (Some(st), Some(g)) = (
            c.state.as_deref().filter(|x| !x.is_empty()),
            groups.get_mut(at),
        ) {
            g.states.push(st);
        }
    }
    lines.push(format!(
        "{} change(s) in {} group(s).",
        changes.len(),
        groups.len()
    ));
    lines.push(String::new());
    for (kind, title) in ORDER {
        let list: Vec<&Group<'_>> = groups.iter().filter(|g| g.c.kind == kind).collect();
        if list.is_empty() {
            continue;
        }
        lines.push(format!("## {title}"));
        lines.push(String::new());
        for g in list {
            lines.push(group_line(kind, g));
        }
        lines.push(String::new());
    }
    lines.join("\n") + "\n"
}

fn group_line(kind: &str, g: &Group<'_>) -> String {
    let c = g.c;
    let id = c.id.as_deref().filter(|x| !x.is_empty());
    let idx = match c.n {
        Some(n) if n > 0 || id.is_some_and(|i| i.contains("[*]")) => format!("#{n}"),
        _ => String::new(),
    };
    let who = id.map_or_else(String::new, |i| format!("`{}{idx}`", code(i)));
    let state = c.state.as_deref().filter(|x| !x.is_empty());
    let where_ = if id.is_none() {
        String::new()
    } else if !g.states.is_empty() {
        if g.states.len() > 4 {
            let head: Vec<&str> = g.states.iter().take(4).copied().collect();
            format!(" in {} states ({}, ...)", g.states.len(), head.join(", "))
        } else {
            format!(" in {}", g.states.join(", "))
        }
    } else if let Some(st) = state {
        format!(" {st}")
    } else {
        String::new()
    };
    let from = c.from.as_ref();
    let to = c.to.as_ref();
    let what = match kind {
        "moved" => {
            let delta = match (rect_of(from), rect_of(to)) {
                (Some(f), Some(t)) if truthy(from) && truthy(to) => t
                    .iter()
                    .enumerate()
                    .map(|(i, v)| {
                        let a = v.unwrap_or(f64::NAN);
                        let b = f.get(i).copied().flatten().unwrap_or(f64::NAN);
                        num(round2(a - b))
                    })
                    .collect::<Vec<_>>()
                    .join(", "),
                _ => "-".to_owned(),
            };
            format!(
                ": {} -> {} (delta {delta})",
                fmt_rect(rect_of(from).filter(|_| truthy(from)).as_deref()),
                fmt_rect(rect_of(to).filter(|_| truthy(to)).as_deref())
            )
        }
        "restyled" | "intent-changed" | "token" => format!(
            ": {} {} -> {}",
            esc_md(c.prop.as_deref().unwrap_or("undefined")),
            esc_md(&show(from)),
            esc_md(&show(to))
        ),
        "text" => format!(": {} -> {}", esc_md(&show(from)), esc_md(&show(to))),
        "count" => format!(
            ": {} -> {} instance(s)",
            jsonv::js_string(from),
            jsonv::js_string(to)
        ),
        "provenance" => format!(
            ": {} -> {}",
            esc_md(&jsonv::js_string(from)),
            esc_md(&jsonv::js_string(to))
        ),
        "asset-added" => format!(" ({})", esc_md(&jsonv::js_string(to))),
        "element-added" if truthy(c.component.as_ref()) => {
            format!(" ({})", esc_md(&jsonv::js_string(c.component.as_ref())))
        }
        "format" => format!(
            "version {} -> {} (new sections: Data, Input, Focus, Bindings, Tokens)",
            jsonv::js_string(from),
            jsonv::js_string(to)
        ),
        "intent-added" => format!(": {}", esc_md(&jsonv::js_string(to))),
        "spec" => format!("section {}", c.prop.as_deref().unwrap_or("undefined")),
        "bindings" => "see the Bindings section".to_owned(),
        _ => String::new(),
    };
    let lead = if who.is_empty() {
        state.map_or_else(String::new, |st| format!("`{}`", code(st)))
    } else {
        who
    };
    format!("- {lead}{where_}{what}")
}

/// Text inside a code span: the code span cannot end early (a backtick becomes `'`) and a
/// table cell cannot end (`|` is escaped).
pub fn code(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '`' => out.push('\''),
            '|' => out.push_str("\\|"),
            '\r' | '\n' => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Pack

/// Inputs of [`pack_markdown`] besides the contract.
#[derive(Default)]
pub struct PackInput<'a> {
    /// Lint findings of the states of the screen.
    pub findings: &'a [Json],
    /// Open feedback comments of the elements of the screen.
    pub feedback: &'a [Json],
    /// Count of changes since the previous revision, when there is one.
    pub diff: Option<usize>,
    /// Project title.
    pub project_title: &'a str,
}

fn first_instance<'a>(e: &'a Json, def: Option<&str>) -> (Option<&'a Json>, bool) {
    let states = e.get("states").and_then(Json::as_object);
    let in_def = def.and_then(|d| states.and_then(|m| m.get(d)));
    let list = in_def
        .filter(|v| truthy(Some(v)))
        .or_else(|| states.and_then(|m| m.values().next()));
    let first = list.and_then(Json::as_array).and_then(|l| l.first());
    (first, in_def.is_some_and(|v| truthy(Some(v))))
}

/// `pack.md`: the work order of one frozen revision (`packMarkdown`). ASCII.
#[allow(clippy::too_many_lines)]
pub fn pack_markdown(c: &Json, input: &PackInput<'_>) -> String {
    let states = get_list(c, "states");
    let def = states.first().map(|x| jsonv::js_string(x.get("id")));
    // Identifiers are checked by the tools; escaped here for a contract read from elsewhere.
    let screen = esc_md(&jsonv::js_string(c.get("screen")));
    let revision = c.get("revision").and_then(Json::as_f64).unwrap_or(0.0);
    let mut l: Vec<String> = Vec::with_capacity(64);
    l.push(format!("# Work pack: {screen}, revision {}", num(revision)));
    l.push(String::new());
    l.push("## 1. Scope".to_owned());
    l.push(String::new());
    l.push(format!("- Project: {}.", esc_md(input.project_title)));
    l.push(format!(
        "- Screen: `{screen}`. Revision {}, frozen {}.",
        num(revision),
        esc_md(&jsonv::js_string(c.get("date")))
    ));
    let sha = c.get("source").and_then(|x| x.get("sha256"));
    l.push(format!(
        "- Source: sha256 `{}`. Tool: {}.",
        if truthy(sha) {
            code(&jsonv::js_string(sha))
        } else {
            "-".to_owned()
        },
        esc_md(&jsonv::js_string(c.get("tool")))
    ));
    let diff_file = if revision > 1.0 {
        format!(
            ", `diff.md` (changes since revision {})",
            num(revision - 1.0)
        )
    } else {
        String::new()
    };
    l.push(format!("- Files: `contract.json` (the measured contract), one PNG per state, this pack{diff_file}."));
    l.push("- Rectangles are design pixels `[x, y, width, height]` at 1920 x 1080, relative to the stage.".to_owned());
    l.push("- Done means: each element below has the same rectangle in the game, in each state, within the agreed tolerance.".to_owned());
    l.push(String::new());
    l.push("## 2. States".to_owned());
    l.push(String::new());
    l.push("| State | Title | State key | Picture | Elements with no ID |".to_owned());
    l.push("|---|---|---|---|---|".to_owned());
    let unmapped = c.get("unmapped");
    for st in states {
        let id = jsonv::js_string(st.get("id"));
        let key = match st.get("stateKey") {
            None | Some(Json::Null) => String::new(),
            v => jsonv::js_string(v),
        };
        let un = unmapped
            .and_then(|m| m.get(&id))
            .filter(|v| !v.is_null())
            .map_or_else(|| "-".to_owned(), |v| jsonv::js_string(Some(v)));
        let shown = esc_md(&id);
        l.push(format!(
            "| `{shown}` | {} | `{}` | [{shown}.png]({shown}.png) | {un} |",
            esc_md(&title_text(st.get("title"))),
            esc_md(&key)
        ));
    }
    l.push(String::new());
    if let Some(d) = &def {
        let d = esc_md(d);
        l.push(format!("![{d}]({d}.png)"));
        l.push(String::new());
    }
    l.push(format!(
        "## 3. Elements (rectangle in the default state `{}`)",
        def.as_deref().map_or_else(|| "-".to_owned(), esc_md)
    ));
    l.push(String::new());
    l.push("| ID | Component | Count | Rectangle | Text |".to_owned());
    l.push("|---|---|---|---|---|".to_owned());
    for e in get_list(c, "elements") {
        let (first, in_def) = first_instance(e, def.as_deref());
        let comp = e.get("component");
        let comp = if truthy(comp) {
            jsonv::js_string(comp)
        } else {
            "-".to_owned()
        };
        let rect = first.map_or_else(
            || "-".to_owned(),
            |f| {
                let r = f.get("rect").filter(|v| truthy(Some(v)));
                fmt_rect(rect_of(r).as_deref()) + if in_def { "" } else { " (other state)" }
            },
        );
        let text = first.map_or_else(String::new, |f| {
            esc_md(js::head16(&jsonv::js_string(f.get("text")), 40))
        });
        l.push(format!(
            "| `{}` | {} | {} | {rect} | {text} |",
            code(&jsonv::js_string(e.get("id"))),
            esc_md(&comp),
            esc_md(&jsonv::js_string(e.get("repeat")))
        ));
    }
    l.push(String::new());
    let absent = get_list(c, "absent");
    if !absent.is_empty() {
        let ids: Vec<String> = absent
            .iter()
            .map(|x| format!("`{}`", code(&jsonv::js_string(Some(x)))))
            .collect();
        l.push(format!(
            "IDs of the maps that no state shows: {}.",
            ids.join(", ")
        ));
        l.push(String::new());
    }
    l.push("## 4. Assets and provenance".to_owned());
    l.push(String::new());
    let assets = get_list(c, "assets");
    if assets.is_empty() {
        l.push("No asset file is shown in these states.".to_owned());
        l.push(String::new());
    } else {
        l.push("| Asset | Provenance | Stands for |".to_owned());
        l.push("|---|---|---|".to_owned());
        for a in assets {
            let stands = a.get("standsFor");
            let stands = if truthy(stands) {
                jsonv::js_string(stands)
            } else {
                "-".to_owned()
            };
            l.push(format!(
                "| `{}` | {} | {} |",
                esc_md(&jsonv::js_string(a.get("path"))),
                esc_md(&jsonv::js_string(a.get("provenance"))),
                esc_md(&stands)
            ));
        }
        l.push(String::new());
    }
    l.push("## 5. Open lint findings".to_owned());
    l.push(String::new());
    let counts: Vec<String> = c
        .get("lint")
        .and_then(Json::as_object)
        .map(|m| {
            m.iter()
                .map(|(k, v)| format!("- `{}`: {}", code(k), esc_md(&jsonv::js_string(Some(v)))))
                .collect()
        })
        .unwrap_or_default();
    l.push(if counts.is_empty() {
        "- No finding in these states.".to_owned()
    } else {
        counts.join("\n")
    });
    l.push(String::new());
    for f in input.findings.iter().take(40) {
        let st = f.get("state");
        let st = if truthy(st) {
            format!("`{}` ", code(&jsonv::js_string(st)))
        } else {
            String::new()
        };
        l.push(format!(
            "- {} `{}` {st}{}",
            esc_md(&jsonv::js_string(f.get("severity"))),
            code(&jsonv::js_string(f.get("rule"))),
            esc_md(&jsonv::js_string(f.get("message")))
        ));
    }
    if input.findings.len() > 40 {
        l.push(format!(
            "- ... {} more in the lint report.",
            input.findings.len() - 40
        ));
    }
    l.push(String::new());
    l.push("## 6. Open feedback comments".to_owned());
    l.push(String::new());
    if input.feedback.is_empty() {
        l.push("No open comment on the elements of this screen.".to_owned());
        l.push(String::new());
    } else {
        for x in input.feedback {
            let created = match x.get("createdAt") {
                None | Some(Json::Null) => String::new(),
                v => jsonv::js_string(v),
            };
            l.push(format!(
                "- `{}`: {} ({}, {})",
                code(&jsonv::js_string(x.get("elementId"))),
                esc_md(&title_text(x.get("text"))),
                esc_md(&title_text(x.get("author"))),
                esc_md(js::head16(&created, 10))
            ));
        }
    }
    l.push(String::new());
    let mut n = 7;
    let has = |k: &str| truthy(c.get(k));
    if has("spec") || has("bindings") || has("tokens") {
        n = spec_sections(c, &mut l, n);
    }
    if let Some(count) = input.diff {
        l.push(format!(
            "## {n}. Changes since revision {}",
            num(revision - 1.0)
        ));
        l.push(String::new());
        l.push(format!("See `diff.md`: {count} change(s)."));
        l.push(String::new());
    }
    l.join("\n")
}

/// `escMd(v)` input text: `String(v ?? '')`.
fn title_text(v: Option<&Json>) -> String {
    match v {
        None | Some(Json::Null) => String::new(),
        other => jsonv::js_string(other),
    }
}

fn dash(v: Option<&Json>) -> String {
    match v {
        None | Some(Json::Null) => "-".to_owned(),
        Some(Json::String(t)) if t.is_empty() => "-".to_owned(),
        other => esc_md(&jsonv::js_string(other)),
    }
}

#[allow(clippy::too_many_lines)]
fn spec_sections(c: &Json, l: &mut Vec<String>, mut n: usize) -> usize {
    let empty = Json::Object(ObjectMap::new());
    let sp = c.get("spec").filter(|v| truthy(Some(v))).unwrap_or(&empty);
    l.push(format!("## {n}. Data"));
    n += 1;
    l.push(String::new());
    let data = sp
        .get("data")
        .filter(|v| truthy(Some(v)))
        .and_then(Json::as_array);
    match data.filter(|d| !d.is_empty()) {
        None => {
            l.push("No data field is written in `screen.json`. The screen owner adds each field that the game must give.".to_owned());
            l.push(String::new());
        }
        Some(data) => {
            l.push("| Field | Type | Owner | Read | Event | Note |".to_owned());
            l.push("|---|---|---|---|---|---|".to_owned());
            for d in data {
                l.push(format!(
                    "| `{}` | {} | {} | {} | {} | {} |",
                    esc_md(&jsonv::js_string(d.get("field"))),
                    dash(d.get("type")),
                    dash(d.get("owner")),
                    dash(d.get("read")),
                    dash(d.get("event")),
                    dash(d.get("note"))
                ));
            }
            l.push(String::new());
        }
    }
    l.push(format!("## {n}. Input"));
    n += 1;
    l.push(String::new());
    let intents = sp
        .get("intents")
        .filter(|v| truthy(Some(v)))
        .and_then(Json::as_array);
    match intents.filter(|d| !d.is_empty()) {
        None => {
            l.push("No input intent is measured or written.".to_owned());
            l.push(String::new());
        }
        Some(list) => {
            l.push("Measured intents come from the action bar of each state. Authored intents come from `screen.json`.".to_owned());
            l.push(String::new());
            l.push("| Intent | Label | Gamepad | Keyboard | States | Source |".to_owned());
            l.push("|---|---|---|---|---|---|".to_owned());
            for i in list {
                let sts = i
                    .get("states")
                    .filter(|v| truthy(Some(v)))
                    .and_then(Json::as_array);
                let states = match sts {
                    Some(v) if v.len() > 3 => format!("{} states", v.len()),
                    Some(v) if !v.is_empty() => v
                        .iter()
                        .map(|x| format!("`{}`", code(&jsonv::js_string(Some(x)))))
                        .collect::<Vec<_>>()
                        .join(", "),
                    _ => "-".to_owned(),
                };
                let source = i.get("source");
                let source = if truthy(source) {
                    esc_md(&jsonv::js_string(source))
                } else {
                    "-".to_owned()
                };
                l.push(format!(
                    "| `{}` | {} | {} | {} | {states} | {source} |",
                    esc_md(&jsonv::js_string(i.get("id"))),
                    dash(i.get("label")),
                    dash(i.get("pad")),
                    dash(i.get("key"))
                ));
            }
            l.push(String::new());
        }
    }
    l.push(format!("## {n}. Focus"));
    n += 1;
    l.push(String::new());
    let f = sp
        .get("focus")
        .filter(|v| truthy(Some(v)))
        .unwrap_or(&empty);
    let focus_line = |k: &str| {
        let v = f.get(k);
        if truthy(v) {
            format!("`{}`", esc_md(&jsonv::js_string(v)))
        } else {
            "not written".to_owned()
        }
    };
    l.push(format!("- On open: {}.", focus_line("onOpen")));
    l.push(format!("- After back: {}.", focus_line("afterBack")));
    if truthy(f.get("note")) {
        l.push(format!(
            "- Note: {}",
            esc_md(&jsonv::js_string(f.get("note")))
        ));
    }
    let deps = sp
        .get("dependencies")
        .filter(|v| truthy(Some(v)))
        .and_then(Json::as_array);
    if let Some(deps) = deps.filter(|d| !d.is_empty()) {
        let list: Vec<String> = deps
            .iter()
            .map(|x| format!("`{}`", esc_md(&jsonv::js_string(Some(x)))))
            .collect();
        l.push(format!("- Dependencies: {}.", list.join(", ")));
    }
    if truthy(sp.get("reviewer")) {
        l.push(format!(
            "- Reviewer: {}.",
            esc_md(&jsonv::js_string(sp.get("reviewer")))
        ));
    }
    l.push(String::new());
    l.push(format!("## {n}. Bindings"));
    n += 1;
    l.push(String::new());
    match c.get("bindings").filter(|v| truthy(Some(v))) {
        None => {
            l.push("No binding file (`bindings/unreal.json`).".to_owned());
            l.push(String::new());
        }
        Some(b) => {
            let scr = b.get("screen").filter(|v| truthy(Some(v)));
            let bs = scr
                .and_then(|x| x.get("binding"))
                .filter(|v| truthy(Some(v)));
            let screen_text = match bs {
                None => "not bound".to_owned(),
                Some(bs) => {
                    let name = match bs {
                        Json::String(t) => t.to_string(),
                        other => {
                            let w = other.get("widget");
                            let cl = other.get("class");
                            if truthy(w) {
                                jsonv::js_string(w)
                            } else if truthy(cl) {
                                jsonv::js_string(cl)
                            } else {
                                jsonv::compact(other)
                            }
                        }
                    };
                    let status = scr.and_then(|x| x.get("status"));
                    let status = if truthy(status) {
                        format!(" ({})", esc_md(&jsonv::js_string(status)))
                    } else {
                        String::new()
                    };
                    format!("`{}`{status}", esc_md(&name))
                }
            };
            l.push(format!("- Screen: {screen_text}."));
            let cov = b.get("coverage");
            l.push(format!(
                "- Element coverage: {} of {} element IDs are bound.",
                jsonv::js_string(cov.and_then(|x| x.get("bound"))),
                jsonv::js_string(cov.and_then(|x| x.get("ids")))
            ));
            l.push(String::new());
            if let Some(els) = b
                .get("elements")
                .and_then(Json::as_object)
                .filter(|m| !m.is_empty())
            {
                l.push("| Element ID | Widget | Verdict | Status | Note |".to_owned());
                l.push("|---|---|---|---|---|".to_owned());
                for (id, x) in els.iter() {
                    let bind = x.get("binding");
                    let (widget, verdict, note) = match bind {
                        Some(Json::String(t)) => (Some(s(t)), None, None),
                        Some(v) => {
                            let w = v.get("widget");
                            let w = if truthy(w) { w } else { v.get("class") };
                            (
                                w.cloned(),
                                v.get("verdict").cloned(),
                                v.get("note").cloned(),
                            )
                        }
                        None => (None, None, None),
                    };
                    l.push(format!(
                        "| `{}` | {} | {} | {} | {} |",
                        code(id),
                        dash(widget.as_ref()),
                        dash(verdict.as_ref()),
                        dash(x.get("status")),
                        dash(note.as_ref())
                    ));
                }
                l.push(String::new());
            }
        }
    }
    l.push(format!("## {n}. Tokens"));
    n += 1;
    l.push(String::new());
    match c.get("tokens").filter(|v| truthy(Some(v))) {
        None => {
            l.push("No token registry (`tokens/tokens.json`).".to_owned());
            l.push(String::new());
        }
        Some(t) => {
            let rev = match t.get("registryRevision") {
                None | Some(Json::Null) => "-".to_owned(),
                v => jsonv::js_string(v),
            };
            l.push(format!(
                "Registry revision {rev}. Style values of the default state: {} on a token, {} raw (off token).",
                jsonv::js_string(t.get("onToken")),
                jsonv::js_string(t.get("offToken"))
            ));
            l.push(String::new());
            l.push("| Element ID | Property | Value | Token |".to_owned());
            l.push("|---|---|---|---|".to_owned());
            let mut rows = 0usize;
            if let Some(els) = t.get("elements").and_then(Json::as_object) {
                for (id, row) in els.iter() {
                    let Some(row) = row.as_object() else { continue };
                    for (prop, v) in row.iter() {
                        rows += 1;
                        if rows > 120 {
                            continue;
                        }
                        let token = v.get("token");
                        let token = if truthy(token) {
                            format!("`{}`", code(&jsonv::js_string(token)))
                        } else {
                            "**raw**".to_owned()
                        };
                        l.push(format!(
                            "| `{}` | {} | `{}` | {token} |",
                            code(id),
                            esc_md(prop),
                            esc_md(&title_text(v.get("value")))
                        ));
                    }
                }
            }
            if rows > 120 {
                l.push(format!(
                    "| ... | | | {} more rows in contract.json |",
                    rows - 120
                ));
            }
            l.push(String::new());
        }
    }
    n
}

// ---------------------------------------------------------------------------------------------
// Native compare

/// One row of [`compare_native`].
#[derive(Debug, Clone)]
pub struct NativeRow {
    /// Element ID.
    pub id: String,
    /// Native widget name.
    pub native: Option<String>,
    /// Contract rectangle.
    pub contract: Option<Vec<Option<f64>>>,
    /// Native rectangle (`None` items are unknown values).
    pub native_rect: Option<Vec<Option<f64>>>,
    /// Native minus contract per value, when both exist.
    pub delta: Option<Vec<Option<f64>>>,
    /// `match`, `differs`, `missing in contract`, `missing in native`, with a partial note.
    pub verdict: String,
    /// Binding note.
    pub note: String,
    /// Native evidence (`pngCheck`).
    pub evidence: String,
}

/// Result of [`compare_native`].
#[derive(Debug, Clone)]
pub struct NativeCompare {
    /// The compared state.
    pub state: String,
    /// The tolerance in pixels.
    pub tolerance: f64,
    /// One row per binding.
    pub rows: Vec<NativeRow>,
}

/// A contract against a native layout (`compareNative`). `bindings` is
/// `{ elements: { <id>: <name> | { widget, note } } }`; `native` is `{ widgets: [{ name, rect }] }`
/// or `{ rects: { <name>: rect } }`.
pub fn compare_native(
    contract: &Json,
    native: &Json,
    bindings: &Json,
    state: Option<&str>,
    tolerance: f64,
) -> NativeCompare {
    let sid = state.map_or_else(
        || {
            get_list(contract, "states")
                .first()
                .map_or_else(|| "undefined".to_owned(), |x| jsonv::js_string(x.get("id")))
        },
        str::to_owned,
    );
    let key = |v: Option<&Json>| jsonv::js_stringify(v);
    let mut nat: HashMap<String, Option<Json>> = HashMap::new();
    let mut info: HashMap<String, &Json> = HashMap::new();
    if let Some(ws) = native.get("widgets").and_then(Json::as_array) {
        for w in ws {
            nat.insert(key(w.get("name")), w.get("rect").cloned());
            info.insert(key(w.get("name")), w);
        }
    } else if let Some(rects) = native
        .get("rects")
        .filter(|v| truthy(Some(v)))
        .and_then(Json::as_object)
    {
        for (k, v) in rects.iter() {
            nat.insert(key(Some(&s(k))), Some(v.clone()));
        }
    }
    let (_, by_id) = index_by(get_list(contract, "elements"), "id");
    let mut rows = Vec::new();
    if let Some(els) = bindings.get("elements").and_then(Json::as_object) {
        for (id, b) in els.iter() {
            let name = match b {
                Json::String(_) => Some(b),
                other => other.get("widget"),
            };
            let inst = by_id
                .get(id.as_ref())
                .and_then(|e| e.get("states"))
                .and_then(|m| m.get(&sid))
                .and_then(Json::as_array)
                .and_then(|l| l.first());
            let cr = inst.and_then(|i| i.get("rect")).filter(|v| truthy(Some(v)));
            let nr = nat
                .get(&key(name))
                .and_then(Option::as_ref)
                .filter(|v| truthy(Some(v)));
            let cr_v = rect_of(cr);
            let nr_v = nr.and_then(Json::as_array).map(|a| {
                a.iter()
                    .map(|x| match x {
                        Json::Null => None,
                        other => Some(other.as_f64().unwrap_or(f64::NAN)),
                    })
                    .collect::<Vec<_>>()
            });
            let mut delta = None;
            let verdict = match (&cr_v, &nr_v) {
                (None, _) => "missing in contract".to_owned(),
                (Some(_), None) => "missing in native".to_owned(),
                (Some(c), Some(n)) => {
                    let d: Vec<Option<f64>> = c
                        .iter()
                        .enumerate()
                        .map(|(i, v)| {
                            n.get(i)
                                .copied()
                                .flatten()
                                .map(|nv| round2(nv - v.unwrap_or(f64::NAN)))
                        })
                        .collect();
                    let known: Vec<f64> = d.iter().flatten().copied().collect();
                    let mut v = if known.iter().all(|x| x.abs() <= tolerance) {
                        "match".to_owned()
                    } else {
                        "differs".to_owned()
                    };
                    if known.len() < 4 {
                        let unknown: String = d
                            .iter()
                            .enumerate()
                            .map(|(i, x)| {
                                if x.is_none() {
                                    ["x", "y", "w", "h"].get(i).copied().unwrap_or("undefined")
                                } else {
                                    ""
                                }
                            })
                            .collect();
                        let _ = write!(v, " (partial: {unknown} unknown)");
                    }
                    delta = Some(d);
                    v
                }
            };
            let note = match b {
                Json::Object(_) => {
                    let n = b.get("note");
                    if truthy(n) {
                        jsonv::js_string(n)
                    } else {
                        String::new()
                    }
                }
                _ => String::new(),
            };
            let evidence = info
                .get(&key(name))
                .and_then(|w| w.get("pngCheck"))
                .filter(|v| truthy(Some(v)))
                .map_or_else(String::new, |v| jsonv::js_string(Some(v)));
            rows.push(NativeRow {
                id: id.to_string(),
                native: name.map(|n| jsonv::js_string(Some(n))),
                contract: cr_v,
                native_rect: nr_v,
                delta,
                verdict,
                note,
                evidence,
            });
        }
    }
    NativeCompare {
        state: sid,
        tolerance,
        rows,
    }
}

/// The Markdown report of `tux freeze compare`.
pub fn compare_markdown(
    contract: &Json,
    r: &NativeCompare,
    native_arg: &str,
    bindings_arg: &str,
) -> String {
    let mut l = vec![
        format!(
            "# Contract against native layout: {} rev {}",
            esc_md(&jsonv::js_string(contract.get("screen"))),
            esc_md(&jsonv::js_string(contract.get("revision")))
        ),
        String::new(),
        format!(
            "State `{}`. Native file `{}`. Bindings `{}`. Tolerance {} px.",
            code(&r.state),
            esc_md(native_arg),
            esc_md(bindings_arg),
            num(r.tolerance)
        ),
        String::new(),
        "| Element ID | Native widget | Contract rect | Native rect | Delta (x, y, w, h) | Verdict | Binding note | Native evidence |".to_owned(),
        "|---|---|---|---|---|---|---|---|".to_owned(),
    ];
    for x in &r.rows {
        let delta = x.delta.as_ref().map_or_else(
            || "-".to_owned(),
            |d| {
                d.iter()
                    .map(|v| v.map_or_else(|| "?".to_owned(), num))
                    .collect::<Vec<_>>()
                    .join(", ")
            },
        );
        let note = if x.note.is_empty() { "-" } else { &x.note };
        let ev = if x.evidence.is_empty() {
            "-"
        } else {
            &x.evidence
        };
        l.push(format!(
            "| `{}` | `{}` | {} | {} | {delta} | {} | {} | {} |",
            code(&x.id),
            esc_md(x.native.as_deref().unwrap_or("")),
            fmt_rect(x.contract.as_deref()),
            fmt_rect(x.native_rect.as_deref()),
            x.verdict,
            esc_md(note),
            esc_md(ev)
        ));
    }
    let count = |v: &str| r.rows.iter().filter(|x| x.verdict.starts_with(v)).count();
    l.push(String::new());
    l.push(format!(
        "{} binding(s): {} match, {} differ, {} missing in native, {} missing in contract.",
        r.rows.len(),
        count("match"),
        count("differs"),
        count("missing in native"),
        count("missing in contract")
    ));
    l.push(String::new());
    l.join("\n")
}

// ---------------------------------------------------------------------------------------------
// Screen spec

/// File name of the screen spec.
pub const SPEC_FILE: &str = "screen.json";

/// `emptySpec()`.
pub fn empty_spec() -> Json {
    Obj::new()
        .set("version", Json::from(1u64))
        .set("revision", Json::from(0u64))
        .set("data", Json::Array(Vec::new()))
        .set("intents", Json::Array(Vec::new()))
        .set(
            "focus",
            Obj::new()
                .set("onOpen", Json::Null)
                .set("afterBack", Json::Null)
                .set("note", s("")),
        )
        .set("dependencies", Json::Array(Vec::new()))
        .set("reviewer", Json::Null)
        .build()
}

fn is_direct_child(parent: &GeomElement, e: &GeomElement) -> bool {
    let Some(rest) = e
        .path
        .strip_prefix(parent.path.as_str())
        .and_then(|r| r.strip_prefix('>'))
    else {
        return false;
    };
    !rest.contains('>')
}

/// One prompt of an action bar.
#[derive(Debug, Clone)]
pub struct Prompt {
    /// Label text, trimmed.
    pub label: String,
    /// Glyph names (source keys, or file names).
    pub glyphs: Vec<String>,
}

/// Prompts of the visible action bar of one geometry (`barPrompts`); `None` with no action
/// bar rule or no visible bar.
pub fn bar_prompts(geom: &Geometry, nav: &Json, index: &AssetIndex) -> Option<Vec<Prompt>> {
    let bar_rule = nav.get("actionBar").filter(|v| truthy(Some(v)))?;
    let vis = visibility(geom);
    let vis_at = |i: usize| vis.get(i).copied().unwrap_or(false);
    let cls = jsonv::js_string(bar_rule.get("cls"));
    let top_free = matches!(bar_rule.get("topLevel"), Some(Json::Bool(false)));
    let bar = geom
        .elements
        .iter()
        .enumerate()
        .find(|(i, e)| vis_at(*i) && has_classes(e, &cls) && (top_free || !e.path.contains('>')))
        .map(|(_, e)| e)?;
    let item_cls = nav
        .get("item")
        .filter(|v| truthy(Some(v)))
        .and_then(|i| i.get("cls"))
        .filter(|v| truthy(Some(v)))
        .map(|v| jsonv::js_string(Some(v)));
    let mut out = Vec::new();
    for (i, it) in geom.elements.iter().enumerate() {
        if !is_direct_child(bar, it) || !vis_at(i) {
            continue;
        }
        if let Some(c) = &item_cls {
            if !has_classes(it, c) {
                continue;
            }
        }
        let prefix = format!("{}>", it.path);
        let mut glyphs = Vec::new();
        for (j, x) in geom.elements.iter().enumerate() {
            let Some(src) = x.src.as_deref().filter(|s| !s.is_empty()) else {
                continue;
            };
            if x.tag != "img" || !x.path.starts_with(&prefix) || !vis_at(j) {
                continue;
            }
            match index.get(src).filter(|r| !r.names.is_empty()) {
                Some(rec) => glyphs.push(rec.names.join("/")),
                None => glyphs.push(src.rsplit('/').next().unwrap_or(src).to_owned()),
            }
        }
        let label = js::js_trim(&it.text).to_owned();
        if !label.is_empty() || !glyphs.is_empty() {
            out.push(Prompt { label, glyphs });
        }
    }
    Some(out)
}

/// Intents measured over the states of a screen (`measureIntents`).
pub fn measure_intents(
    golden: &Golden,
    state_ids: &[String],
    nav: &Json,
    index: &AssetIndex,
) -> Result<Vec<Json>> {
    struct M {
        id: String,
        label: String,
        pad: Option<String>,
        key: Option<String>,
        states: Vec<String>,
    }
    let mut order: Vec<M> = Vec::new();
    let mut by_id: HashMap<String, usize> = HashMap::new();
    for sid in state_ids {
        let g = golden.geom(sid)?;
        let Some(prompts) = bar_prompts(&g, nav, index) else {
            continue;
        };
        for p in prompts {
            let base = if p.label.is_empty() {
                p.glyphs.join("-")
            } else {
                p.label.clone()
            };
            let mut id = js::slug(&base);
            if id.is_empty() {
                id = "intent".to_owned();
            }
            let at = *by_id.entry(id.clone()).or_insert_with(|| {
                order.push(M {
                    id: id.clone(),
                    label: p.label.clone(),
                    pad: None,
                    key: None,
                    states: Vec::new(),
                });
                order.len() - 1
            });
            let Some(x) = order.get_mut(at) else { continue };
            let pad: Vec<&str> = p
                .glyphs
                .iter()
                .filter(|g| g.starts_with("Gamepad_"))
                .map(String::as_str)
                .collect();
            let key: Vec<&str> = p
                .glyphs
                .iter()
                .filter(|g| !g.starts_with("Gamepad_"))
                .map(String::as_str)
                .collect();
            if !pad.is_empty() && x.pad.as_deref().is_none_or(str::is_empty) {
                x.pad = Some(pad.join("+"));
            }
            if !key.is_empty() && x.key.as_deref().is_none_or(str::is_empty) {
                x.key = Some(key.join("+"));
            }
            if !x.states.contains(sid) {
                x.states.push(sid.clone());
            }
        }
    }
    Ok(order
        .into_iter()
        .map(|m| {
            Obj::new()
                .set("id", s(&m.id))
                .set("label", s(&m.label))
                .set("pad", opt_s(m.pad.as_deref()))
                .set("key", opt_s(m.key.as_deref()))
                .set(
                    "states",
                    jsonv::str_list(m.states.iter().map(String::as_str)),
                )
                .set("source", s("measured"))
                .build()
        })
        .collect())
}

/// `{ ...a, ...b }` of two objects.
pub fn spread(a: &Json, b: Option<&Json>) -> Json {
    let mut out = a.as_object().cloned().unwrap_or_default();
    if let Some(m) = b.and_then(Json::as_object) {
        for (k, v) in m.iter() {
            out.insert(k.clone(), v.clone());
        }
    }
    Json::Object(out)
}

/// Authored intents win over measured ones with the same ID; a measured intent that is gone is
/// dropped (`mergeSpec`).
pub fn merge_spec(spec: Option<&Json>, measured: &[Json]) -> Json {
    let base = spread(&empty_spec(), spec);
    let authored: Vec<Json> = get_list(&base, "intents")
        .iter()
        .filter(|i| truthy(Some(i)) && !strict_eq(i.get("source"), Some(&s("measured"))))
        .map(|i| spread(i, Some(&Obj::new().set("source", s("authored")).build())))
        .collect();
    let ids: HashSet<String> = authored
        .iter()
        .map(|i| jsonv::js_stringify(i.get("id")))
        .collect();
    let mut intents = authored;
    intents.extend(
        measured
            .iter()
            .filter(|m| !ids.contains(&jsonv::js_stringify(m.get("id"))))
            .cloned(),
    );
    spread(
        &base,
        Some(&Obj::new().set("intents", Json::Array(intents)).build()),
    )
}

/// The spec section of a contract from a merged spec.
pub fn contract_spec(spec: &Json) -> Json {
    let or_list = |k: &str| {
        spec.get(k)
            .filter(|v| truthy(Some(v)))
            .cloned()
            .unwrap_or_else(|| Json::Array(Vec::new()))
    };
    let mut o = ObjectMap::new();
    if let Some(r) = spec.get("revision") {
        o.insert("revision".into(), r.clone());
    }
    o.insert("data".into(), or_list("data"));
    o.insert("intents".into(), or_list("intents"));
    o.insert("focus".into(), or_null(spec.get("focus")));
    o.insert("dependencies".into(), or_list("dependencies"));
    o.insert("reviewer".into(), or_null(spec.get("reviewer")));
    Json::Object(o)
}

// ---------------------------------------------------------------------------------------------
// Tokens

/// Token groups of the registry, in order.
pub const TOKEN_GROUPS: [&str; 4] = ["color", "fontSize", "radius", "fontFamily"];

fn norm_color(v: &str) -> String {
    let lower: String = v
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    // `(^|[,(/])0\.` -> `$1.`
    let mut out = String::with_capacity(lower.len());
    let chars: Vec<char> = lower.chars().collect();
    let mut i = 0;
    while let Some(&c) = chars.get(i) {
        let at_start = i == 0 || matches!(chars.get(i - 1), Some(',' | '(' | '/'));
        if c == '0' && at_start && chars.get(i + 1) == Some(&'.') {
            i += 1;
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

/// `parseColor`: `[r, g, b, a]` of a hex or functional color, or `None`.
pub fn parse_color(v: &str) -> Option<[f64; 4]> {
    let s = norm_color(v);
    if let Some(hex) = s.strip_prefix('#') {
        if hex.is_empty() || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        let h: String = if hex.len() == 3 || hex.len() == 4 {
            hex.chars().flat_map(|c| [c, c]).collect()
        } else {
            hex.to_owned()
        };
        if h.len() != 6 && h.len() != 8 {
            return None;
        }
        let byte = |i: usize| {
            h.get(i..i + 2)
                .and_then(|x| u8::from_str_radix(x, 16).ok())
                .map_or(0.0, f64::from)
        };
        let a = if h.len() == 8 { byte(6) / 255.0 } else { 1.0 };
        return Some([byte(0), byte(2), byte(4), a]);
    }
    let open = s.find('(')?;
    let func = s.get(..open)?;
    if !matches!(func, "rgb" | "rgba" | "hsl" | "hsla") || !s.ends_with(')') {
        return None;
    }
    let inner = s.get(open + 1..s.len() - 1)?;
    let nums: Vec<(f64, bool)> = inner
        .split([',', '/'])
        .filter(|x| !x.is_empty())
        .map(|x| (crate::project::parse_float(x), x.ends_with('%')))
        .collect();
    if nums.len() < 3 || nums.iter().any(|(v, _)| v.is_nan()) {
        return None;
    }
    let get = |i: usize| nums.get(i).copied().unwrap_or((0.0, false));
    let a = nums
        .get(3)
        .map_or(1.0, |&(v, pct)| if pct { v / 100.0 } else { v });
    if func.starts_with("rgb") {
        let ch = |i: usize| {
            let (v, pct) = get(i);
            js::js_round(if pct { v * 2.55 } else { v })
        };
        return Some([ch(0), ch(1), ch(2), a]);
    }
    let h = (get(0).0 % 360.0 + 360.0) % 360.0 / 360.0;
    let sl = get(1).0 / 100.0;
    let l = get(2).0 / 100.0;
    let q = if l < 0.5 {
        l * (1.0 + sl)
    } else {
        l + sl - l * sl
    };
    let p = 2.0 * l - q;
    let f = |t: f64| {
        let t = (t + 1.0) % 1.0;
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 1.0 / 2.0 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    Some([
        js::js_round(f(h + 1.0 / 3.0) * 255.0),
        js::js_round(f(h) * 255.0),
        js::js_round(f(h - 1.0 / 3.0) * 255.0),
        a,
    ])
}

/// `computedColor`: the text of `getComputedStyle` for a source color.
pub fn computed_color(v: &str) -> Option<String> {
    let c = parse_color(v)?;
    let a = js::js_round(c[3] * 1000.0) / 1000.0;
    Some(if (a - 1.0).abs() < f64::EPSILON && a == 1.0 {
        format!("rgb({}, {}, {})", num(c[0]), num(c[1]), num(c[2]))
    } else {
        format!(
            "rgba({}, {}, {}, {})",
            num(c[0]),
            num(c[1]),
            num(c[2]),
            num(a)
        )
    })
}

fn radius_part(p: &str) -> String {
    let zero = p == "0"
        || ["px", "%", "em", "rem"]
            .iter()
            .any(|u| p.strip_suffix(u) == Some("0"));
    if zero {
        return "0".to_owned();
    }
    if p.ends_with(|c: char| c.is_ascii_lowercase() || c == '%') {
        let numeric = p.trim_end_matches(|c: char| c.is_ascii_lowercase() || c == '%');
        let unit = p.trim_start_matches(|c: char| c == '-' || c == '.' || c.is_ascii_digit());
        return num(crate::project::js_number(numeric)) + unit;
    }
    num(crate::project::js_number(p)) + "px"
}

/// `normRadius`: a border radius in a canonical text, or `None` for a value with variables.
pub fn norm_radius(v: &str) -> Option<String> {
    let s: String = {
        let lower = v.trim().to_lowercase();
        let mut out = String::with_capacity(lower.len());
        let mut space = false;
        for c in lower.chars() {
            if c.is_whitespace() {
                space = true;
            } else {
                if space {
                    out.push(' ');
                }
                space = false;
                out.push(c);
            }
        }
        out
    };
    if s.is_empty()
        || ["var(", "calc(", "inherit", "initial", "unset", "${"]
            .iter()
            .any(|x| s.contains(x))
    {
        return None;
    }
    let part_ok = |p: &str| {
        let body = p.strip_prefix('-').unwrap_or(p);
        let unit_at = body
            .find(|c: char| !(c.is_ascii_digit() || c == '.'))
            .unwrap_or(body.len());
        let (digits, unit) = body.split_at(unit_at);
        !digits.is_empty() && matches!(unit, "" | "px" | "%" | "em" | "rem")
    };
    let parts: Vec<&str> = s.split(' ').collect();
    if parts.len() > 4 || !parts.iter().all(|p| part_ok(p)) {
        return None;
    }
    Some(
        parts
            .iter()
            .map(|p| radius_part(p))
            .collect::<Vec<_>>()
            .join(" "),
    )
}

/// `normFamily`: the font family list up to the first part that is not a plain name.
pub fn norm_family(v: &str) -> Option<String> {
    let mut out: Vec<String> = Vec::new();
    for part in v.split(',') {
        let p = part
            .trim()
            .trim_matches(|c| c == '\'' || c == '"' || c == '`')
            .trim();
        let ok = p.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
            && p.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == ' ' || c == '_' || c == '-');
        if !ok {
            break;
        }
        out.push(p.to_owned());
    }
    let first = out.first()?;
    if ["inherit", "initial", "unset", "var"]
        .iter()
        .any(|x| first.eq_ignore_ascii_case(x))
    {
        return None;
    }
    Some(out.join(", "))
}

/// `tokenNameIndex`: value -> token name per group (a later token with the same value wins;
/// a color also by its computed text).
pub fn token_name_index(reg: &Json) -> HashMap<&'static str, HashMap<String, String>> {
    let mut out = HashMap::new();
    for g in TOKEN_GROUPS {
        let mut m: HashMap<String, String> = HashMap::new();
        let list = reg
            .get("groups")
            .and_then(|x| x.get(g))
            .and_then(Json::as_array)
            .map_or(&[][..], Vec::as_slice);
        for t in list {
            let value = jsonv::js_string(t.get("value"));
            let name = jsonv::js_string(t.get("name"));
            m.insert(value.clone(), name.clone());
            if g == "color" {
                if let Some(c) = computed_color(&value) {
                    m.entry(c).or_insert(name);
                }
            }
        }
        out.insert(g, m);
    }
    out
}

/// Token of each style value of each element in the default state (`elementTokens`);
/// `None` with no registry.
pub fn element_tokens(contract: &Json, registry: Option<&Json>) -> Option<Json> {
    const GROUPS: [(&str, &str); 5] = [
        ("color", "color"),
        ("backgroundColor", "color"),
        ("fontSize", "fontSize"),
        ("borderRadius", "radius"),
        ("fontFamily", "fontFamily"),
    ];
    let registry = registry?;
    let idx = token_name_index(registry);
    let def = get_list(contract, "states")
        .first()
        .map(|x| jsonv::js_string(x.get("id")));
    let mut rows: Vec<(Box<str>, Json)> = Vec::new();
    let (mut on, mut off) = (0usize, 0usize);
    for e in get_list(contract, "elements") {
        let (inst, _) = first_instance(e, def.as_deref());
        let Some(style) = inst
            .and_then(|i| i.get("style"))
            .filter(|v| truthy(Some(v)))
        else {
            continue;
        };
        let mut row = Obj::new();
        for (prop, group) in GROUPS {
            // The style values of a contract are strings; another value is not a style value.
            let Some(v) = get_str(style, prop) else {
                continue;
            };
            if v.is_empty() || matches!(v, "none" | "rgba(0, 0, 0, 0)" | "0px" | "0") {
                continue;
            }
            let normed = match prop {
                "borderRadius" => norm_radius(v),
                "fontFamily" => norm_family(v),
                _ => Some(v.to_owned()),
            };
            let token = normed
                .as_ref()
                .and_then(|n| idx.get(group).and_then(|m| m.get(n)))
                .filter(|t| !t.is_empty());
            if token.is_some() {
                on += 1;
            } else {
                off += 1;
            }
            row.put(
                prop,
                Obj::new()
                    .set("value", s(v))
                    .set("token", opt_s(token.map(String::as_str))),
            );
        }
        if !row.0.is_empty() {
            rows.push((jsonv::js_string(e.get("id")).into(), row.build()));
        }
    }
    let rev = match registry.get("revision") {
        None | Some(Json::Null) => Json::Null,
        Some(v) => v.clone(),
    };
    Some(
        Obj::new()
            .set("registryRevision", rev)
            .set("onToken", int(on))
            .set("offToken", int(off))
            .set("elements", Json::Object(rows.into_iter().collect()))
            .build(),
    )
}

/// The bindings section of a contract (`contractBindings`); `None` with no bindings file.
/// `resolved` is the result of [`crate::unreal::resolve_bindings`] when it ran.
pub fn contract_bindings(
    contract: &Json,
    resolved: Option<&crate::unreal::Resolution>,
    bindings: Option<&Json>,
) -> Option<Json> {
    let bindings = bindings?;
    let ids: HashSet<String> = get_list(contract, "elements")
        .iter()
        .map(|e| jsonv::js_string(e.get("id")))
        .collect();
    let screen = jsonv::js_string(contract.get("screen"));
    let status_of = |part: &str, k: &str| -> Json {
        resolved
            .and_then(|r| r.status(part, k))
            .map_or(Json::Null, s)
    };
    let mut elements: Vec<(Box<str>, Json)> = Vec::new();
    if let Some(m) = bindings.get("elements").and_then(Json::as_object) {
        for (id, b) in m.iter() {
            if ids.contains(id.as_ref()) {
                elements.push((
                    id.clone(),
                    Obj::new()
                        .set("binding", b.clone())
                        .set("status", status_of("elements", id))
                        .build(),
                ));
            }
        }
    }
    let scr = bindings
        .get("screens")
        .filter(|v| truthy(Some(v)))
        .and_then(|m| m.get(&screen))
        .filter(|v| truthy(Some(v)));
    let bound = elements.len();
    Some(
        Obj::new()
            .set(
                "screen",
                scr.map_or(Json::Null, |b| {
                    Obj::new()
                        .set("binding", b.clone())
                        .set("status", status_of("screens", &screen))
                        .build()
                }),
            )
            .set("elements", Json::Object(elements.into_iter().collect()))
            .set(
                "coverage",
                Obj::new()
                    .set("bound", int(bound))
                    .set("ids", int(ids.len())),
            )
            .build(),
    )
}

/// Lint counts per rule of findings, in first-seen order.
pub fn lint_counts(findings: &[Json]) -> Vec<(String, u64)> {
    let mut out: Vec<(String, u64)> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for f in findings {
        let rule = jsonv::js_string(f.get("rule"));
        if let Some(&i) = at.get(&rule) {
            if let Some(x) = out.get_mut(i) {
                x.1 += 1;
            }
        } else {
            at.insert(rule.clone(), out.len());
            out.push((rule, 1));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors() {
        assert_eq!(
            computed_color("#fff").as_deref(),
            Some("rgb(255, 255, 255)")
        );
        assert_eq!(
            computed_color("rgba(0, 0, 0, 0.5)").as_deref(),
            Some("rgba(0, 0, 0, 0.5)")
        );
        assert_eq!(
            computed_color("#11223380").as_deref(),
            Some("rgba(17, 34, 51, 0.502)")
        );
        assert_eq!(
            computed_color("hsl(0, 100%, 50%)").as_deref(),
            Some("rgb(255, 0, 0)")
        );
        assert_eq!(computed_color("nope"), None);
    }

    #[test]
    fn radii_and_families() {
        assert_eq!(norm_radius("8px").as_deref(), Some("8px"));
        assert_eq!(norm_radius("0px 4").as_deref(), Some("0 4px"));
        assert_eq!(norm_radius("50%").as_deref(), Some("50%"));
        assert_eq!(norm_radius("var(--r)"), None);
        assert_eq!(
            norm_family("\"Inter\", sans-serif").as_deref(),
            Some("Inter, sans-serif")
        );
        assert_eq!(norm_family("inherit"), None);
    }

    #[test]
    fn diff_with_itself_is_empty() {
        let c = Obj::new()
            .set("version", Json::from(2u64))
            .set(
                "states",
                Json::Array(vec![Obj::new().set("id", s("a")).build()]),
            )
            .set(
                "elements",
                Json::Array(vec![Obj::new()
                    .set("id", s("x"))
                    .set(
                        "states",
                        Obj::new().set(
                            "a",
                            Json::Array(vec![Obj::new()
                                .set("rect", rect_json(Some(&[1.0, 2.0, 3.0, 4.0])))
                                .set("text", s("t"))
                                .set("style", Obj::new().set("color", s("red")))
                                .set("visible", Json::Bool(true))
                                .build()]),
                        ),
                    )
                    .build()]),
            )
            .build();
        assert!(diff_contracts(&c, &c).is_empty());
    }
}
