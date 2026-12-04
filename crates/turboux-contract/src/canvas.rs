//! Canvas document of a live project (`canvas-doc.mjs` of the reference) and the seeded frame
//! layout (`liveSeedLayout` of `src/live-layout.js`, the twin of the frontend).
//!
//! The document is a definition of the canvas schema of the application: one frame per flow
//! screen, one action and one control per route. The seeded positions must equal the
//! positions of the frontend function: the same arithmetic in the same order.

use std::collections::{HashMap, HashSet};

use turboux_core::json::Json;

use crate::js;
use crate::jsonv::{self, get_list, num, s, truthy, Obj};
use crate::{Error, Result};

/// Largest canvas document: 256 KiB.
pub const MAX_CANVAS_BYTES: usize = 256 * 1024;
/// Most screens of the canvas schema.
pub const MAX_SCREENS: usize = 60;
/// Most actions of the canvas schema.
pub const MAX_ACTIONS: usize = 160;

/// Sizes of the seeded layout (`LIVE_LAYOUT`).
#[derive(Debug, Clone, Copy)]
pub struct LayoutOptions {
    /// Frame width.
    pub frame_w: f64,
    /// Frame height.
    pub frame_h: f64,
    /// Gap between frames, horizontal.
    pub gap_x: f64,
    /// Gap between frames, vertical.
    pub gap_y: f64,
    /// Lane header height.
    pub lane_head: f64,
    /// Lane padding.
    pub lane_pad: f64,
    /// Gap between lane blocks, horizontal.
    pub lane_gap_x: f64,
    /// Gap between lane blocks, vertical.
    pub lane_gap_y: f64,
    /// Aspect of the window to fit.
    pub aspect: f64,
    /// Most columns of a shelf.
    pub max_columns: usize,
}

impl Default for LayoutOptions {
    fn default() -> Self {
        LayoutOptions {
            frame_w: 480.0,
            frame_h: 310.0,
            gap_x: 36.0,
            gap_y: 40.0,
            lane_head: 40.0,
            lane_pad: 16.0,
            lane_gap_x: 72.0,
            lane_gap_y: 72.0,
            aspect: 1.45,
            max_columns: 16,
        }
    }
}

/// The graph of [`live_seed_layout`].
#[derive(Debug, Clone, Default)]
pub struct Graph {
    /// Start screen.
    pub start: Option<String>,
    /// Screens: (ID, group).
    pub screens: Vec<(String, String)>,
    /// Links: (from, to, has a kind).
    pub edges: Vec<(String, String, bool)>,
    /// Group IDs in order.
    pub groups: Vec<String>,
}

/// Result of [`live_seed_layout`].
#[derive(Debug, Clone, PartialEq)]
pub struct SeedLayout {
    /// Frame positions, in placement order.
    pub positions: Vec<(String, f64, f64)>,
    /// Lane blocks: (group, x, y, width, height).
    pub lanes: Vec<(String, f64, f64, f64, f64)>,
    /// Width.
    pub width: f64,
    /// Height.
    pub height: f64,
}

impl SeedLayout {
    /// `{ positions, lanes, width, height }` as the JSON of the reference.
    pub fn to_json(&self) -> Json {
        Obj::new()
            .set("positions", self.positions_json())
            .set("lanes", self.lanes_json())
            .set("width", num(self.width))
            .set("height", num(self.height))
            .build()
    }
    /// `{ id: { x, y } }`.
    pub fn positions_json(&self) -> Json {
        Json::Object(
            self.positions
                .iter()
                .map(|(id, x, y)| {
                    (
                        id.as_str().into(),
                        Obj::new().set("x", num(*x)).set("y", num(*y)).build(),
                    )
                })
                .collect(),
        )
    }
    /// `[{ group, x, y, width, height }]`.
    pub fn lanes_json(&self) -> Json {
        Json::Array(
            self.lanes
                .iter()
                .map(|(g, x, y, w, h)| {
                    Obj::new()
                        .set("group", s(g))
                        .set("x", num(*x))
                        .set("y", num(*y))
                        .set("width", num(*w))
                        .set("height", num(*h))
                        .build()
                })
                .collect(),
        )
    }
}

struct Block {
    lane: usize,
    rows: f64,
    columns: f64,
    x: f64,
    y: f64,
}

/// Seeded frame positions (`liveSeedLayout`): one block per group in group order on wrapped
/// shelves, the frames of a block in rows, the block shape chosen so the whole project fits a
/// window of the given aspect at the largest zoom.
#[allow(clippy::cast_precision_loss, clippy::too_many_lines)]
pub fn live_seed_layout(g: &Graph, o: &LayoutOptions) -> SeedLayout {
    let screens = &g.screens;
    if screens.is_empty() {
        return SeedLayout {
            positions: Vec::new(),
            lanes: Vec::new(),
            width: 0.0,
            height: 0.0,
        };
    }
    let ids: HashSet<&str> = screens.iter().map(|x| x.0.as_str()).collect();
    let edges: Vec<&(String, String, bool)> = g
        .edges
        .iter()
        .filter(|e| ids.contains(e.0.as_str()) && ids.contains(e.1.as_str()) && e.0 != e.1)
        .collect();
    let mut next: HashMap<&str, Vec<&str>> =
        screens.iter().map(|x| (x.0.as_str(), Vec::new())).collect();
    for pass in [false, true] {
        for e in &edges {
            if e.2 == pass {
                if let Some(l) = next.get_mut(e.0.as_str()) {
                    l.push(e.1.as_str());
                }
            }
        }
    }
    let mut rank: HashMap<&str, usize> = HashMap::new();
    let mut queue: std::collections::VecDeque<&str> = std::collections::VecDeque::new();
    fn visit<'a>(
        ids: &HashSet<&'a str>,
        id: &str,
        rank: &mut HashMap<&'a str, usize>,
        queue: &mut std::collections::VecDeque<&'a str>,
    ) {
        if let Some(k) = ids.get(id) {
            if !rank.contains_key(k) {
                let n = rank.len();
                rank.insert(k, n);
                queue.push_back(k);
            }
        }
    }
    let first = g
        .start
        .as_deref()
        .filter(|x| ids.contains(x))
        .or_else(|| screens.first().map(|x| x.0.as_str()))
        .unwrap_or("");
    visit(&ids, first, &mut rank, &mut queue);
    for (id, _) in screens {
        while let Some(a) = queue.pop_front() {
            for to in next.get(a).cloned().unwrap_or_default() {
                visit(&ids, to, &mut rank, &mut queue);
            }
        }
        visit(&ids, id, &mut rank, &mut queue);
    }
    let mut order: Vec<&str> = Vec::new();
    for gr in g
        .groups
        .iter()
        .map(String::as_str)
        .chain(screens.iter().map(|x| x.1.as_str()))
    {
        if !order.contains(&gr) {
            order.push(gr);
        }
    }
    let mut lanes: Vec<(&str, Vec<&str>)> = order
        .iter()
        .map(|gr| {
            let mut l: Vec<&str> = screens
                .iter()
                .filter(|x| x.1 == *gr)
                .map(|x| x.0.as_str())
                .collect();
            l.sort_by_key(|id| rank.get(id).copied().unwrap_or(usize::MAX));
            (*gr, l)
        })
        .filter(|l| !l.1.is_empty())
        .collect();
    if let Some(start) = g.start.as_deref() {
        if let Some(i) = lanes.iter().position(|l| l.1.contains(&start)) {
            if i > 0 {
                let l = lanes.remove(i);
                lanes.insert(0, l);
            }
        }
    }
    let cell_w = o.frame_w + o.gap_x;
    let cell_h = o.frame_h + o.gap_y;
    let block_w = |c: f64| c * cell_w - o.gap_x + 2.0 * o.lane_pad;
    let block_h = |r: f64| o.lane_head + r * cell_h - o.gap_y + o.lane_pad;
    let pack = |max_columns: f64, min_rows: f64| -> (Vec<Block>, f64, f64, f64) {
        let mut blocks: Vec<Block> = lanes
            .iter()
            .enumerate()
            .map(|(i, l)| {
                let n = l.1.len() as f64;
                let mut rows = n.min(min_rows.max((n / max_columns).ceil()));
                let columns = (n / rows).ceil();
                rows = (n / columns).ceil();
                Block {
                    lane: i,
                    rows,
                    columns,
                    x: 0.0,
                    y: 0.0,
                }
            })
            .collect();
        let (mut x, mut y, mut used, mut shelf, mut width) = (0.0, 0.0, 0.0, 0.0, 0.0f64);
        for b in &mut blocks {
            if used != 0.0 && used + b.columns > max_columns {
                y += block_h(shelf) + o.lane_gap_y;
                x = 0.0;
                used = 0.0;
                shelf = 0.0;
            }
            b.x = x;
            b.y = y;
            x += block_w(b.columns) + o.lane_gap_x;
            used += b.columns;
            shelf = f64::max(shelf, b.rows);
            width = width.max(x - o.lane_gap_x);
        }
        let height = y + block_h(shelf);
        let zoom = f64::min(o.aspect / width, 1.0 / height);
        (blocks, width, height, zoom)
    };
    let mut best: Option<(Vec<Block>, f64, f64, f64)> = None;
    let max_c = o.max_columns.min(screens.len());
    for columns in 1..=max_c {
        for rows in 1..=4 {
            let cand = pack(columns as f64, f64::from(rows));
            if best.as_ref().is_none_or(|b| cand.3 > b.3 * 1.0001) {
                best = Some(cand);
            }
        }
    }
    let Some((blocks, width, height, _)) = best else {
        return SeedLayout {
            positions: Vec::new(),
            lanes: Vec::new(),
            width: 0.0,
            height: 0.0,
        };
    };
    let mut positions: Vec<(String, f64, f64)> = Vec::new();
    for b in &blocks {
        let Some(l) = lanes.get(b.lane) else { continue };
        for (index, id) in l.1.iter().enumerate() {
            let i = index as f64;
            let x = b.x + o.lane_pad + (i % b.columns) * cell_w;
            let y = b.y + o.lane_head + (i / b.columns).floor() * cell_h;
            match positions.iter_mut().find(|p| p.0 == *id) {
                Some(p) => {
                    p.1 = x;
                    p.2 = y;
                }
                None => positions.push(((*id).to_owned(), x, y)),
            }
        }
    }
    SeedLayout {
        lanes: blocks
            .iter()
            .filter_map(|b| {
                lanes.get(b.lane).map(|l| {
                    (
                        l.0.to_owned(),
                        b.x,
                        b.y,
                        block_w(b.columns),
                        block_h(b.rows),
                    )
                })
            })
            .collect(),
        positions,
        width,
        height,
    }
}

/// The graph of a flow tree (`seedPositions`).
pub fn flow_graph(flow: &Json) -> Graph {
    let text = |v: Option<&Json>| match v {
        Some(x) if truthy(Some(x)) => jsonv::js_string(Some(x)),
        _ => String::new(),
    };
    Graph {
        start: flow.get("start").and_then(Json::as_str).map(str::to_owned),
        screens: get_list(flow, "screens")
            .iter()
            .filter(|x| x.get("id").and_then(Json::as_str).is_some())
            .map(|x| (jsonv::js_string(x.get("id")), text(x.get("group"))))
            .collect(),
        edges: get_list(flow, "edges")
            .iter()
            .filter(|e| matches!(e, Json::Object(_)))
            .map(|e| {
                (
                    jsonv::js_string(e.get("from")),
                    jsonv::js_string(e.get("to")),
                    truthy(e.get("kind")),
                )
            })
            .collect(),
        groups: get_list(flow, "groups")
            .iter()
            .map(|x| jsonv::js_string(x.get("id")))
            .collect(),
    }
}

// ---------------------------------------------------------------------------------------------
// Document

fn is_js_ws(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

/// `cut(s, n)`: white space runs as one space, trimmed, at most `n` characters with `...`.
fn cut(v: Option<&Json>, n: usize) -> String {
    let raw = match v {
        None | Some(Json::Null) => String::new(),
        other => jsonv::js_string(other),
    };
    let mut t = String::with_capacity(raw.len());
    let mut ws = false;
    for c in raw.chars() {
        if is_js_ws(c) {
            ws = true;
        } else {
            if ws && !t.is_empty() {
                t.push(' ');
            }
            ws = false;
            t.push(c);
        }
    }
    if js::js_len(&t) > n {
        let head = js::head16(&t, n.saturating_sub(3)).trim_end_matches(is_js_ws);
        format!("{head}...")
    } else {
        t
    }
}

fn text(v: Option<&Json>, n: usize, fallback: &str) -> String {
    let c = cut(v, n);
    if c.is_empty() {
        fallback.to_owned()
    } else {
        c
    }
}

fn text_s(v: &str, n: usize, fallback: &str) -> String {
    text(Some(&s(v)), n, fallback)
}

fn check_id(id: Option<&Json>, what: &str) -> Result<String> {
    let ok = id.and_then(Json::as_str).filter(|t| {
        if t.len() > 80 || !t.starts_with(|c: char| c.is_ascii_lowercase()) {
            return false;
        }
        let b = t.as_bytes();
        let mut prev_sep = false;
        for (i, &c) in b.iter().enumerate() {
            let sep = matches!(c, b'.' | b'_' | b'-');
            if sep {
                if prev_sep || i + 1 == b.len() {
                    return false;
                }
            } else if !(c.is_ascii_lowercase() || c.is_ascii_digit()) {
                return false;
            }
            prev_sep = sep;
        }
        true
    });
    ok.map(str::to_owned).ok_or_else(|| {
        Error::fail(format!(
            "{what} \"{}\" is not a valid canvas ID (lower case, digits, . _ - separators)",
            jsonv::js_string(id)
        ))
    })
}

fn patterns(sc: &Json) -> Vec<Json> {
    match sc.get("pattern") {
        Some(Json::Array(a)) => a.clone(),
        v if truthy(v) => vec![v.cloned().unwrap_or(Json::Null)],
        _ => vec![s("unknown")],
    }
}

/// Options of [`build_canvas_doc`].
pub struct CanvasOptions<'a> {
    /// Each screen gets the `live` field and a reference picture.
    pub live_field: bool,
    /// States that have a golden picture; `None`: all.
    pub thumbs: Option<&'a HashSet<String>>,
    /// URL prefix of the live routes (default `/live/<project id>`).
    pub base: Option<&'a str>,
}

impl Default for CanvasOptions<'_> {
    fn default() -> Self {
        CanvasOptions {
            live_field: true,
            thumbs: None,
            base: None,
        }
    }
}

/// A canvas document and its side facts.
#[derive(Debug, Clone)]
pub struct CanvasDoc {
    /// The definition (working document of the application).
    pub doc: Json,
    /// Skipped routes and removed details.
    pub warnings: Vec<String>,
    /// JSON size of the document.
    pub bytes: usize,
    /// Seeded frame positions and lane blocks.
    pub layout: SeedLayout,
}

/// Builds the canvas document of a project flow (`buildCanvasDoc`). `project` is
/// `project.json`, `flow` is `flow.json`, `states` the list of `states.json`, `summary` the
/// summary of the live service (`{ screens: [{ id, defaultState, evidence, states }] }`).
///
/// Fails when an ID is not a canvas ID, the flow has no screen or too many, or the document
/// is too large.
#[allow(clippy::too_many_lines)]
pub fn build_canvas_doc(
    project: &Json,
    flow: &Json,
    states: &[Json],
    summary: Option<&Json>,
    opts: &CanvasOptions<'_>,
) -> Result<CanvasDoc> {
    let pid = check_id(project.get("id"), "project id")?;
    let screens = get_list(flow, "screens");
    if screens.is_empty() {
        return Err(Error::fail("flow.json has no screens"));
    }
    if screens.len() > MAX_SCREENS {
        return Err(Error::fail(format!(
            "flow.json has {} screens; the canvas schema allows {MAX_SCREENS}",
            screens.len()
        )));
    }
    let mut ids: HashSet<String> = HashSet::new();
    for sc in screens {
        ids.insert(check_id(sc.get("id"), "screen id")?);
    }
    let group_key = |v: Option<&Json>| jsonv::js_stringify(v);
    let mut group_order: Vec<String> = Vec::new();
    for gk in get_list(flow, "groups")
        .iter()
        .map(|g| group_key(g.get("id")))
        .chain(screens.iter().map(|sc| group_key(sc.get("group"))))
    {
        if !group_order.contains(&gk) {
            group_order.push(gk);
        }
    }
    let mut ordered: Vec<&Json> = screens.iter().collect();
    ordered.sort_by_key(|sc| {
        group_order
            .iter()
            .position(|g| *g == group_key(sc.get("group")))
            .unwrap_or(usize::MAX)
    });
    let first_id = jsonv::js_string(screens.first().and_then(|x| x.get("id")));
    let start = flow
        .get("start")
        .and_then(Json::as_str)
        .filter(|x| ids.contains(*x))
        .map_or(first_id, str::to_owned);
    let group_title: HashMap<String, Json> = get_list(flow, "groups")
        .iter()
        .map(|g| {
            let t = g
                .get("title")
                .filter(|v| truthy(Some(v)))
                .or_else(|| g.get("id"));
            (group_key(g.get("id")), t.cloned().unwrap_or(Json::Null))
        })
        .collect();
    let state_title: HashMap<String, String> = states
        .iter()
        .map(|st| {
            let id = jsonv::js_string(st.get("id"));
            let t = match st.get("title") {
                Some(v) if truthy(Some(v)) => jsonv::js_string(Some(v)),
                _ => id.clone(),
            };
            (id, t)
        })
        .collect();
    let sum: HashMap<String, &Json> = summary
        .map(|x| get_list(x, "screens"))
        .unwrap_or(&[])
        .iter()
        .map(|x| (jsonv::js_string(x.get("id")), x))
        .collect();
    let prefix = opts
        .base
        .map_or_else(|| format!("/live/{pid}"), str::to_owned);
    let vw = project.get("viewport");
    let stage = project.get("stage");
    let dim = |k: &str, vk: &str| -> f64 {
        let d = stage.and_then(|st| st.get(k));
        match jsonv::integer(d) {
            Some(v) => v,
            None => {
                let v = vw.and_then(|x| x.get(vk));
                if truthy(v) {
                    v.and_then(Json::as_f64).unwrap_or(f64::NAN)
                } else if vk == "width" {
                    1920.0
                } else {
                    1080.0
                }
            }
        }
    };
    let width = dim("designWidth", "width");
    let height = dim("designHeight", "height");
    let mut warnings: Vec<String> = Vec::new();
    let state_list = |sc: &Json| -> Vec<(String, String)> {
        let id = jsonv::js_string(sc.get("id"));
        let from_sum = sum
            .get(&id)
            .and_then(|x| x.get("states"))
            .and_then(Json::as_array);
        match from_sum {
            Some(list) => list
                .iter()
                .map(|st| match st {
                    Json::String(t) => (
                        t.to_string(),
                        state_title
                            .get(t.as_ref())
                            .cloned()
                            .unwrap_or_else(|| t.to_string()),
                    ),
                    other => {
                        let sid = jsonv::js_string(other.get("id"));
                        let t = match other.get("title") {
                            Some(v) if truthy(Some(v)) => jsonv::js_string(Some(v)),
                            _ => state_title
                                .get(&sid)
                                .cloned()
                                .unwrap_or_else(|| sid.clone()),
                        };
                        (sid, t)
                    }
                })
                .collect(),
            None => get_list(sc, "states")
                .iter()
                .map(|x| {
                    let sid = jsonv::js_string(Some(x));
                    let t = state_title
                        .get(&sid)
                        .cloned()
                        .unwrap_or_else(|| sid.clone());
                    (sid, t)
                })
                .collect(),
        }
    };
    let mut out: Vec<(String, Obj, usize)> = Vec::new();
    for sc in &ordered {
        let id = jsonv::js_string(sc.get("id"));
        let list = state_list(sc);
        let sm = sum.get(&id);
        let default_from_sum = sm
            .and_then(|x| x.get("defaultState"))
            .filter(|v| truthy(Some(v)))
            .map(|v| jsonv::js_string(Some(v)));
        let sdef = sc.get("default");
        let def = default_from_sum
            .or_else(|| {
                let d = jsonv::js_string(sdef);
                if sdef.is_some() && list.iter().any(|x| x.0 == d) {
                    Some(d)
                } else {
                    list.first().map(|x| x.0.clone())
                }
            })
            .filter(|d| !d.is_empty());
        let evidence_level = sm
            .and_then(|x| x.get("evidence"))
            .filter(|v| truthy(Some(v)));
        let pats: Vec<String> = patterns(sc)
            .iter()
            .map(|p| jsonv::js_string(Some(p)))
            .collect();
        let lane_v = group_title
            .get(&group_key(sc.get("group")))
            .filter(|v| truthy(Some(v)))
            .cloned()
            .or_else(|| sc.get("group").cloned());
        let mut o = Obj::new()
            .set("id", s(&id))
            .set("kind", s(if id == start { "screen" } else { "menu" }))
            .set("title", s(&text(sc.get("title"), 200, &id)))
            .set(
                "description",
                s(&text(
                    sc.get("note"),
                    400,
                    &format!(
                        "Live screen. {} state(s). Pattern {}.",
                        list.len(),
                        pats.join(", ")
                    ),
                )),
            )
            .set("lane", s(&text(lane_v.as_ref(), 50, "Ungrouped")))
            .set(
                "evidence",
                Obj::new()
                    .set("status", s("proposed"))
                    .set("method", s("source-review"))
                    .set(
                        "note",
                        s(&text_s(
                            &format!(
                                "Routes from flow.json (derived from the mockup sources).{}",
                                evidence_level.map_or_else(String::new, |e| format!(
                                    " Tracker evidence {}.",
                                    jsonv::js_string(Some(e))
                                ))
                            ),
                            400,
                            "Routes from flow.json.",
                        )),
                    ),
            )
            .set("controls", Json::Array(Vec::new()));
        if let (true, Some(def)) = (opts.live_field, &def) {
            o.put(
                "live",
                Obj::new()
                    .set("project", s(&pid))
                    .set("screen", s(&id))
                    .set("defaultState", s(def))
                    .set(
                        "states",
                        Json::Array(
                            list.iter()
                                .take(64)
                                .map(|(i, t)| Obj::new().set("id", s(i)).set("title", s(t)).build())
                                .collect(),
                        ),
                    )
                    .set(
                        "pattern",
                        Json::Array(patterns(sc).into_iter().take(8).collect()),
                    ),
            );
            if opts.thumbs.is_none_or(|t| t.contains(def)) {
                let title = match sc.get("title") {
                    Some(v) if truthy(Some(v)) => jsonv::js_string(Some(v)),
                    _ => id.clone(),
                };
                let st_title = state_title.get(def).cloned().unwrap_or_else(|| def.clone());
                o.put(
                    "reference",
                    Obj::new()
                        .set("image", s(&format!("{prefix}/thumb/{def}.png")))
                        .set("alt", s(&text_s(&format!("{title}, state {st_title}"), 200, &id)))
                        .set("width", num(width))
                        .set("height", num(height))
                        .set(
                            "evidence",
                            Obj::new()
                                .set("status", s("observed"))
                                .set("method", s("browser-replay"))
                                .set(
                                    "note",
                                    s(&text_s(
                                        &format!("Golden picture of state {def}, captured from the live mockup."),
                                        400,
                                        "Golden picture.",
                                    )),
                                ),
                        )
                        .set("hotspots", Json::Array(Vec::new())),
                );
            }
        }
        out.push((id, o, 0));
    }
    let mut actions: Vec<Json> = Vec::new();
    for (i, e) in get_list(flow, "edges").iter().enumerate() {
        let from = jsonv::js_string(e.get("from"));
        let to = jsonv::js_string(e.get("to"));
        let at = out
            .iter()
            .position(|x| x.0 == from && e.get("from").is_some());
        let Some(at) = at.filter(|_| ids.contains(&to)) else {
            warnings.push(format!(
                "edge {} ({from} -> {to}): unknown screen, skipped",
                i + 1
            ));
            continue;
        };
        let action_id = format!("route.{}", i + 1);
        let action = Obj::new()
            .set("id", s(&action_id))
            .set("label", s(&text(e.get("via"), 80, &format!("To {to}"))))
            .set(
                "rules",
                Json::Array(vec![Obj::new()
                    .set(
                        "effects",
                        Json::Array(vec![Obj::new()
                            .set("type", s("visit"))
                            .set("screen", s(&to))
                            .build()]),
                    )
                    .build()]),
            )
            .build();
        actions.push(action);
        let Some((fid, fo, ncontrols)) = out.get_mut(at) else {
            continue;
        };
        let kind = e.get("kind");
        let kind_s = jsonv::get_str(e, "kind");
        if kind_s == Some("back") && !fo.0.contains_key("back") {
            fo.put("back", s(&action_id));
            continue;
        }
        if kind_s == Some("global") && !fo.0.contains_key("pause") {
            fo.put("pause", s(&action_id));
            continue;
        }
        if *ncontrols >= 40 {
            warnings.push(format!(
                "edge {}: screen \"{fid}\" has more than 40 routes; not drawn",
                i + 1
            ));
            actions.pop();
            continue;
        }
        let prefix_kind = if truthy(kind) {
            format!("[{}] ", jsonv::js_string(kind))
        } else {
            String::new()
        };
        let via = e
            .get("via")
            .filter(|v| truthy(Some(v)))
            .map_or_else(|| format!("To {to}"), |v| jsonv::js_string(Some(v)));
        *ncontrols += 1;
        let mut control = Obj::new()
            .set("id", s(&format!("{fid}.route-{ncontrols}")))
            .set("type", s("button"))
            .set(
                "label",
                s(&text_s(&format!("{prefix_kind}{via}"), 200, &to)),
            )
            .set("action", s(&action_id));
        let input = e.get("input").filter(|v| truthy(Some(v)));
        let note = e.get("note").filter(|v| truthy(Some(v)));
        if input.is_some() || note.is_some() {
            let parts: Vec<String> = [
                input.map(|x| format!("Input: {}", jsonv::js_string(Some(x)))),
                note.map(|x| jsonv::js_string(Some(x))),
            ]
            .into_iter()
            .flatten()
            .collect();
            control.put("detail", s(&text_s(&parts.join(". "), 400, "Route")));
        }
        if let Some(Json::Array(c)) = fo.0.get_mut("controls") {
            c.push(control.build());
        }
    }
    if actions.len() > MAX_ACTIONS {
        return Err(Error::fail(format!(
            "flow.json has {} routes; the canvas schema allows {MAX_ACTIONS} actions",
            actions.len()
        )));
    }
    let mut screens_json: Vec<Json> = Vec::with_capacity(out.len());
    for (_, mut o, _) in out {
        let first =
            o.0.get("controls")
                .and_then(Json::as_array)
                .and_then(|c| c.first())
                .and_then(|c| c.get("id"))
                .cloned();
        if let Some(f) = first {
            o.put("initialFocus", f);
        }
        screens_json.push(o.build());
    }
    let title_v = project.get("title");
    let mut doc = Obj::new()
        .set("version", Json::from(1u64))
        .set("id", s(&pid))
        .set("title", s(&text(title_v, 200, &pid)))
        .set("start", s(&start))
        .set(
            "viewport",
            Obj::new()
                .set("width", num(width.max(320.0).min(3840.0)))
                .set("height", num(height.max(180.0).min(2160.0)))
                .set("safeArea", num(0.06)),
        )
        .set("settings", Json::Array(Vec::new()))
        .set("actions", Json::Array(actions))
        .set("screens", Json::Array(screens_json))
        .build();
    let mut bytes = jsonv::compact(&doc).len();
    if bytes > MAX_CANVAS_BYTES {
        // Details are the least useful text; drop them before giving up.
        if let Some(Json::Array(list)) = doc.as_object_mut().and_then(|m| m.get_mut("screens")) {
            for sc in list {
                if let Some(Json::Array(cs)) =
                    sc.as_object_mut().and_then(|m| m.get_mut("controls"))
                {
                    for c in cs {
                        if let Some(m) = c.as_object_mut() {
                            m.remove("detail");
                        }
                    }
                }
            }
        }
        bytes = jsonv::compact(&doc).len();
        warnings.push("control details removed: the document exceeded 256 KiB".to_owned());
        if bytes > MAX_CANVAS_BYTES {
            return Err(Error::fail(format!(
                "canvas document is {bytes} bytes; the limit is {MAX_CANVAS_BYTES}"
            )));
        }
    }
    let layout = live_seed_layout(&flow_graph(flow), &LayoutOptions::default());
    Ok(CanvasDoc {
        doc,
        warnings,
        bytes,
        layout,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_text() {
        assert!(check_id(Some(&s("menu.main")), "x").is_ok());
        assert!(check_id(Some(&s("Menu")), "x").is_err());
        assert!(check_id(Some(&s("a..b")), "x").is_err());
        assert!(check_id(None, "x").is_err());
        assert_eq!(cut(Some(&s("  a \n b ")), 10), "a b");
        assert_eq!(cut(Some(&s("abcdefghij")), 6), "abc...");
    }

    #[test]
    fn empty_graph() {
        let l = live_seed_layout(&Graph::default(), &LayoutOptions::default());
        assert!(l.positions.is_empty());
    }
}
