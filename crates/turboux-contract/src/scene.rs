//! Contract to scene document (`scene.mjs` of the reference): the `turboui-scene` version 1
//! format of the interchange code (the Figma adapter reads it), and the structural checks of
//! its importer (`validateScene`).

use std::collections::{HashMap, HashSet};

use turboux_core::json::Json;

use crate::jsonv::{self, get_list, int, num, s, truthy, Obj};
use crate::project::parse_float;
use crate::{Error, Result};

/// Format marker of a scene document.
pub const SCENE_FORMAT: &str = "turboui-scene";
/// Top frames of a scene.
pub const MAX_FRAMES: usize = 100;
/// Children of one node.
pub const MAX_CHILDREN: usize = 80;
/// Depth of the node tree.
pub const MAX_DEPTH: usize = 40;
/// Loss notes.
pub const MAX_LOSSES: usize = 100;
/// Length of one loss note.
pub const MAX_LOSS: usize = 1000;

/// Node ID of one instance: the element ID, or `<id>#<n>` for a repeated ID.
pub fn instance_id(id: &str, n: usize, repeated: bool) -> String {
    if repeated {
        format!("{id}#{n}")
    } else {
        id.to_owned()
    }
}

/// One visible instance of a contract in one state (`contractInstances`).
#[derive(Debug, Clone)]
pub struct SceneInstance {
    /// Node ID.
    pub nid: String,
    /// Element ID.
    pub id: String,
    /// Index of the instance.
    pub n: usize,
    /// Component, or `null`.
    pub component: Json,
    /// Rectangle.
    pub rect: [f64; 4],
    /// Text.
    pub text: String,
    /// Style object.
    pub style: Json,
}

fn rect4(v: Option<&Json>) -> Option<[f64; 4]> {
    let a = v?.as_array()?;
    let g = |i: usize| a.get(i).and_then(Json::as_f64).unwrap_or(f64::NAN);
    Some([g(0), g(1), g(2), g(3)])
}

/// The visible instances of a contract in a state.
pub fn contract_instances(contract: &Json, state: &str) -> Vec<SceneInstance> {
    let mut out = Vec::new();
    for e in get_list(contract, "elements") {
        let id = jsonv::js_string(e.get("id"));
        let repeated = id.contains("[*]");
        let list = e
            .get("states")
            .and_then(|m| m.get(state))
            .and_then(Json::as_array)
            .map_or(&[][..], Vec::as_slice);
        for (n, x) in list.iter().enumerate() {
            if !truthy(x.get("visible")) || !truthy(x.get("rect")) {
                continue;
            }
            let Some(rect) = rect4(x.get("rect")) else {
                continue;
            };
            let comp = e.get("component");
            out.push(SceneInstance {
                nid: instance_id(&id, n, repeated),
                id: id.clone(),
                n,
                component: if truthy(comp) {
                    comp.cloned().unwrap_or(Json::Null)
                } else {
                    Json::Null
                },
                rect,
                text: match x.get("text") {
                    Some(t) if truthy(Some(t)) => jsonv::js_string(Some(t)),
                    _ => String::new(),
                },
                style: x
                    .get("style")
                    .filter(|v| truthy(Some(v)))
                    .cloned()
                    .unwrap_or_else(|| Obj::new().build()),
            });
        }
    }
    out
}

fn hex2(n: f64) -> String {
    let v = crate::js::js_round(n).clamp(0.0, 255.0);
    if v.is_nan() {
        return "NaN".to_owned();
    }
    // Clamped to 0..=255 above.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let b = v as u8;
    format!("{b:02x}")
}

crate::js::static_re!(
    rgb_re,
    r"^rgba?\([\s]*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)(?:[,\s/]+([0-9.]+%?))?[\s]*\)$"
);

/// `rgb(1, 2, 3)` / `rgba(1, 2, 3, 0.5)` -> `#010203` (alpha dropped), `None` for a
/// transparent color or a value that is not a color (`cssColorToHex`).
pub fn css_color_to_hex(v: Option<&str>) -> Option<String> {
    let raw = v.unwrap_or("");
    let t = crate::js::js_trim(raw);
    let Some(m) = rgb_re().captures(t) else {
        let hex = raw.len() == 7
            && raw.starts_with('#')
            && raw.bytes().skip(1).all(|c| c.is_ascii_hexdigit());
        return hex.then(|| raw.to_lowercase());
    };
    if let Some(a) = m.get(4) {
        if parse_float(a.as_str()) == 0.0 {
            return None;
        }
    }
    let ch = |i: usize| {
        m.get(i)
            .map_or(f64::NAN, |g| crate::project::js_number(g.as_str()))
    };
    Some(format!("#{}{}{}", hex2(ch(1)), hex2(ch(2)), hex2(ch(3))))
}

fn px(v: Option<&Json>) -> Option<f64> {
    let n = parse_float(&jsonv::js_string(v));
    n.is_finite().then_some(n)
}

fn type_of(component: &Json) -> &'static str {
    let c = match component {
        Json::Null => String::new(),
        other => jsonv::js_string(Some(other)),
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

fn appearance(style: &Json) -> Json {
    let mut a = Obj::new();
    if let Some(fill) = css_color_to_hex(style.get("backgroundColor").and_then(Json::as_str)) {
        a.put("fill", s(&fill));
    }
    if let Some(ink) = css_color_to_hex(style.get("color").and_then(Json::as_str)) {
        a.put("ink", s(&ink));
    }
    if let Some(fs) = px(style.get("fontSize")) {
        a.put("fontSize", num(fs));
    }
    if let Some(r) = px(style.get("borderRadius")).filter(|r| *r != 0.0) {
        a.put("radius", num(r));
    }
    if let Some(f) = style.get("fontFamily").filter(|v| truthy(Some(v))) {
        a.put("fontFamily", f.clone());
    }
    if let Some(o) = style.get("opacity") {
        let n = match o {
            Json::String(t) => crate::project::js_number(t),
            other => other.as_f64().unwrap_or(f64::NAN),
        };
        if n != 1.0 {
            a.put("opacity", num(n));
        }
    }
    a.build()
}

fn contains(o: &[f64; 4], i: &[f64; 4]) -> bool {
    o[0] <= i[0] + 0.5
        && o[1] <= i[1] + 0.5
        && o[0] + o[2] >= i[0] + i[2] - 0.5
        && o[1] + o[3] >= i[1] + i[3] - 0.5
}

fn inside(o: &[f64; 4], i: &[f64; 4]) -> bool {
    let (px, py) = (i[0] + i[2] / 2.0, i[1] + i[3] / 2.0);
    px >= o[0] && py >= o[1] && px <= o[0] + o[2] && py <= o[1] + o[3]
}

/// Options of [`contract_to_scene`].
pub struct SceneOptions<'a> {
    /// Project ID.
    pub project_id: &'a str,
    /// State (default: the first state of the contract).
    pub state: Option<&'a str>,
    /// Viewport `{ width, height, safeArea }`.
    pub viewport: Json,
    /// Token map `name -> value`.
    pub tokens: Json,
    /// Frame title (default: the screen ID).
    pub title: Option<&'a str>,
}

struct Builder<'a> {
    inst: &'a [SceneInstance],
    kids: HashMap<Option<String>, Vec<usize>>,
    overflow: usize,
    screen: String,
}

impl Builder<'_> {
    fn node(&mut self, i: usize, depth: usize) -> Result<Json> {
        let Some(x) = self.inst.get(i) else {
            return Ok(Json::Null);
        };
        let ch = self.build(Some(&x.nid), depth + 1)?;
        let name = if x.text.is_empty() {
            x.id.clone()
        } else {
            crate::js::head16(&x.text, 80).to_owned()
        };
        Ok(Obj::new()
            .set("id", s(&x.nid))
            .set(
                "type",
                s(if ch.is_empty() {
                    type_of(&x.component)
                } else {
                    "group"
                }),
            )
            .set("name", s(&name))
            .set(
                "box",
                Obj::new()
                    .set("x", num(x.rect[0]))
                    .set("y", num(x.rect[1]))
                    .set("width", num(x.rect[2]))
                    .set("height", num(x.rect[3])),
            )
            .set("appearance", appearance(&x.style))
            .set("preset", x.component.clone())
            .set("children", Json::Array(ch))
            .build())
    }

    /// A level holds at most [`MAX_CHILDREN`] nodes: the rest goes into derived groups.
    fn build(&mut self, pid: Option<&str>, depth: usize) -> Result<Vec<Json>> {
        // Parent IDs are strict prefixes of their children, so the depth is bounded by the
        // ID length; this guard keeps the recursion bounded on any input.
        if depth > 256 {
            return Err(Error::fail("scene nesting is too deep"));
        }
        let ids = self
            .kids
            .get(&pid.map(str::to_owned))
            .cloned()
            .unwrap_or_default();
        let mut list = Vec::with_capacity(ids.len());
        for i in ids {
            list.push(self.node(i, depth)?);
        }
        if list.len() <= MAX_CHILDREN {
            return Ok(list);
        }
        self.overflow += 1;
        let total = list.len();
        let mut out: Vec<Json> = Vec::new();
        let base = pid.map_or_else(|| self.screen.clone(), str::to_owned);
        for part in list.chunks(MAX_CHILDREN - 1) {
            let bx = |n: &Json, k: &str| {
                n.get("box")
                    .and_then(|b| b.get(k))
                    .and_then(Json::as_f64)
                    .unwrap_or(f64::NAN)
            };
            let fold = |init: f64, f: &dyn Fn(f64, f64) -> f64, g: &dyn Fn(&Json) -> f64| {
                part.iter().fold(init, |a, n| f(a, g(n)))
            };
            let min = |a: f64, b: f64| {
                if b.is_nan() || a.is_nan() {
                    f64::NAN
                } else {
                    a.min(b)
                }
            };
            let max = |a: f64, b: f64| {
                if b.is_nan() || a.is_nan() {
                    f64::NAN
                } else {
                    a.max(b)
                }
            };
            let x0 = fold(f64::INFINITY, &min, &|n| bx(n, "x"));
            let y0 = fold(f64::INFINITY, &min, &|n| bx(n, "y"));
            let x1 = fold(f64::NEG_INFINITY, &max, &|n| bx(n, "x") + bx(n, "width"));
            let y1 = fold(f64::NEG_INFINITY, &max, &|n| bx(n, "y") + bx(n, "height"));
            let k = out.len() + 1;
            out.push(
                Obj::new()
                    .set("id", s(&format!("{base}~part{k}")))
                    .set("type", s("group"))
                    .set("name", s(&format!("part {k}")))
                    .set(
                        "box",
                        Obj::new()
                            .set("x", num(x0))
                            .set("y", num(y0))
                            .set("width", num(x1 - x0))
                            .set("height", num(y1 - y0)),
                    )
                    .set("children", Json::Array(part.to_vec()))
                    .build(),
            );
        }
        if out.len() > MAX_CHILDREN {
            return Err(Error::fail(format!(
                "too many nodes under {} ({total})",
                pid.unwrap_or("the frame")
            )));
        }
        Ok(out)
    }
}

/// The scene document of a contract in one state (`contractToScene`).
///
/// Fails when the state is not in the contract or one level has too many nodes.
pub fn contract_to_scene(contract: &Json, opts: &SceneOptions<'_>) -> Result<Json> {
    let states: Vec<String> = get_list(contract, "states")
        .iter()
        .map(|x| jsonv::js_string(x.get("id")))
        .collect();
    let sid = opts
        .state
        .map(str::to_owned)
        .or_else(|| states.first().cloned());
    let Some(sid) = sid.filter(|s| !s.is_empty() && states.contains(s)) else {
        return Err(Error::fail(format!(
            "state \"{}\" is not in the contract (states: {})",
            opts.state.unwrap_or("null"),
            states.join(", ")
        )));
    };
    let inst = contract_instances(contract, &sid);
    let def_ids: HashSet<&str> = inst.iter().map(|x| x.id.as_str()).collect();
    let mut by_def: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, x) in inst.iter().enumerate() {
        by_def.entry(x.id.as_str()).or_default().push(i);
    }
    let mut parent_of: HashMap<usize, String> = HashMap::new();
    for (i, x) in inst.iter().enumerate() {
        let mut prefix = x.id.as_str();
        while let Some(dot) = prefix.rfind('.') {
            prefix = prefix.get(..dot).unwrap_or("");
            if !def_ids.contains(prefix) {
                continue;
            }
            let mut cands: Vec<&SceneInstance> = by_def
                .get(prefix)
                .map(|l| l.iter().filter_map(|&j| inst.get(j)).collect())
                .unwrap_or_default();
            cands.retain(|p| contains(&p.rect, &x.rect) || inside(&p.rect, &x.rect));
            if !cands.is_empty() {
                cands.sort_by(|a, b| {
                    (a.rect[2] * a.rect[3])
                        .partial_cmp(&(b.rect[2] * b.rect[3]))
                        .unwrap_or(std::cmp::Ordering::Equal)
                });
                if let Some(p) = cands.first() {
                    parent_of.insert(i, p.nid.clone());
                }
                break;
            }
        }
    }
    let mut kids: HashMap<Option<String>, Vec<usize>> = HashMap::new();
    kids.insert(None, Vec::new());
    for i in 0..inst.len() {
        let p = parent_of.get(&i).filter(|p| !p.is_empty()).cloned();
        kids.entry(p).or_default().push(i);
    }
    let screen = jsonv::js_string(contract.get("screen"));
    let revision = contract.get("revision").cloned().unwrap_or(Json::Null);
    let mut losses = vec![
        format!(
            "Measured contract {screen} revision {}, state {sid}. Geometry is in artboard (design) pixels.",
            jsonv::js_string(Some(&revision))
        ),
        "Live screen elements have no TurboUX control type: the type is derived from the component name.".to_owned(),
        "Pictures, fonts, gradients, shadows and animations are not embedded. Only solid colors, font size and radius are carried.".to_owned(),
        "Hidden elements and element IDs with no instance in this state are left out.".to_owned(),
    ];
    let mut b = Builder {
        inst: &inst,
        kids,
        overflow: 0,
        screen: screen.clone(),
    };
    let children = b.build(None, 0)?;
    if b.overflow > 0 {
        losses.push(format!(
            "{} level(s) had more than {MAX_CHILDREN} nodes: they are split into derived groups named \"~part<n>\".",
            b.overflow
        ));
    }
    let sha = contract.get("source").and_then(|x| x.get("sha256"));
    Ok(Obj::new()
        .set("format", s(SCENE_FORMAT))
        .set("version", Json::from(1u64))
        .set("coordinateSpace", s("artboard"))
        .set("projectId", s(opts.project_id))
        .set("baseRevision", revision.clone())
        .set("viewport", opts.viewport.clone())
        .set("tokens", opts.tokens.clone())
        .set("gridPresets", Json::Array(Vec::new()))
        .set(
            "nodes",
            Json::Array(vec![Obj::new()
                .set("id", s(&screen))
                .set("type", s("frame"))
                .set(
                    "name",
                    s(opts.title.filter(|t| !t.is_empty()).unwrap_or(&screen)),
                )
                .set("grid", Json::Null)
                .set("children", Json::Array(children))
                .build()]),
        )
        .set("losses", Json::Array(losses.iter().map(|l| s(l)).collect()))
        .set(
            "source",
            Obj::new()
                .set("kind", s("contract"))
                .set("screen", s(&screen))
                .set("revision", revision)
                .set("state", s(&sid))
                .set("date", contract.get("date").cloned().unwrap_or(Json::Null))
                .set(
                    "sha256",
                    if truthy(sha) {
                        sha.cloned().unwrap_or(Json::Null)
                    } else {
                        Json::Null
                    },
                ),
        )
        .build())
}

type Frame<'a> = (&'a [Json], usize, usize, String);

fn enter<'a>(
    items: Option<&'a Json>,
    depth: usize,
    at: String,
    stack: &mut Vec<Frame<'a>>,
    errs: &mut Vec<String>,
) {
    match items.and_then(Json::as_array) {
        Some(list) if list.len() <= MAX_CHILDREN && depth <= MAX_DEPTH => {
            stack.push((list.as_slice(), 0, depth, at));
        }
        _ => errs.push(format!(
            "{at}: children must be an array of at most {MAX_CHILDREN}, depth {MAX_DEPTH}"
        )),
    }
}

/// The structural checks of the scene importer. An empty list means valid.
pub fn validate_scene(scene: &Json) -> Vec<String> {
    let mut errs = Vec::new();
    let format_ok = jsonv::get_str(scene, "format") == Some(SCENE_FORMAT)
        && scene.get("version").and_then(Json::as_f64) == Some(1.0);
    if !format_ok {
        return vec!["format must be turboui-scene version 1".to_owned()];
    }
    if let Some(cs) = scene.get("coordinateSpace") {
        if cs.as_str() != Some("artboard") {
            errs.push("coordinateSpace must be artboard".to_owned());
        }
    }
    let nodes = scene.get("nodes").and_then(Json::as_array);
    if nodes.is_none_or(|n| n.len() > MAX_FRAMES) {
        errs.push(format!(
            "nodes must be an array of at most {MAX_FRAMES} frames"
        ));
    }
    if let Some(l) = scene.get("losses") {
        let ok = l.as_array().is_some_and(|a| {
            a.len() <= MAX_LOSSES
                && a.iter()
                    .all(|x| x.as_str().is_some_and(|t| crate::js::js_len(t) <= MAX_LOSS))
        });
        if !ok {
            errs.push("losses must be short strings".to_owned());
        }
    }
    let mut seen: HashSet<String> = HashSet::new();
    let check_box = |n: &Json, at: &str, errs: &mut Vec<String>| match n.get("box") {
        None | Some(Json::Null) => {}
        Some(b) => {
            let ok = ["x", "y", "width", "height"]
                .iter()
                .all(|k| b.get(k).and_then(Json::as_f64).is_some_and(f64::is_finite));
            if !ok {
                errs.push(format!("{at}: box needs finite x, y, width, height"));
            }
        }
    };
    // Pre-order walk with an explicit stack (no recursion on input depth), in the order of
    // the recursive reference, so the messages come in the same order.
    for f in nodes.map_or(&[][..], Vec::as_slice) {
        if jsonv::get_str(f, "type") != Some("frame") {
            errs.push("each top node must be a frame".to_owned());
            continue;
        }
        let id = jsonv::js_string(f.get("id"));
        if !seen.insert(id.clone()) {
            errs.push(format!("duplicate scene ID {id}"));
        }
        let mut stack: Vec<Frame<'_>> = Vec::new();
        enter(f.get("children"), 0, id, &mut stack, &mut errs);
        while let Some((list, i, depth, at)) = stack.pop() {
            let Some(it) = list.get(i) else { continue };
            stack.push((list, i + 1, depth, at.clone()));
            let Some(iid) = it
                .get("id")
                .and_then(Json::as_str)
                .filter(|x| !x.is_empty())
            else {
                errs.push(format!("{at}: a node has no id"));
                continue;
            };
            if !seen.insert(iid.to_owned()) {
                errs.push(format!("duplicate scene ID {iid}"));
            }
            check_box(it, iid, &mut errs);
            if it.get("children").is_some() {
                enter(
                    it.get("children"),
                    depth + 1,
                    iid.to_owned(),
                    &mut stack,
                    &mut errs,
                );
            }
        }
    }
    errs
}

/// Count of the nodes under the first frame.
pub fn count_nodes(scene: &Json) -> usize {
    let mut n = 0;
    let mut stack: Vec<&Json> = get_list(scene, "nodes")
        .first()
        .map(|f| get_list(f, "children").iter().collect())
        .unwrap_or_default();
    while let Some(x) = stack.pop() {
        n += 1;
        stack.extend(get_list(x, "children"));
    }
    n
}

/// Flat token map `name -> value` of `tokens/tokens.json` (`tokenMap`).
pub fn token_map(registry: Option<&Json>) -> Json {
    let mut out = Obj::new();
    if let Some(groups) = registry
        .and_then(|r| r.get("groups"))
        .and_then(Json::as_object)
    {
        for list in groups.values() {
            for t in list.as_array().map_or(&[][..], Vec::as_slice) {
                if let Some(name) = t.get("name").filter(|v| truthy(Some(v))) {
                    out.put(
                        &jsonv::js_string(Some(name)),
                        t.get("value").cloned().unwrap_or(Json::Null),
                    );
                }
            }
        }
    }
    out.build()
}

/// All nodes of a scene with a box, flattened (`flattenScene`).
pub fn flatten_scene(scene: &Json) -> Vec<Json> {
    let mut out = Vec::new();
    // (node list, depth), depth first in document order; bounded by MAX_DEPTH levels.
    let mut stack: Vec<(&[Json], usize, usize)> = Vec::new();
    for f in get_list(scene, "nodes") {
        stack.push((get_list(f, "children"), 0, 0));
        while let Some((items, depth, at)) = stack.pop() {
            let Some(it) = items.get(at) else { continue };
            stack.push((items, depth, at + 1));
            if let Some(b) = it.get("box").filter(|v| truthy(Some(v))) {
                out.push(
                    Obj::new()
                        .set("id", it.get("id").cloned().unwrap_or(Json::Null))
                        .set(
                            "name",
                            if truthy(it.get("name")) {
                                it.get("name").cloned().unwrap_or(Json::Null)
                            } else {
                                s("")
                            },
                        )
                        .set("type", it.get("type").cloned().unwrap_or(Json::Null))
                        .set("box", b.clone())
                        .set(
                            "preset",
                            match it.get("preset") {
                                None | Some(Json::Null) => Json::Null,
                                Some(p) => p.clone(),
                            },
                        )
                        .set(
                            "appearance",
                            if truthy(it.get("appearance")) {
                                it.get("appearance").cloned().unwrap_or(Json::Null)
                            } else {
                                Json::Null
                            },
                        )
                        .set("depth", int(depth))
                        .build(),
                );
            }
            if depth < crate::scene::MAX_LAYER_DEPTH {
                stack.push((get_list(it, "children"), depth + 1, 0));
            }
        }
    }
    out
}

/// Depth limit of a flattened layer tree (the layer files are bounded by the service too).
pub const MAX_LAYER_DEPTH: usize = 64;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors_to_hex() {
        let _ = rgb_re();
        assert_eq!(
            css_color_to_hex(Some("rgb(1, 2, 3)")).as_deref(),
            Some("#010203")
        );
        assert_eq!(css_color_to_hex(Some("rgba(255, 0, 0, 0)")), None);
        assert_eq!(
            css_color_to_hex(Some("#ABCDEF")).as_deref(),
            Some("#abcdef")
        );
        assert_eq!(css_color_to_hex(Some("blue")), None);
        assert_eq!(css_color_to_hex(None), None);
    }

    #[test]
    fn hostile_scene_documents_give_errors() {
        assert_eq!(validate_scene(&Json::Null).len(), 1);
        let deep = {
            let mut n = Obj::new().set("id", s("leaf")).build();
            for i in 0..200 {
                n = Obj::new()
                    .set("id", s(&format!("n{i}")))
                    .set("children", Json::Array(vec![n]))
                    .build();
            }
            n
        };
        let scene = Obj::new()
            .set("format", s(SCENE_FORMAT))
            .set("version", Json::from(1u64))
            .set(
                "nodes",
                Json::Array(vec![Obj::new()
                    .set("id", s("f"))
                    .set("type", s("frame"))
                    .set("children", Json::Array(vec![deep]))
                    .build()]),
            )
            .build();
        let errs = validate_scene(&scene);
        assert!(errs.iter().any(|e| e.contains("depth 40")));
        assert!(flatten_scene(&scene).len() <= MAX_LAYER_DEPTH + 2);
    }
}
