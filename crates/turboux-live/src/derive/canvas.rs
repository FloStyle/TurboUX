//! Canvas document of a live project: `buildCanvasDoc` of `tux/lib/canvas-doc.mjs` and the
//! seeded frame layout `liveSeedLayout` of `src/live-layout.js`.
//!
//! The document follows the existing canvas schema (`src/spec.js`): one screen per flow screen,
//! one action per flow edge, the first back edge as `back`, the first global edge as `pause`,
//! the other edges as unplaced button controls. Texts are cut in UTF-16 units, as the reference
//! cuts them.
//!
//! Difference from the reference, on purpose: the fallback layout of `layoutFlow` is not
//! ported. The seed layout gives a position to every screen of a flow that has at least one
//! screen, and a flow with no screen is refused before, so the fallback never runs.

use std::collections::{HashMap, HashSet};

use turboux_core::json::{js_len, Json, ObjectMap};

use crate::obj;
use crate::tree::{arr_at, num, set, str_at, truthy};

/// Largest canvas document, in bytes.
pub const MAX_CANVAS_BYTES: usize = 256 * 1024;

/// A screen of the summary, as the canvas reads it.
#[derive(Clone, Debug)]
pub struct SummaryScreen {
    /// Screen ID.
    pub id: String,
    /// Default state.
    pub default_state: Option<String>,
    /// Evidence level.
    pub evidence: Option<String>,
    /// States `(id, title)`.
    pub states: Vec<(String, String)>,
}

/// Result of [`build`]: the definition and the side facts.
#[derive(Debug)]
pub struct CanvasDoc {
    /// The canvas definition.
    pub doc: Json,
    /// Warnings of the generation.
    pub warnings: Vec<String>,
    /// Size of the compact JSON text in bytes.
    pub bytes: usize,
    /// Seeded positions, by screen, in layout order.
    pub positions: Vec<(String, f64, f64)>,
}

fn is_canvas_id(s: &str) -> bool {
    let b = s.as_bytes();
    if b.is_empty() || b.len() > 80 || !b.first().is_some_and(u8::is_ascii_lowercase) {
        return false;
    }
    let mut prev_sep = false;
    for &c in b {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            prev_sep = false;
        } else if matches!(c, b'.' | b'_' | b'-') {
            if prev_sep {
                return false;
            }
            prev_sep = true;
        } else {
            return false;
        }
    }
    !prev_sep
}

fn check_id(id: Option<&Json>, what: &str) -> Result<String, String> {
    match id.and_then(Json::as_str) {
        Some(s) if is_canvas_id(s) => Ok(s.to_owned()),
        _ => {
            let shown = match id {
                None => "undefined".to_owned(),
                Some(Json::String(s)) => s.to_string(),
                Some(other) => crate::tree::text(other),
            };
            Err(format!("{what} \"{shown}\" is not a valid canvas ID (lower case, digits, . _ - separators)"))
        }
    }
}

/// `String(v)` of a value that the text cut reads (`null` and absent: empty).
fn as_text(v: Option<&Json>) -> String {
    match v {
        None | Some(Json::Null) => String::new(),
        Some(Json::String(s)) => s.to_string(),
        Some(other) => crate::tree::text(other),
    }
}

/// `cut` of the reference: collapse white space, trim, and cut to `n` UTF-16 units with `...`.
pub fn cut(s: &str, n: usize) -> String {
    let mut collapsed = String::with_capacity(s.len());
    let mut space = false;
    for c in s.chars() {
        if turboux_core::json::is_js_space(c) {
            space = true;
        } else {
            if space && !collapsed.is_empty() {
                collapsed.push(' ');
            }
            space = false;
            collapsed.push(c);
        }
    }
    if js_len(&collapsed) <= n {
        return collapsed;
    }
    let keep = n.saturating_sub(3);
    let mut out = String::new();
    let mut units = 0;
    for c in collapsed.chars() {
        let w = c.len_utf16();
        if units + w > keep {
            break;
        }
        units += w;
        out.push(c);
    }
    let trimmed = turboux_core::json::js_trim(&out).len();
    // trimEnd only: the start has no space after the collapse.
    let mut end = out
        .trim_end_matches(turboux_core::json::is_js_space)
        .to_owned();
    if trimmed == 0 {
        end.clear();
    }
    end.push_str("...");
    end
}

fn text(v: Option<&Json>, n: usize, fallback: &str) -> String {
    let t = cut(&as_text(v), n);
    if t.is_empty() {
        fallback.to_owned()
    } else {
        t
    }
}

fn patterns(screen: &Json) -> Vec<Json> {
    match crate::derive::tracker::patterns_of(Some(screen)) {
        Json::Array(list) => list,
        _ => Vec::new(),
    }
}

/// Layout constants of `LIVE_LAYOUT`.
struct Layout {
    frame_w: f64,
    frame_h: f64,
    gap_x: f64,
    gap_y: f64,
    lane_head: f64,
    lane_pad: f64,
    lane_gap_x: f64,
    lane_gap_y: f64,
    aspect: f64,
    max_columns: usize,
}

const LIVE_LAYOUT: Layout = Layout {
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
};

struct Block {
    lane: usize,
    rows: usize,
    columns: usize,
    x: f64,
    y: f64,
}

#[allow(clippy::cast_precision_loss)] // Counts of screens: far below 2^53.
fn f(n: usize) -> f64 {
    n as f64
}

/// Seeded frame positions (`liveSeedLayout`). `screens`: `(id, group)` in flow order; `edges`:
/// `(from, to, has_kind)`; `groups`: group IDs in order. Returns the positions in layout order.
#[allow(clippy::too_many_lines)]
pub fn seed_layout(
    start: Option<&str>,
    screens: &[(String, String)],
    edges: &[(String, String, bool)],
    groups: &[String],
) -> Vec<(String, f64, f64)> {
    let o = LIVE_LAYOUT;
    if screens.is_empty() {
        return Vec::new();
    }
    let ids: HashSet<&str> = screens.iter().map(|(id, _)| id.as_str()).collect();
    let mut next: HashMap<&str, Vec<&str>> = screens
        .iter()
        .map(|(id, _)| (id.as_str(), Vec::new()))
        .collect();
    for pass in [false, true] {
        for (from, to, kind) in edges {
            if *kind == pass
                && ids.contains(from.as_str())
                && ids.contains(to.as_str())
                && from != to
            {
                if let Some(list) = next.get_mut(from.as_str()) {
                    list.push(to.as_str());
                }
            }
        }
    }
    let mut rank: HashMap<&str, usize> = HashMap::new();
    let mut queue: std::collections::VecDeque<&str> = std::collections::VecDeque::new();
    let first = screens.first().map_or("", |(id, _)| id.as_str());
    let root = match start {
        Some(s) if ids.contains(s) => s,
        _ => first,
    };
    fn visit<'a>(
        id: &str,
        rank: &mut HashMap<&'a str, usize>,
        queue: &mut std::collections::VecDeque<&'a str>,
        owner: &HashSet<&'a str>,
    ) {
        if let Some(k) = owner.get(id) {
            if !rank.contains_key(k) {
                let n = rank.len();
                rank.insert(k, n);
                queue.push_back(k);
            }
        }
    }
    visit(root, &mut rank, &mut queue, &ids);
    for (id, _) in screens {
        while let Some(a) = queue.pop_front() {
            for to in next.get(a).cloned().unwrap_or_default() {
                visit(to, &mut rank, &mut queue, &ids);
            }
        }
        visit(id, &mut rank, &mut queue, &ids);
    }
    let mut order: Vec<&str> = Vec::new();
    for g in groups
        .iter()
        .map(String::as_str)
        .chain(screens.iter().map(|(_, g)| g.as_str()))
    {
        if !order.contains(&g) {
            order.push(g);
        }
    }
    let mut lanes: Vec<(&str, Vec<&str>)> = order
        .into_iter()
        .map(|g| {
            let mut list: Vec<&str> = screens
                .iter()
                .filter(|(_, sg)| sg == g)
                .map(|(id, _)| id.as_str())
                .collect();
            list.sort_by_key(|id| rank.get(id).copied().unwrap_or(usize::MAX));
            (g, list)
        })
        .filter(|(_, l)| !l.is_empty())
        .collect();
    if let Some(s) = start {
        if let Some(pos) = lanes.iter().position(|(_, l)| l.contains(&s)) {
            if pos > 0 {
                let lane = lanes.remove(pos);
                lanes.insert(0, lane);
            }
        }
    }
    let cell_w = o.frame_w + o.gap_x;
    let cell_h = o.frame_h + o.gap_y;
    let block_w = |columns: usize| f(columns) * cell_w - o.gap_x + 2.0 * o.lane_pad;
    let block_h = |rows: usize| o.lane_head + f(rows) * cell_h - o.gap_y + o.lane_pad;
    let pack = |max_columns: usize, min_rows: usize| -> (Vec<Block>, f64) {
        let mut blocks: Vec<Block> = lanes
            .iter()
            .enumerate()
            .map(|(i, (_, l))| {
                let n = l.len();
                let mut rows = n.min(min_rows.max(n.div_ceil(max_columns)));
                let columns = n.div_ceil(rows.max(1));
                rows = n.div_ceil(columns.max(1));
                Block {
                    lane: i,
                    rows,
                    columns,
                    x: 0.0,
                    y: 0.0,
                }
            })
            .collect();
        let (mut x, mut y, mut used, mut shelf, mut width) =
            (0.0f64, 0.0f64, 0usize, 0usize, 0.0f64);
        for b in &mut blocks {
            if used > 0 && used + b.columns > max_columns {
                y += block_h(shelf) + o.lane_gap_y;
                x = 0.0;
                used = 0;
                shelf = 0;
            }
            b.x = x;
            b.y = y;
            x += block_w(b.columns) + o.lane_gap_x;
            used += b.columns;
            shelf = shelf.max(b.rows);
            width = width.max(x - o.lane_gap_x);
        }
        let height = y + block_h(shelf);
        (blocks, (o.aspect / width).min(1.0 / height))
    };
    let mut best: Option<(Vec<Block>, f64)> = None;
    for columns in 1..=o.max_columns.min(screens.len()) {
        for rows in 1..=4 {
            let candidate = pack(columns, rows);
            let better = best.as_ref().is_none_or(|(_, z)| candidate.1 > z * 1.0001);
            if better {
                best = Some(candidate);
            }
        }
    }
    let mut out = Vec::with_capacity(screens.len());
    for b in best.map(|(b, _)| b).unwrap_or_default() {
        let Some((_, ids)) = lanes.get(b.lane) else {
            continue;
        };
        for (index, id) in ids.iter().enumerate() {
            let col = index % b.columns.max(1);
            let row = index / b.columns.max(1);
            out.push((
                (*id).to_owned(),
                b.x + o.lane_pad + f(col) * cell_w,
                b.y + o.lane_head + f(row) * cell_h,
            ));
        }
    }
    out
}

/// Inputs of [`build`].
#[derive(Debug)]
pub struct CanvasInput<'a> {
    /// `project.json` tree.
    pub manifest: &'a Json,
    /// `flow.json` tree.
    pub flow: &'a Json,
    /// States as trees.
    pub states: &'a [Json],
    /// Summary screens (states, default state, evidence), when known.
    pub summary: Option<&'a [SummaryScreen]>,
    /// True: each screen gets the `live` field and a reference picture.
    pub live_field: bool,
    /// States that have a golden picture (`None`: all).
    pub thumbs: Option<&'a HashSet<String>>,
}

/// The canvas definition (`buildCanvasDoc`). Fails with the message of the reference.
#[allow(clippy::too_many_lines)]
pub fn build(input: &CanvasInput<'_>) -> Result<CanvasDoc, String> {
    let pid = check_id(input.manifest.get("id"), "project id")?;
    let screens = arr_at(input.flow, "screens");
    if screens.is_empty() {
        return Err("flow.json has no screens".to_owned());
    }
    if screens.len() > 60 {
        return Err(format!(
            "flow.json has {} screens; the canvas schema allows 60",
            screens.len()
        ));
    }
    let mut ids = HashSet::new();
    for s in screens {
        ids.insert(check_id(s.get("id"), "screen id")?);
    }
    let group_of = |s: &Json| as_text(s.get("group"));
    let flow_groups = arr_at(input.flow, "groups");
    let mut group_order: Vec<String> = Vec::new();
    for g in flow_groups
        .iter()
        .map(|g| as_text(g.get("id")))
        .chain(screens.iter().map(group_of))
    {
        if !group_order.contains(&g) {
            group_order.push(g);
        }
    }
    let rank = |s: &Json| {
        group_order
            .iter()
            .position(|g| *g == group_of(s))
            .unwrap_or(usize::MAX)
    };
    let mut ordered: Vec<&Json> = screens.iter().collect();
    ordered.sort_by_key(|s| rank(s));
    let first_id = screens
        .first()
        .map(|s| as_text(s.get("id")))
        .unwrap_or_default();
    let start = match str_at(input.flow, "start") {
        Some(s) if ids.contains(s) => s.to_owned(),
        _ => first_id,
    };
    let group_title: HashMap<String, String> = flow_groups
        .iter()
        .map(|g| {
            let id = as_text(g.get("id"));
            let title = if truthy(g.get("title")) {
                as_text(g.get("title"))
            } else {
                id.clone()
            };
            (id, title)
        })
        .collect();
    let state_title: HashMap<String, String> = input
        .states
        .iter()
        .map(|s| {
            let id = as_text(s.get("id"));
            let title = if truthy(s.get("title")) {
                as_text(s.get("title"))
            } else {
                id.clone()
            };
            (id, title)
        })
        .collect();
    let sum: HashMap<&str, &SummaryScreen> = input
        .summary
        .unwrap_or_default()
        .iter()
        .map(|s| (s.id.as_str(), s))
        .collect();
    let prefix = format!("/live/{pid}");
    let viewport = input.manifest.get("viewport");
    let stage = input.manifest.get("stage");
    let int_at = |v: Option<&Json>, k: &str| -> Option<f64> {
        v.and_then(|x| x.get(k))
            .and_then(Json::as_f64)
            .filter(|f| f.fract() == 0.0)
    };
    let num_at = |v: Option<&Json>, k: &str| -> Option<f64> {
        v.and_then(|x| x.get(k))
            .and_then(Json::as_f64)
            .filter(|f| *f != 0.0 && !f.is_nan())
    };
    let width = int_at(stage, "designWidth")
        .or_else(|| num_at(viewport, "width"))
        .unwrap_or(1920.0);
    let height = int_at(stage, "designHeight")
        .or_else(|| num_at(viewport, "height"))
        .unwrap_or(1080.0);
    let mut warnings = Vec::new();

    let mut out: Vec<Json> = Vec::with_capacity(ordered.len());
    for s in &ordered {
        let id = as_text(s.get("id"));
        let list: Vec<(String, String)> = match sum.get(id.as_str()) {
            Some(x) => x
                .states
                .iter()
                .map(|(sid, t)| {
                    let title = if t.is_empty() {
                        state_title.get(sid).cloned().unwrap_or_else(|| sid.clone())
                    } else {
                        t.clone()
                    };
                    (sid.clone(), title)
                })
                .collect(),
            None => arr_at(s, "states")
                .iter()
                .map(|v| {
                    let sid = as_text(Some(v));
                    let t = state_title
                        .get(&sid)
                        .cloned()
                        .unwrap_or_else(|| sid.clone());
                    (sid, t)
                })
                .collect(),
        };
        let flow_default = str_at(s, "default");
        let def: Option<String> = sum
            .get(id.as_str())
            .and_then(|x| x.default_state.clone())
            .filter(|d| !d.is_empty())
            .or_else(|| match flow_default {
                Some(d) if list.iter().any(|(x, _)| x == d) => Some(d.to_owned()),
                _ => list.first().map(|(x, _)| x.clone()),
            })
            .filter(|d| !d.is_empty());
        let evidence_level = sum
            .get(id.as_str())
            .and_then(|x| x.evidence.clone())
            .filter(|e| !e.is_empty());
        let pats = patterns(s);
        let pattern_text = pats
            .iter()
            .map(|p| as_text(Some(p)))
            .collect::<Vec<_>>()
            .join(", ");
        let group = group_of(s);
        let lane_source = group_title
            .get(&group)
            .cloned()
            .unwrap_or_else(|| group.clone());
        let mut screen = obj! {
            "id" => id.as_str(),
            "kind" => if id == start { "screen" } else { "menu" },
            "title" => text(s.get("title"), 200, &id),
            "description" => text(s.get("note"), 400, &format!("Live screen. {} state(s). Pattern {pattern_text}.", list.len())),
            "lane" => text(Some(&Json::from(lane_source)), 50, "Ungrouped"),
            "evidence" => obj! {
                "status" => "proposed",
                "method" => "source-review",
                "note" => text(Some(&Json::from(format!("Routes from flow.json (derived from the mockup sources).{}", evidence_level.as_ref().map_or_else(String::new, |e| format!(" Tracker evidence {e}."))))), 400, "Routes from flow.json."),
            },
            "controls" => Vec::<Json>::new(),
        };
        if input.live_field {
            if let Some(def) = &def {
                let states: Vec<Json> = list
                    .iter()
                    .take(64)
                    .map(|(sid, t)| obj! { "id" => sid.as_str(), "title" => t.as_str() })
                    .collect();
                set(
                    &mut screen,
                    "live",
                    obj! {
                        "project" => pid.as_str(),
                        "screen" => id.as_str(),
                        "defaultState" => def.as_str(),
                        "states" => states,
                        "pattern" => pats.iter().take(8).cloned().collect::<Vec<_>>(),
                    },
                );
                if input.thumbs.is_none_or(|t| t.contains(def)) {
                    let state_name = state_title.get(def).cloned().unwrap_or_else(|| def.clone());
                    let title_or_id = if truthy(s.get("title")) {
                        as_text(s.get("title"))
                    } else {
                        id.clone()
                    };
                    set(
                        &mut screen,
                        "reference",
                        obj! {
                            "image" => format!("{prefix}/thumb/{def}.png"),
                            "alt" => text(Some(&Json::from(format!("{title_or_id}, state {state_name}"))), 200, &id),
                            "width" => num(width),
                            "height" => num(height),
                            "evidence" => obj! {
                                "status" => "observed",
                                "method" => "browser-replay",
                                "note" => text(Some(&Json::from(format!("Golden picture of state {def}, captured from the live mockup."))), 400, "Golden picture."),
                            },
                            "hotspots" => Vec::<Json>::new(),
                        },
                    );
                }
            }
        }
        out.push(screen);
    }
    let index: HashMap<String, usize> = out
        .iter()
        .enumerate()
        .map(|(i, s)| (as_text(s.get("id")), i))
        .collect();

    let mut actions: Vec<Json> = Vec::new();
    for (i, e) in arr_at(input.flow, "edges").iter().enumerate() {
        let from_id = as_text(e.get("from"));
        let to = as_text(e.get("to"));
        let at = i + 1;
        let from = index.get(&from_id).copied();
        let (Some(fi), true) = (from, ids.contains(&to)) else {
            let shown = |v: Option<&Json>| match v {
                None => "undefined".to_owned(),
                Some(x) => as_text(Some(x)),
            };
            warnings.push(format!(
                "edge {at} ({} -> {}): unknown screen, skipped",
                shown(e.get("from")),
                shown(e.get("to"))
            ));
            continue;
        };
        let action_id = format!("route.{at}");
        let action = obj! {
            "id" => action_id.as_str(),
            "label" => text(e.get("via"), 80, &format!("To {to}")),
            "rules" => vec![obj! { "effects" => vec![obj! { "type" => "visit", "screen" => to.as_str() }] }],
        };
        actions.push(action);
        let Some(Json::Object(screen)) = out.get_mut(fi) else {
            continue;
        };
        let kind = str_at(e, "kind");
        if kind == Some("back") && !truthy(screen.get("back")) {
            screen.insert("back".into(), Json::from(action_id.as_str()));
            continue;
        }
        if kind == Some("global") && !truthy(screen.get("pause")) {
            screen.insert("pause".into(), Json::from(action_id.as_str()));
            continue;
        }
        let count = screen
            .get("controls")
            .and_then(Json::as_array)
            .map_or(0, Vec::len);
        if count >= 40 {
            warnings.push(format!(
                "edge {at}: screen \"{from_id}\" has more than 40 routes; not drawn"
            ));
            actions.pop();
            continue;
        }
        let kind_text = if truthy(e.get("kind")) {
            format!("[{}] ", as_text(e.get("kind")))
        } else {
            String::new()
        };
        let via = if truthy(e.get("via")) {
            as_text(e.get("via"))
        } else {
            format!("To {to}")
        };
        let mut control = obj! {
            "id" => format!("{from_id}.route-{}", count + 1),
            "type" => "button",
            "label" => text(Some(&Json::from(format!("{kind_text}{via}"))), 200, &to),
            "action" => action_id.as_str(),
        };
        if truthy(e.get("input")) || truthy(e.get("note")) {
            let mut parts = Vec::new();
            if truthy(e.get("input")) {
                parts.push(format!("Input: {}", as_text(e.get("input"))));
            }
            if truthy(e.get("note")) {
                parts.push(as_text(e.get("note")));
            }
            set(
                &mut control,
                "detail",
                text(Some(&Json::from(parts.join(". "))), 400, "Route"),
            );
        }
        if let Some(Json::Array(list)) = screen.get_mut("controls") {
            list.push(control);
        }
    }
    if actions.len() > 160 {
        return Err(format!(
            "flow.json has {} routes; the canvas schema allows 160 actions",
            actions.len()
        ));
    }
    for s in &mut out {
        let first = s
            .get("controls")
            .and_then(Json::as_array)
            .and_then(|l| l.first())
            .and_then(|c| c.get("id"))
            .cloned();
        if let Some(first) = first {
            set(s, "initialFocus", first);
        }
    }
    let mut doc = obj! {
        "version" => 1u64,
        "id" => pid.as_str(),
        "title" => text(input.manifest.get("title"), 200, &pid),
        "start" => start.as_str(),
        "viewport" => obj! { "width" => num(width.clamp(320.0, 3840.0)), "height" => num(height.clamp(180.0, 2160.0)), "safeArea" => num(0.06) },
        "settings" => Vec::<Json>::new(),
        "actions" => actions,
        "screens" => out,
    };
    let mut bytes = crate::tree::text(&doc).len();
    if bytes > MAX_CANVAS_BYTES {
        if let Some(Json::Array(list)) = doc.as_object_mut().and_then(|m| m.get_mut("screens")) {
            for s in list {
                if let Some(Json::Array(controls)) =
                    s.as_object_mut().and_then(|m| m.get_mut("controls"))
                {
                    for c in controls {
                        if let Some(m) = c.as_object_mut() {
                            m.remove("detail");
                        }
                    }
                }
            }
        }
        bytes = crate::tree::text(&doc).len();
        warnings.push("control details removed: the document exceeded 256 KiB".to_owned());
        if bytes > MAX_CANVAS_BYTES {
            return Err(format!(
                "canvas document is {bytes} bytes; the limit is {MAX_CANVAS_BYTES}"
            ));
        }
    }
    let seed_screens: Vec<(String, String)> = screens
        .iter()
        .map(|s| (as_text(s.get("id")), group_of(s)))
        .collect();
    let seed_edges: Vec<(String, String, bool)> = arr_at(input.flow, "edges")
        .iter()
        .map(|e| {
            (
                as_text(e.get("from")),
                as_text(e.get("to")),
                truthy(e.get("kind")),
            )
        })
        .collect();
    let seed_groups: Vec<String> = flow_groups.iter().map(|g| as_text(g.get("id"))).collect();
    let positions = seed_layout(
        str_at(input.flow, "start"),
        &seed_screens,
        &seed_edges,
        &seed_groups,
    );
    Ok(CanvasDoc {
        doc,
        warnings,
        bytes,
        positions,
    })
}

/// An empty object node.
pub fn empty() -> Json {
    Json::Object(ObjectMap::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cut_follows_the_reference() {
        assert_eq!(cut("  a   b  ", 10), "a b");
        assert_eq!(cut("abcdefghij", 8), "abcde...");
        assert_eq!(cut("abcd efghij", 8), "abcd...");
        assert!(is_canvas_id("shop.main"));
        assert!(!is_canvas_id("Shop"));
        assert!(!is_canvas_id("a..b"));
        assert!(!is_canvas_id("a-"));
    }

    #[test]
    fn seed_layout_places_every_screen() {
        let screens = vec![
            ("home".to_owned(), "main".to_owned()),
            ("shop".to_owned(), "main".to_owned()),
            ("pop".to_owned(), "popups".to_owned()),
        ];
        let edges = vec![
            ("home".to_owned(), "shop".to_owned(), false),
            ("shop".to_owned(), "pop".to_owned(), false),
        ];
        let p = seed_layout(
            Some("home"),
            &screens,
            &edges,
            &["main".to_owned(), "popups".to_owned()],
        );
        assert_eq!(p.len(), 3);
        assert_eq!(p.first().map(|x| x.0.as_str()), Some("home"));
    }
}
