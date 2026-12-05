//! Screen flow (`flow-data.mjs` and `flow-page.mjs` of the reference): checks of `flow.json`
//! against `states.json`, the layered layout, and the self-contained flow page.
//!
//! The page embeds the layout function of the reference as JavaScript text (the page lays
//! out the kept screens again when a group filter changes), so the page is byte equal to the
//! page of the reference.

use std::collections::{HashMap, HashSet};

use turboux_core::json::Json;
use turboux_core::model::flow::{Flow, StatesFile};
use turboux_core::model::Document;
use turboux_core::validate::project::{check_flow, FlowCheck};
use turboux_core::validate::MAX_AUTHORED_FILE;

use crate::js::{self, esc_page};
use crate::jsonv::{self, get_list, int, num, s, truthy, Obj};
use crate::project::Project;
use crate::{Error, Result};

/// CSS of the flow page.
pub const FLOW_CSS: &str = include_str!("assets/flow.css");
/// Script of the flow page.
pub const FLOW_SCRIPT: &str = include_str!("assets/flow.js");
/// Source text of the layout function of the reference (embedded in the page).
pub const LAYOUT_SOURCE: &str = include_str!("assets/layout-flow.js");
/// Most screens of a flow that the tools accept.
pub const MAX_SCREENS: usize = 2000;
/// Most edges of a flow that the tools accept.
pub const MAX_EDGES: usize = 20_000;

/// A loaded flow: typed, with its tree (the page embeds the tree as written).
pub struct LoadedFlow {
    /// `flow.json`.
    pub doc: Document<Flow>,
    /// `states.json` states (typed), in order.
    pub states: StatesFile,
    /// The states as written (title and extra keys).
    pub states_tree: Vec<Json>,
}

/// Reads `flow.json` (`loadFlow`) and the states (`readStates`: the `states` name of the
/// manifest, a list or `{ states }`). Fails when the flow is missing or not valid.
pub fn load_flow(project: &Project) -> Result<LoadedFlow> {
    let bytes = project
        .read("flow.json", MAX_AUTHORED_FILE)?
        .ok_or_else(|| Error::fail(format!("no flow.json in {}", project.dir.display())))?;
    let doc = Document::<Flow>::load(&bytes).map_err(|e| Error::fail(format!("flow.json: {e}")))?;
    if doc.value.screens.len() > MAX_SCREENS
        || doc
            .value
            .edges
            .as_ref()
            .is_some_and(|e| e.len() > MAX_EDGES)
    {
        return Err(Error::fail("flow.json: too many screens or edges"));
    }
    let tree = project.read_json(project.states_file(), MAX_AUTHORED_FILE)?;
    let list: Vec<Json> = match &tree {
        None => Vec::new(),
        Some(Json::Array(a)) => a.clone(),
        Some(t) => get_list(t, "states").to_vec(),
    };
    let wrapped = Obj::new().set("states", Json::Array(list.clone())).build();
    let states: StatesFile = turboux_core::json::from_tree(&wrapped, "states.json")?;
    Ok(LoadedFlow {
        doc,
        states,
        states_tree: list,
    })
}

/// Checks the flow (`checkFlow`).
pub fn check(f: &LoadedFlow) -> FlowCheck {
    check_flow(&f.doc.value, &f.states)
}

/// The states of a screen in the order of `states.json`.
pub fn screen_states<'a>(c: &'a FlowCheck, screen: &str) -> &'a [String] {
    c.screen_states.get(screen).map_or(&[], Vec::as_slice)
}

/// The picture state of a screen: its default when it is one of its states, else the first.
pub fn default_state<'a>(f: &Flow, c: &'a FlowCheck, screen: &str) -> Option<&'a str> {
    let def = f
        .screens
        .iter()
        .find(|s| s.id.as_str() == screen)
        .and_then(|s| s.default.as_ref())
        .map(turboux_core::ids::StateId::as_str);
    turboux_core::validate::project::default_state(def, screen_states(c, screen))
}

// ---------------------------------------------------------------------------------------------
// Layout

/// One placed node of [`layout_flow`].
#[derive(Debug, Clone, PartialEq)]
pub struct Node {
    /// Left.
    pub x: f64,
    /// Top.
    pub y: f64,
    /// Column.
    pub col: usize,
    /// Lane (group ID).
    pub lane: String,
    /// Row in its cell.
    pub row: usize,
}

/// One lane of [`layout_flow`].
#[derive(Debug, Clone, PartialEq)]
pub struct Lane {
    /// Group ID.
    pub id: String,
    /// Title.
    pub title: String,
    /// Top.
    pub y: f64,
    /// Height.
    pub h: f64,
}

/// Result of [`layout_flow`].
#[derive(Debug, Clone, PartialEq)]
pub struct Layout {
    /// Nodes by screen ID, in placement order.
    pub nodes: Vec<(String, Node)>,
    /// Lanes.
    pub lanes: Vec<Lane>,
    /// Columns.
    pub cols: usize,
    /// Width.
    pub width: f64,
    /// Height.
    pub height: f64,
}

impl Layout {
    /// The layout as the JSON of the reference objects (`nodes` as an object).
    pub fn to_json(&self) -> Json {
        let nodes: turboux_core::json::ObjectMap = self
            .nodes
            .iter()
            .map(|(id, n)| {
                (
                    id.as_str().into(),
                    Obj::new()
                        .set("x", num(n.x))
                        .set("y", num(n.y))
                        .set("col", int(n.col))
                        .set("lane", s(&n.lane))
                        .set("row", int(n.row))
                        .set("w", num(160.0))
                        .set("h", num(122.0))
                        .build(),
                )
            })
            .collect();
        Obj::new()
            .set("nodes", Json::Object(nodes))
            .set(
                "lanes",
                Json::Array(
                    self.lanes
                        .iter()
                        .map(|l| {
                            Obj::new()
                                .set("id", s(&l.id))
                                .set("title", s(&l.title))
                                .set("y", num(l.y))
                                .set("h", num(l.h))
                                .build()
                        })
                        .collect(),
                ),
            )
            .set("cols", int(self.cols))
            .set("width", num(self.width))
            .set("height", num(self.height))
            .build()
    }
}

/// Layered layout in the grid of (lane, column) (`layoutFlow` with its default sizes).
/// `only`: keep the screens of these groups.
#[allow(clippy::too_many_lines, clippy::cast_precision_loss)]
pub fn layout_flow(flow: &Flow, only: Option<&[String]>) -> Layout {
    const NODE_W: f64 = 160.0;
    const NODE_H: f64 = 122.0;
    const GAP_X: f64 = 46.0;
    const GAP_Y: f64 = 16.0;
    const LANE_GAP: f64 = 30.0;
    const LANE_HEAD: f64 = 28.0;
    let group_of_screen = |g: Option<&String>| g.cloned().unwrap_or_default();
    let screens: Vec<(&str, String)> = flow
        .screens
        .iter()
        .filter(|sc| only.is_none_or(|o| sc.group.as_ref().is_some_and(|g| o.contains(g))))
        .map(|sc| (sc.id.as_str(), group_of_screen(sc.group.as_ref())))
        .collect();
    let ids: HashSet<&str> = screens.iter().map(|x| x.0).collect();
    let all_edges = flow.edges.as_deref().unwrap_or(&[]);
    let edges: Vec<(&str, &str, bool)> = all_edges
        .iter()
        .filter(|e| ids.contains(e.from.as_str()) && ids.contains(e.to.as_str()) && e.from != e.to)
        .map(|e| (e.from.as_str(), e.to.as_str(), e.kind.is_none()))
        .collect();
    let mut out: HashMap<&str, Vec<&str>> = screens.iter().map(|x| (x.0, Vec::new())).collect();
    for (f, t, plain) in &edges {
        if *plain {
            if let Some(l) = out.get_mut(f) {
                l.push(t);
            }
        }
    }
    let mut col: HashMap<&str, usize> = HashMap::new();
    let reached: HashSet<&str> = edges.iter().filter(|e| e.2).map(|e| e.1).collect();
    fn bfs<'a>(
        out: &HashMap<&'a str, Vec<&'a str>>,
        col: &mut HashMap<&'a str, usize>,
        seed: &'a str,
    ) {
        let mut q = std::collections::VecDeque::from([seed]);
        while let Some(a) = q.pop_front() {
            let ca = col.get(a).copied().unwrap_or(0);
            for b in out.get(a).map_or(&[][..], Vec::as_slice) {
                if !col.contains_key(b) {
                    col.insert(b, ca + 1);
                    q.push_back(b);
                }
            }
        }
    }
    if let Some(start) = flow
        .start
        .as_ref()
        .map(turboux_core::ids::ScreenId::as_str)
        .filter(|x| ids.contains(x))
    {
        col.insert(start, 0);
        bfs(&out, &mut col, start);
    }
    loop {
        let mut changed = false;
        for (id, _) in &screens {
            if col.contains_key(id) {
                continue;
            }
            let preds: Vec<usize> = edges
                .iter()
                .filter(|e| e.1 == *id)
                .filter_map(|e| col.get(e.0).map(|c| c + 1))
                .collect();
            if let Some(m) = preds.iter().min() {
                col.insert(id, *m);
                bfs(&out, &mut col, id);
                changed = true;
            }
        }
        if !changed {
            let root = screens
                .iter()
                .find(|x| !col.contains_key(x.0) && !reached.contains(x.0))
                .or_else(|| screens.iter().find(|x| !col.contains_key(x.0)));
            if let Some((id, _)) = root {
                col.insert(id, 0);
                bfs(&out, &mut col, id);
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    let groups = flow.groups.as_deref().unwrap_or(&[]);
    let mut group_order: Vec<String> = groups
        .iter()
        .map(|g| g.id.clone())
        .filter(|g| only.is_none_or(|o| o.contains(g)))
        .collect();
    for (_, g) in &screens {
        if !group_order.contains(g) {
            group_order.push(g.clone());
        }
    }
    let mut cell_order: Vec<(String, usize)> = Vec::new();
    let mut cells: HashMap<(String, usize), Vec<&str>> = HashMap::new();
    for (id, g) in &screens {
        let k = (g.clone(), col.get(id).copied().unwrap_or(0));
        cells
            .entry(k.clone())
            .or_insert_with(|| {
                cell_order.push(k.clone());
                Vec::new()
            })
            .push(id);
    }
    let mut nbr: HashMap<&str, Vec<&str>> = screens.iter().map(|x| (x.0, Vec::new())).collect();
    for (f, t, _) in &edges {
        for (a, b) in [(f, t), (t, f)] {
            if let Some(l) = nbr.get_mut(a) {
                if !l.contains(b) {
                    l.push(b);
                }
            }
        }
    }
    let lane_idx: HashMap<&str, usize> = group_order
        .iter()
        .enumerate()
        .map(|(i, g)| (g.as_str(), i))
        .collect();
    let group_of: HashMap<&str, &str> = screens.iter().map(|(id, g)| (*id, g.as_str())).collect();
    let mut row_of: HashMap<&str, usize> = HashMap::new();
    for k in &cell_order {
        for (i, id) in cells
            .get(k)
            .map_or(&[][..], Vec::as_slice)
            .iter()
            .enumerate()
        {
            row_of.insert(id, i);
        }
    }
    for _ in 0..6 {
        for k in &cell_order {
            let Some(list) = cells.get_mut(k) else {
                continue;
            };
            if list.len() < 2 {
                continue;
            }
            let pos = |id: &str, row_of: &HashMap<&str, usize>| -> f64 {
                let lane = group_of
                    .get(id)
                    .and_then(|g| lane_idx.get(g))
                    .copied()
                    .unwrap_or(0);
                (lane * 100 + row_of.get(id).copied().unwrap_or(0)) as f64
            };
            let bc: HashMap<&str, f64> = list
                .iter()
                .map(|id| {
                    let ns = nbr.get(id).map_or(&[][..], Vec::as_slice);
                    let v = if ns.is_empty() {
                        pos(id, &row_of)
                    } else {
                        ns.iter().fold(0.0, |a, n| a + pos(n, &row_of)) / ns.len() as f64
                    };
                    (*id, v)
                })
                .collect();
            list.sort_by(|a, b| {
                let d = bc.get(a).copied().unwrap_or(0.0) - bc.get(b).copied().unwrap_or(0.0);
                if d < 0.0 {
                    std::cmp::Ordering::Less
                } else if d > 0.0 {
                    std::cmp::Ordering::Greater
                } else {
                    js::locale_compare(a, b)
                }
            });
            for (i, id) in list.iter().enumerate() {
                row_of.insert(id, i);
            }
        }
    }
    let cols = col.values().copied().max().unwrap_or(0) + 1;
    let mut lanes = Vec::new();
    let mut nodes = Vec::new();
    let mut y = 0.0;
    for g in &group_order {
        let rows = (0..cols)
            .map(|c| cells.get(&(g.clone(), c)).map_or(0, Vec::len))
            .max()
            .unwrap_or(0);
        if rows == 0 {
            continue;
        }
        let h = LANE_HEAD + rows as f64 * NODE_H + (rows as f64 - 1.0) * GAP_Y + 16.0;
        let title = groups
            .iter()
            .find(|x| x.id == *g)
            .and_then(|x| x.title.clone())
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| {
                if g.is_empty() {
                    "(no group)".to_owned()
                } else {
                    g.clone()
                }
            });
        lanes.push(Lane {
            id: g.clone(),
            title,
            y,
            h,
        });
        for c in 0..cols {
            let list = cells.get(&(g.clone(), c)).map_or(&[][..], Vec::as_slice);
            let off = ((rows - list.len()) as f64 * (NODE_H + GAP_Y)) / 2.0;
            for (r, id) in list.iter().enumerate() {
                nodes.push((
                    (*id).to_owned(),
                    Node {
                        x: 24.0 + c as f64 * (NODE_W + GAP_X),
                        y: y + LANE_HEAD + off + r as f64 * (NODE_H + GAP_Y),
                        col: c,
                        lane: g.clone(),
                        row: r,
                    },
                ));
            }
        }
        y += h + LANE_GAP;
    }
    Layout {
        nodes,
        lanes,
        cols,
        width: 24.0 * 2.0 + cols as f64 * NODE_W + (cols as f64 - 1.0) * GAP_X,
        height: (y - LANE_GAP).max(0.0),
    }
}

/// Edges for drawing (`drawEdges`): each edge as written plus `i` and `folded` (a back edge
/// whose reverse plain edge exists).
pub fn draw_edges(flow_tree: &Json) -> Vec<Json> {
    let edges = get_list(flow_tree, "edges");
    let key = |e: &Json| {
        format!(
            "{}>{}",
            jsonv::js_string(e.get("from")),
            jsonv::js_string(e.get("to"))
        )
    };
    let plain: HashSet<String> = edges
        .iter()
        .filter(|e| !truthy(e.get("kind")))
        .map(key)
        .collect();
    edges
        .iter()
        .enumerate()
        .map(|(i, e)| {
            let rev = format!(
                "{}>{}",
                jsonv::js_string(e.get("to")),
                jsonv::js_string(e.get("from"))
            );
            let folded = jsonv::get_str(e, "kind") == Some("back") && plain.contains(&rev);
            let mut m = e.as_object().cloned().unwrap_or_default();
            m.insert("i".into(), int(i));
            m.insert("folded".into(), Json::Bool(folded));
            Json::Object(m)
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Page

/// JSON inside `<script>`: `<` and the two line separators are escaped, so no string can
/// close the script element (`jsonForScript`).
pub fn json_for_script(v: &Json) -> String {
    let t = jsonv::compact(v);
    let mut out = String::with_capacity(t.len() + 16);
    for c in t.chars() {
        match c {
            '<' => out.push_str("\\u003c"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            c => out.push(c),
        }
    }
    out
}

/// Inputs of [`flow_page`].
pub struct PageData<'a> {
    /// Project title.
    pub title: &'a str,
    /// `flow.json` as written.
    pub flow: &'a Json,
    /// [`draw_edges`].
    pub edges: Vec<Json>,
    /// State -> picture data URI.
    pub images: Vec<(String, String)>,
    /// Screen -> picture state.
    pub pics: Vec<(String, String)>,
    /// Screen -> states, in flow order.
    pub screen_states: Vec<(String, Vec<String>)>,
    /// State -> title.
    pub states: Vec<(String, String)>,
    /// Data warnings.
    pub warnings: &'a [String],
    /// Build date (`YYYY-MM-DD HH:MM`).
    pub date: &'a str,
    /// Golden folder name.
    pub golden: Option<&'a str>,
}

fn str_map(list: &[(String, String)]) -> Json {
    Json::Object(
        list.iter()
            .map(|(k, v)| (k.as_str().into(), s(v)))
            .collect(),
    )
}

/// The flow page (`flowPage`).
pub fn flow_page(d: &PageData<'_>) -> String {
    let count: Vec<(String, usize)> = d
        .screen_states
        .iter()
        .map(|(k, v)| (k.clone(), v.len()))
        .collect();
    // Fold back edges into the plain edge they return along: one line, two arrowheads.
    let mut edges = d.edges.clone();
    let folded: Vec<(String, String, Json)> = edges
        .iter()
        .filter(|e| truthy(e.get("folded")))
        .map(|e| {
            (
                jsonv::js_string(e.get("from")),
                jsonv::js_string(e.get("to")),
                {
                    // An absent key of the reference (`undefined`) stays absent.
                    let mut o = Obj::new();
                    for k in ["via", "input"] {
                        if let Some(v) = e.get(k) {
                            o.put(k, v.clone());
                        }
                    }
                    o.build()
                },
            )
        })
        .collect();
    for (from, to, ret) in folded {
        let target = edges.iter_mut().find(|x| {
            !truthy(x.get("kind"))
                && jsonv::js_string(x.get("from")) == to
                && jsonv::js_string(x.get("to")) == from
        });
        if let Some(Json::Object(m)) = target {
            if !matches!(m.get("returns"), Some(Json::Array(_))) {
                m.insert("returns".into(), Json::Array(Vec::new()));
            }
            if let Some(Json::Array(r)) = m.get_mut("returns") {
                r.push(ret);
            }
        }
    }
    let groups_given = get_list(d.flow, "groups");
    let groups: Json = if groups_given.is_empty() {
        let mut seen: Vec<String> = Vec::new();
        for sc in get_list(d.flow, "screens") {
            let g = match sc.get("group") {
                Some(v) if truthy(Some(v)) => jsonv::js_string(Some(v)),
                _ => String::new(),
            };
            if !seen.contains(&g) {
                seen.push(g);
            }
        }
        Json::Array(
            seen.iter()
                .map(|id| {
                    Obj::new()
                        .set("id", s(id))
                        .set("title", s(if id.is_empty() { "(no group)" } else { id }))
                        .build()
                })
                .collect(),
        )
    } else {
        Json::Array(groups_given.to_vec())
    };
    let n_groups = groups.as_array().map_or(0, Vec::len);
    let flow = crate::contract::spread(d.flow, Some(&Obj::new().set("groups", groups).build()));
    let screen_states = Json::Object(
        d.screen_states
            .iter()
            .map(|(k, v)| {
                (
                    k.as_str().into(),
                    jsonv::str_list(v.iter().map(String::as_str)),
                )
            })
            .collect(),
    );
    let states = Json::Object(
        d.states
            .iter()
            .map(|(k, t)| (k.as_str().into(), Obj::new().set("title", s(t)).build()))
            .collect(),
    );
    let payload = Obj::new()
        .set("flow", flow)
        .set("edges", Json::Array(edges))
        .set("images", str_map(&d.images))
        .set("pics", str_map(&d.pics))
        .set("screenStates", screen_states)
        .set("states", states)
        .set(
            "count",
            Json::Object(
                count
                    .iter()
                    .map(|(k, n)| (k.as_str().into(), int(*n)))
                    .collect(),
            ),
        )
        .set("thumbH", Json::from(90u64))
        .build();
    let n_screens = get_list(d.flow, "screens").len();
    let n_edges = d.edges.len();
    let n_states: usize = count.iter().map(|x| x.1).sum();
    let warn = if d.warnings.is_empty() {
        String::new()
    } else {
        let items: String = d
            .warnings
            .iter()
            .map(|w| format!("<li>{}</li>", esc_page(w)))
            .collect();
        format!(
            "<details class=\"w\"><summary class=\"warn\">{} data warning(s)</summary><ul>{items}</ul></details>",
            d.warnings.len()
        )
    };
    let title = esc_page(d.title);
    format!(
        "<!doctype html>
<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">
<title>{title} - screen flow</title>
<style>{FLOW_CSS}</style></head>
<body>
<header>
  <h1>Screen flow: {title}</h1>
  <span class=\"muted\">{n_screens} screens, {n_edges} edges, {n_groups} groups, {n_states} states</span>
  <span class=\"sep\"></span>
  <span class=\"chips\" id=\"groups\"></span><button class=\"b\" id=\"only\" title=\"Show every group\">All</button>
  <span class=\"sep\"></span>
  <label class=\"tg\"><input type=\"checkbox\" id=\"tback\"> Back edges</label>
  <label class=\"tg\"><input type=\"checkbox\" id=\"tglobal\"> Menu edges</label>
  <input type=\"search\" id=\"q\" placeholder=\"Find a screen\">
  <span><button class=\"b\" id=\"zout\">-</button> <span id=\"zv\" class=\"muted\">100%</span> <button class=\"b\" id=\"zin\">+</button> <button class=\"b\" id=\"zfit\">Fit</button></span>
  <span class=\"legend\">
    <span><svg width=\"34\" height=\"10\"><path d=\"M2,5 H30\" stroke=\"var(--edge)\" stroke-width=\"1.5\"/></svg>forward</span>
    <span><svg width=\"34\" height=\"10\"><path d=\"M2,5 H30\" stroke=\"var(--back)\" stroke-width=\"1.5\" stroke-dasharray=\"5 4\"/></svg>return</span>
    <span><svg width=\"34\" height=\"10\"><path d=\"M2,5 H30\" stroke=\"var(--back)\" stroke-width=\"1.5\" stroke-dasharray=\"1.5 3.5\"/></svg>menu</span>
    <span>arrow at both ends = Back returns</span>
  </span>
  <span class=\"muted\">Golden: {}. Built {}.</span>
  {warn}
</header>
<div id=\"wrap\"><svg id=\"g\" xmlns=\"http://www.w3.org/2000/svg\"></svg></div>
<aside id=\"drawer\"></aside>
<div id=\"tip\"></div>
<script type=\"application/json\" id=\"flow-data\">{}</script>
<script>
{LAYOUT_SOURCE}
{FLOW_SCRIPT}
</script>
</body></html>
",
        esc_page(d.golden.unwrap_or("-")),
        esc_page(d.date),
        json_for_script(&payload)
    )
}

/// State -> picture data URI for each state with a picture in the golden folder
/// (`goldenImages`). `log` gets a line every 20 pictures.
pub fn golden_images(
    golden: Option<&turboux_core::storage::FolderStore>,
    state_ids: &[String],
    cache_dir: Option<&std::path::Path>,
    log: &mut dyn FnMut(&str),
) -> Result<Vec<(String, String)>> {
    let mut out: Vec<(String, String)> = Vec::new();
    let Some(g) = golden else { return Ok(out) };
    let mut n = 0;
    for id in state_ids {
        let Some(png) =
            crate::project::read_rel(g, &format!("{id}.png"), crate::project::MAX_PICTURE)?
        else {
            continue;
        };
        let uri = crate::image::thumb_data_uri(&png, cache_dir)?;
        if let Some(slot) = out.iter_mut().find(|x| x.0 == *id) {
            slot.1 = uri;
        } else {
            out.push((id.clone(), uri));
        }
        n += 1;
        if n % 20 == 0 {
            log(&format!("  {n} pictures"));
        }
    }
    Ok(out)
}

/// The page data of a project flow: everything but the pictures and the date.
pub fn page_inputs(
    f: &LoadedFlow,
    c: &FlowCheck,
) -> (
    Vec<(String, String)>,
    Vec<(String, Vec<String>)>,
    Vec<(String, String)>,
    Vec<String>,
) {
    let mut pics = Vec::new();
    let mut ss: Vec<(String, Vec<String>)> = Vec::new();
    let mut mapped = Vec::new();
    for sc in &f.doc.value.screens {
        let id = sc.id.to_string();
        if let Some(d) = default_state(&f.doc.value, c, &id) {
            if let Some(slot) = pics.iter_mut().find(|x: &&mut (String, String)| x.0 == id) {
                slot.1 = d.to_owned();
            } else {
                pics.push((id.clone(), d.to_owned()));
            }
        }
        let list = screen_states(c, &id).to_vec();
        mapped.extend(list.iter().cloned());
        if !ss.iter().any(|x| x.0 == id) {
            ss.push((id, list));
        }
    }
    let mut states: Vec<(String, String)> = Vec::new();
    for st in &f.states_tree {
        let id = jsonv::js_string(st.get("id"));
        let title = match st.get("title") {
            Some(t) if truthy(Some(t)) => jsonv::js_string(Some(t)),
            _ => String::new(),
        };
        if let Some(slot) = states.iter_mut().find(|x| x.0 == id) {
            slot.1 = title;
        } else {
            states.push((id, title));
        }
    }
    (pics, ss, states, mapped)
}

/// `projectTitle`: the manifest title, else its ID.
pub fn project_title(project: &Project) -> String {
    project.title().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn script_json_cannot_close_the_element() {
        let v = s("</script><b>\u{2028}");
        assert_eq!(json_for_script(&v), "\"\\u003c/script>\\u003cb>\\u2028\"");
    }
}
