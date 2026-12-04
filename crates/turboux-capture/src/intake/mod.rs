//! Intake check of an outside one-shot page (`tux/lib/intake.mjs`, `tux/commands/intake.mjs`).
//!
//! The page is UNTRUSTED. What protects the machine:
//! - the page is served alone from memory on loopback, with a CSP header that allows only its
//!   own origin; no project file and no other file is reachable (the server has no folder);
//! - the browser has its own new profile, no extension, and the [`OFFLINE_FLAGS`]: a dead proxy
//!   for every non-loopback request, no host name resolution, no direct WebRTC route;
//! - CDP request interception fails every request that is not to the page origin;
//! - the whole browser process tree has a memory limit (Windows job object) and the whole check
//!   has a hard time limit; a script that loops is stopped with `Runtime.terminateExecution`;
//! - every string that comes back from the page has a size limit, and a page with more
//!   requests than the request list can hold is an error (never a silent cut).
//!
//! The facts read from the page: block edges against the grid, double tab navigation, raw values
//! against the tokens, fonts, network requests, page errors.

pub mod values;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use turboux_core::json::{js_number_text, to_text, JsonStyle, OrderedMap};
use turboux_core::model::capture::PageError;

use crate::browser::{launch, LaunchOptions, OFFLINE_FLAGS};
use crate::cdp::{Clip, MAX_REQUEST_URLS};
use crate::error::{CaptureError, CaptureResult};
use crate::golden::capture::{check_strings, js_round};
use crate::server::{self, ServeConfig};
use values::{computed_color, norm_family, norm_radius, registry_values, scan_values, GROUPS};

/// Labels of the standard gamepad glyph names, so a page that writes "LB" / "RB" as text is read
/// as the same axis as a page that shows the glyph picture. Generic gamepad facts.
pub const GLYPH_LABELS: [(&str, &[&str]); 8] = [
    ("Gamepad_LeftShoulder", &["LB", "L1"]),
    ("Gamepad_RightShoulder", &["RB", "R1"]),
    ("Gamepad_LeftTriggerAxis", &["LT", "L2"]),
    ("Gamepad_RightTriggerAxis", &["RT", "R2"]),
    ("Gamepad_LeftTrigger", &["LT", "L2"]),
    ("Gamepad_RightTrigger", &["RT", "R2"]),
    ("Gamepad_DPad_Left", &["DPAD LEFT"]),
    ("Gamepad_DPad_Right", &["DPAD RIGHT"]),
];

/// Longest string accepted from the page (title, label, hint, URL).
pub const MAX_PAGE_STRING: usize = 64 * 1024;

fn vstr(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".to_owned(),
        other => other.to_string(),
    }
}

/// One tab axis seen on the page.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Axis {
    /// Axis ID of `rules/navigation.json`.
    pub axis: String,
    /// Role (`tabs` by default).
    pub role: String,
    /// `glyph`, or `keys A/B`.
    pub by: String,
}

/// Tab axes seen in short visible texts and image names (`promptAxesFromHints`). An axis is
/// seen when both of its sides are seen: a glyph pair (by label or name) or a key pair.
pub fn prompt_axes_from_hints(hints: &[String], nav: Option<&Value>) -> Vec<Axis> {
    let set: Vec<String> = {
        let mut seen = HashSet::new();
        hints
            .iter()
            .map(|h| h.trim().to_uppercase())
            .filter(|h| !h.is_empty() && seen.insert(h.clone()))
            .collect()
    };
    let has_exact = |s: &str| set.iter().any(|h| h == s);
    let has = |name: &str| {
        let up = name.to_uppercase();
        has_exact(&up)
            || GLYPH_LABELS
                .iter()
                .find(|(n, _)| *n == name)
                .is_some_and(|(_, labels)| labels.iter().any(|l| has_exact(l)))
            || set.iter().any(|h| h.contains(&up))
    };
    let mut out = Vec::new();
    for ax in nav
        .and_then(|n| n.get("axes"))
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
    {
        let glyphs: Vec<String> = ax
            .get("glyphs")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(vstr).collect())
            .unwrap_or_default();
        let by_glyph = glyphs.len() >= 2 && glyphs.iter().all(|g| has(g));
        let by_pair = ax.get("pairs").and_then(Value::as_array).and_then(|ps| {
            ps.iter()
                .filter_map(Value::as_array)
                .find(|p| p.iter().all(|k| has_exact(&vstr(k).to_uppercase())))
        });
        if by_glyph || by_pair.is_some() {
            let by = if by_glyph {
                "glyph".to_owned()
            } else {
                format!(
                    "keys {}",
                    by_pair
                        .map(|p| p.iter().map(vstr).collect::<Vec<_>>().join("/"))
                        .unwrap_or_default()
                )
            };
            out.push(Axis {
                axis: ax.get("id").map(vstr).unwrap_or_default(),
                role: ax
                    .get("role")
                    .and_then(Value::as_str)
                    .filter(|r| !r.is_empty())
                    .unwrap_or("tabs")
                    .to_owned(),
                by,
            });
        }
    }
    out
}

/// A normalized grid (`normalizeGrid` of the build, plus `nearMiss`).
#[derive(Clone, Debug, PartialEq)]
pub struct Grid {
    /// Vertical lines.
    pub v: Vec<f64>,
    /// Horizontal lines.
    pub h: Vec<f64>,
    /// Tolerance of "on a line".
    pub tolerance: f64,
    /// Near-miss distance, when the rule file sets one.
    pub near_miss: Option<f64>,
}

fn nums(v: Option<&Value>) -> Vec<f64> {
    v.and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_f64).collect())
        .unwrap_or_default()
}

fn sorted_unique(mut v: Vec<f64>) -> Vec<f64> {
    v.retain(|x| x.is_finite());
    v.sort_by(f64::total_cmp);
    v.dedup();
    v
}

/// Reads `rules/grid.json` (`normalizeGrid` + `gridLines`). `None` when it gives no line.
pub fn normalize_grid(raw: Option<&Value>) -> Option<Grid> {
    let raw = raw.filter(|r| r.is_object())?;
    let (vertical, horizontal) = (raw.get("vertical"), raw.get("horizontal"));
    let (v, h) = if vertical.is_some() || horizontal.is_some() {
        let w = raw
            .get("design")
            .and_then(|d| d.get(0))
            .and_then(Value::as_f64)
            .unwrap_or(1920.0);
        let vert = vertical.cloned().unwrap_or(Value::Null);
        let mut v = vec![0.0, w];
        v.extend(nums(vert.get("extra")));
        let num = |k: &str| vert.get(k).and_then(Value::as_f64).unwrap_or(0.0);
        let (margin, columns, cw, gutter) = (
            num("margin"),
            num("columns"),
            num("columnWidth"),
            num("gutter"),
        );
        if columns != 0.0 {
            v.push(margin);
            v.push(w - margin);
            let n = columns.clamp(0.0, 10_000.0) as u32;
            for i in 0..n {
                let x = margin + f64::from(i) * (cw + gutter);
                v.push(x);
                v.push(x + cw);
            }
        }
        (
            sorted_unique(v),
            sorted_unique(nums(horizontal.and_then(|h| h.get("lines")))),
        )
    } else {
        // The reference keeps the order and the duplicates of a plain list.
        let keep = |k: &str| {
            nums(raw.get(k))
                .into_iter()
                .filter(|x| x.is_finite())
                .collect::<Vec<_>>()
        };
        (keep("v"), keep("h"))
    };
    if v.is_empty() && h.is_empty() {
        return None;
    }
    let tolerance = raw
        .get("tolerance")
        .and_then(Value::as_f64)
        .filter(|x| x.is_finite())
        .unwrap_or(0.5);
    let near_miss = raw
        .get("nearMiss")
        .and_then(Value::as_f64)
        .filter(|x| x.is_finite());
    Some(Grid {
        v,
        h,
        tolerance,
        near_miss,
    })
}

/// A boxed block of the page.
#[derive(Clone, Debug, PartialEq, serde::Deserialize, Serialize)]
pub struct Block {
    /// `tag#id.class`.
    pub label: String,
    /// `[x, y, w, h]`.
    pub rect: [f64; 4],
}

/// A near miss of the grid check.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct NearMiss {
    /// Block label.
    pub block: String,
    /// `left`, `right`, `top` or `bottom`.
    pub edge: String,
    /// Edge position.
    pub value: f64,
    /// Nearest line.
    pub line: f64,
    /// Distance (2 decimals).
    pub delta: f64,
}

/// Result of the grid check (key order of the reference).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridResult {
    /// Blocks.
    pub blocks: usize,
    /// Edges checked.
    pub edges: usize,
    /// Edges on a line.
    pub on: usize,
    /// Near misses.
    pub near: usize,
    /// Edges off the grid.
    pub off: usize,
    /// The near misses.
    pub near_list: Vec<NearMiss>,
    /// A grid exists.
    pub configured: bool,
}

/// Edges of each block against the grid lines (`gridCheck`).
pub fn grid_check(blocks: &[Block], grid: Option<&Grid>, near_miss: f64) -> GridResult {
    let mut res = GridResult {
        blocks: blocks.len(),
        edges: 0,
        on: 0,
        near: 0,
        off: 0,
        near_list: Vec::new(),
        configured: grid.is_some(),
    };
    let Some(grid) = grid else { return res };
    for b in blocks {
        let [x, y, w, h] = b.rect;
        for (edge, v, lines) in [
            ("left", x, &grid.v),
            ("right", x + w, &grid.v),
            ("top", y, &grid.h),
            ("bottom", y + h, &grid.h),
        ] {
            let Some(&first) = lines.first() else {
                continue;
            };
            res.edges += 1;
            let l = lines.iter().fold(first, |best, &l| {
                if (v - l).abs() < (v - best).abs() {
                    l
                } else {
                    best
                }
            });
            let d = js_round((v - l) * 100.0) / 100.0;
            if d.abs() <= grid.tolerance {
                res.on += 1;
            } else if d.abs() <= near_miss {
                res.near += 1;
                res.near_list.push(NearMiss {
                    block: b.label.clone(),
                    edge: edge.to_owned(),
                    value: v,
                    line: l,
                    delta: d,
                });
            } else {
                res.off += 1;
            }
        }
    }
    res
}

/// One counted value.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Counted {
    /// The value.
    pub value: String,
    /// Count.
    pub count: u64,
}

/// One computed-style record of the page.
#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize)]
#[serde(default)]
pub struct Computed {
    /// Text color.
    pub color: Option<String>,
    /// Background color.
    pub bg: Option<String>,
    /// Font size.
    #[serde(rename = "fontSize")]
    pub font_size: Option<String>,
    /// Corner radius.
    pub radius: Option<String>,
    /// Font family.
    pub family: Option<String>,
}

/// Raw values against the registry (key order of the reference).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct RawValues {
    /// A registry exists.
    pub registry: bool,
    /// Values of the page text that are not tokens, per group.
    pub source: OrderedMap<String, Vec<Counted>>,
    /// Computed values that are not tokens, per group.
    pub computed: OrderedMap<String, Vec<Counted>>,
}

struct Counter {
    order: Vec<String>,
    counts: HashMap<String, u64>,
}

impl Counter {
    fn new() -> Self {
        Counter {
            order: Vec::new(),
            counts: HashMap::new(),
        }
    }
    fn add(&mut self, v: &str) {
        match self.counts.get_mut(v) {
            Some(n) => *n += 1,
            None => {
                self.counts.insert(v.to_owned(), 1);
                self.order.push(v.to_owned());
            }
        }
    }
    /// Sorted by count, high first; equal counts keep the first-seen order (stable sort).
    fn list(self) -> Vec<Counted> {
        let mut out: Vec<Counted> = self
            .order
            .into_iter()
            .map(|v| Counted {
                count: self.counts.get(&v).copied().unwrap_or(0),
                value: v,
            })
            .collect();
        out.sort_by(|a, b| b.count.cmp(&a.count));
        out
    }
}

/// `rawValues`.
pub fn raw_values(html: &str, computed: &[Computed], registry: Option<&Value>) -> RawValues {
    let known = registry_values(registry);
    let empty = HashSet::new();
    let known_of = |g: &str| known.get(g).unwrap_or(&empty);
    let known_color: HashSet<String> = known_of("color")
        .iter()
        .filter_map(|c| computed_color(c))
        .collect();
    let mut source: HashMap<&str, Counter> = GROUPS.iter().map(|g| (*g, Counter::new())).collect();
    let mut comp: HashMap<&str, Counter> = GROUPS.iter().map(|g| (*g, Counter::new())).collect();
    for v in scan_values(html) {
        if !v.def && !known_of(v.group).contains(&v.value) {
            if let Some(c) = source.get_mut(v.group) {
                c.add(&v.value);
            }
        }
    }
    let mut add = |g: &str, v: Option<String>| {
        let Some(v) = v.filter(|v| !v.is_empty()) else {
            return;
        };
        let known = if g == "color" {
            known_color.contains(&v)
        } else {
            known_of(g).contains(&v)
        };
        if !known {
            if let Some(c) = comp.get_mut(g) {
                c.add(&v);
            }
        }
    };
    for e in computed {
        if let Some(c) = &e.color {
            add("color", Some(c.clone()));
        }
        if let Some(bg) = e.bg.as_ref().filter(|b| *b != "rgba(0, 0, 0, 0)") {
            add("color", Some(bg.clone()));
        }
        if let Some(f) = &e.font_size {
            add("fontSize", Some(f.clone()));
        }
        if let Some(r) = e.radius.as_ref().filter(|r| *r != "0px") {
            add("radius", norm_radius(r));
        }
        if let Some(f) = &e.family {
            add("fontFamily", norm_family(f));
        }
    }
    let mut out = RawValues {
        registry: registry.is_some(),
        source: OrderedMap::new(),
        computed: OrderedMap::new(),
    };
    for g in GROUPS {
        out.source.insert(
            g.to_owned(),
            source.remove(g).map(Counter::list).unwrap_or_default(),
        );
        out.computed.insert(
            g.to_owned(),
            comp.remove(g).map(Counter::list).unwrap_or_default(),
        );
    }
    out
}

/// One font face of the page.
#[derive(Clone, Debug, PartialEq, serde::Deserialize, Serialize)]
pub struct Face {
    /// Family.
    pub family: String,
    /// Weight.
    pub weight: String,
    /// Style.
    pub style: String,
    /// `loaded`, `error`, `unloaded`, `loading`.
    pub status: String,
}

/// The fonts part of the report.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontReport {
    /// First family of each used font stack.
    pub used: Vec<String>,
    /// Used families that are not in the registry.
    pub not_in_registry: Vec<String>,
    /// Faces of the page.
    pub faces: Vec<Face>,
    /// Families of the faces that did not load.
    pub failed: Vec<String>,
}

fn generic_family(f: &str) -> bool {
    let l = f.to_ascii_lowercase();
    matches!(
        l.as_str(),
        "serif"
            | "sans-serif"
            | "monospace"
            | "cursive"
            | "fantasy"
            | "system-ui"
            | "-apple-system"
            | "inherit"
    ) || l
        .strip_prefix("ui-")
        .is_some_and(|r| !r.is_empty() && r.bytes().all(|c| c.is_ascii_lowercase() || c == b'-'))
}

/// `fontReport`.
pub fn font_report(faces: &[Face], used: &[String], registry: Option<&Value>) -> FontReport {
    let reg: HashSet<String> = registry
        .and_then(|r| r.get("groups"))
        .and_then(|g| g.get("fontFamily"))
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|t| t.get("value").and_then(Value::as_str))
                .map(|v| v.split(',').next().unwrap_or("").trim().to_lowercase())
                .collect()
        })
        .unwrap_or_default();
    let mut first = Vec::new();
    let mut seen = HashSet::new();
    for f in used {
        let p = f.split(',').next().unwrap_or("").trim();
        let p = p.strip_prefix(['\'', '"']).unwrap_or(p);
        let p = p.strip_suffix(['\'', '"']).unwrap_or(p);
        if !p.is_empty() && seen.insert(p.to_owned()) {
            first.push(p.to_owned());
        }
    }
    let not_in = if registry.is_some() {
        first
            .iter()
            .filter(|f| !generic_family(f) && !reg.contains(&f.to_lowercase()))
            .cloned()
            .collect()
    } else {
        Vec::new()
    };
    FontReport {
        failed: faces
            .iter()
            .filter(|f| f.status == "error")
            .map(|f| f.family.clone())
            .collect(),
        used: first,
        not_in_registry: not_in,
        faces: faces.to_vec(),
    }
}

/// External references of the page text (`externalRefs`): unique, sorted, without the W3C
/// namespace URLs.
pub fn external_refs(html: &str) -> Vec<String> {
    static RE: std::sync::OnceLock<Option<regex::Regex>> = std::sync::OnceLock::new();
    let Some(re) = RE
        .get_or_init(|| regex::Regex::new(r#"(?i)(?-u:\b)(?:https?|wss?)://[^\s"'<>)`]+"#).ok())
        .as_ref()
    else {
        return Vec::new();
    };
    let mut out: Vec<String> = re
        .find_iter(html)
        .map(|m| m.as_str().to_owned())
        .filter(|u| {
            let l = u.to_ascii_lowercase();
            !(l.starts_with("http://www.w3.org/") || l.starts_with("https://www.w3.org/"))
        })
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    // JavaScript sorts strings by UTF-16 code units.
    out.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    out
}

/// The page facts read by [`measure_expression`].
#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Measure {
    /// Viewport `[w, h]`.
    pub viewport: Vec<f64>,
    /// `document.title`.
    pub title: String,
    /// Elements under the body.
    pub elements: u64,
    /// The largest boxed blocks.
    pub blocks: Vec<Block>,
    /// Count of boxed blocks.
    pub block_count: u64,
    /// Computed styles.
    pub computed: Vec<Computed>,
    /// Short texts and image names.
    pub hints: Vec<String>,
    /// Font stacks used by text.
    pub fonts_used: Vec<String>,
    /// Font faces.
    pub faces: Vec<Face>,
}

/// Browser expression of the page facts (`measureExpression`). Viewport = design size.
pub fn measure_expression(max_blocks: u32) -> String {
    format!(
        r#"(async function(maxBlocks){{
  try {{ await document.fonts.ready; }} catch (e) {{}}
  var W = innerWidth, H = innerHeight, all = document.body ? document.body.querySelectorAll('*') : [];
  var blocks = [], computed = [], hints = [], used = {{}};
  function vis(cs, r){{ return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) > 0.01 && r.right > 0 && r.bottom > 0 && r.left < W && r.top < H; }}
  function label(el){{ var c = (typeof el.className === 'string' ? el.className : '').trim().split(/\s+/)[0]; return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (c ? '.' + c : ''); }}
  for (var i = 0; i < all.length; i++) {{
    var el = all[i], cs = getComputedStyle(el), r = el.getBoundingClientRect();
    if (!vis(cs, r)) continue;
    var own = ''; for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) own += c.nodeValue;
    own = own.replace(/\s+/g, ' ').trim();
    var boxed = (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none' || parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0 || cs.boxShadow !== 'none');
    if (boxed && r.width >= 40 && r.height >= 24 && !(r.width >= W * 0.95 && r.height >= H * 0.95))
      blocks.push({{ label: label(el), rect: [Math.round(r.left * 100) / 100, Math.round(r.top * 100) / 100, Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100], area: r.width * r.height }});
    if (own || boxed) computed.push({{ color: own ? cs.color : null, bg: boxed ? cs.backgroundColor : null, fontSize: own ? cs.fontSize : null, radius: boxed ? cs.borderTopLeftRadius : null, family: own ? cs.fontFamily : null }});
    if (own) used[cs.fontFamily] = 1;
    if (own && own.length <= 12) hints.push(own);
    if (el.tagName === 'IMG') {{ var s = (el.getAttribute('alt') || '') + ' ' + (el.getAttribute('src') || '').slice(-80); hints.push(s.replace(/^data:.*/, '')); }}
  }}
  blocks.sort(function(a, b){{ return b.area - a.area; }});
  var faces = []; try {{ document.fonts.forEach(function(f){{ faces.push({{ family: f.family.replace(/^['"]|['"]$/g, ''), weight: f.weight, style: f.style, status: f.status }}); }}); }} catch (e) {{}}
  return {{ viewport: [W, H], title: document.title, elements: all.length, blocks: blocks.slice(0, maxBlocks).map(function(b){{ return {{ label: b.label, rect: b.rect }}; }}), blockCount: blocks.length,
    computed: computed.slice(0, 5000), hints: hints.slice(0, 2000), fontsUsed: Object.keys(used), faces: faces }};
}})({max_blocks})"#
    )
}

/// The network facts of a check.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Network {
    /// Requests (not `data:`, `blob:`, `about:`).
    pub requests: u64,
    /// Requests to another origin (blocked).
    pub blocked: Vec<String>,
    /// Files of the page that were not found (404).
    pub missing: Vec<String>,
}

/// One finding.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Finding {
    /// Rule.
    pub rule: String,
    /// `error` or `warning`.
    pub severity: String,
    /// Message.
    pub message: String,
}

/// `page` part of the report.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PageFacts {
    /// Title.
    pub title: String,
    /// Viewport.
    pub viewport: Vec<f64>,
    /// Elements.
    pub elements: u64,
    /// Picture file.
    pub capture: String,
}

/// `navigation` part of the report.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Navigation {
    /// Axes seen.
    pub axes: Vec<Axis>,
    /// Count of tab-style axes.
    pub tab_axes: usize,
}

/// `network` part of the report.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkFacts {
    /// Requests.
    pub requests: u64,
    /// Blocked requests (100 at most).
    pub blocked: Vec<String>,
    /// Missing files (100 at most).
    pub missing: Vec<String>,
    /// External references of the text (100 at most).
    pub external_refs: Vec<String>,
}

/// `report.json` (format `turboux-intake-report`, version 1), in the key order of the reference.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct IntakeReport {
    /// `turboux-intake-report`.
    pub format: String,
    /// 1.
    pub version: u32,
    /// Intake name.
    pub name: String,
    /// Date.
    pub date: String,
    /// Source file.
    pub source: String,
    /// Page facts.
    pub page: PageFacts,
    /// Grid check.
    pub grid: GridResult,
    /// Navigation.
    pub navigation: Navigation,
    /// Raw values.
    pub tokens: RawValues,
    /// Fonts.
    pub fonts: FontReport,
    /// Network.
    pub network: NetworkFacts,
    /// Page errors (50 at most).
    pub errors: Vec<PageError>,
    /// Findings.
    pub findings: Vec<Finding>,
}

fn first<T: Clone>(v: &[T], n: usize) -> Vec<T> {
    v.iter().take(n).cloned().collect()
}

fn unique(v: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    v.iter()
        .filter(|x| seen.insert((*x).clone()))
        .cloned()
        .collect()
}

/// Input of [`build_report`].
pub struct ReportInput<'a> {
    /// Intake name.
    pub name: &'a str,
    /// Source file (forward slashes).
    pub source: &'a str,
    /// Page text (Latin-1 read).
    pub html: &'a str,
    /// Page facts.
    pub measure: &'a Measure,
    /// Network facts.
    pub network: &'a Network,
    /// Page errors.
    pub errors: &'a [PageError],
    /// Grid.
    pub grid: Option<&'a Grid>,
    /// `rules/navigation.json`.
    pub nav: Option<&'a Value>,
    /// `tokens/tokens.json`.
    pub registry: Option<&'a Value>,
    /// Date.
    pub date: String,
}

/// The full report (`buildReport`).
pub fn build_report(i: &ReportInput<'_>) -> IntakeReport {
    let near = i
        .grid
        .and_then(|g| g.near_miss)
        .filter(|n| *n != 0.0)
        .unwrap_or(6.0);
    let g = grid_check(&i.measure.blocks, i.grid, near);
    let axes = prompt_axes_from_hints(&i.measure.hints, i.nav);
    let tab: Vec<&Axis> = axes.iter().filter(|a| a.role == "tabs").collect();
    let raw = raw_values(i.html, &i.measure.computed, i.registry);
    let fonts = font_report(&i.measure.faces, &i.measure.fonts_used, i.registry);
    let mut findings = Vec::new();
    let mut add = |rule: &str, severity: &str, message: String| {
        findings.push(Finding {
            rule: rule.to_owned(),
            severity: severity.to_owned(),
            message,
        })
    };
    if tab.len() > 1 {
        add(
            "nav.single-tabs",
            "error",
            format!(
                "{} tab-style axes on one page: {}",
                tab.len(),
                tab.iter()
                    .map(|a| format!("{} ({})", a.axis, a.by))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        );
    }
    if g.near > 0 {
        add(
            "grid.block-on-grid",
            "warning",
            format!(
                "{} block edges are 0.5 to {} px from a grid line",
                g.near,
                js_number_text(near)
            ),
        );
    }
    let off_src: usize = raw.source.values().map(Vec::len).sum();
    let off_comp: usize = raw.computed.values().map(Vec::len).sum();
    if i.registry.is_some() && (off_src > 0 || off_comp > 0) {
        add("token.no-raw-value", "warning", format!("{off_src} distinct raw values in the page text and {off_comp} distinct computed values are not tokens"));
    }
    if !fonts.not_in_registry.is_empty() {
        add(
            "fonts",
            "warning",
            format!(
                "fonts not in the token registry: {}",
                fonts.not_in_registry.join(", ")
            ),
        );
    }
    if !fonts.failed.is_empty() {
        add(
            "fonts",
            "warning",
            format!(
                "font faces that did not load: {}",
                unique(&fonts.failed).join(", ")
            ),
        );
    }
    if !i.network.blocked.is_empty() {
        add(
            "offline",
            "warning",
            format!(
                "{} network request(s) blocked: the page needs files or services outside of it",
                i.network.blocked.len()
            ),
        );
    }
    if let Some(m) = i.network.missing.first() {
        add(
            "offline",
            "warning",
            format!(
                "{} file(s) that the page loads are not in it (404), for example {m}",
                i.network.missing.len()
            ),
        );
    }
    if !i.errors.is_empty() {
        add(
            "page-errors",
            "warning",
            format!("{} page error(s)", i.errors.len()),
        );
    }
    IntakeReport {
        format: "turboux-intake-report".to_owned(),
        version: 1,
        name: i.name.to_owned(),
        date: i.date.clone(),
        source: i.source.to_owned(),
        page: PageFacts {
            title: i.measure.title.clone(),
            viewport: i.measure.viewport.clone(),
            elements: i.measure.elements,
            capture: "capture.png".to_owned(),
        },
        grid: g,
        navigation: Navigation {
            tab_axes: tab.len(),
            axes,
        },
        tokens: raw,
        fonts,
        network: NetworkFacts {
            requests: i.network.requests,
            blocked: first(&i.network.blocked, 100),
            missing: first(&i.network.missing, 100),
            external_refs: first(&external_refs(i.html), 100),
        },
        errors: first(i.errors, 50),
        findings,
    }
}

/// Markdown cell text: ASCII only, `|` escaped, one line.
fn md_cell(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '|' => out.push_str("\\|"),
            '\r' if chars.peek() == Some(&'\n') => {}
            '\n' => out.push(' '),
            // One '?' per UTF-16 code unit, as the reference regex on a JavaScript string.
            c if !c.is_ascii() => {
                for _ in 0..c.len_utf16() {
                    out.push('?');
                }
            }
            c => out.push(c),
        }
    }
    out
}

fn n(v: f64) -> String {
    js_number_text(v)
}

/// `report.md` (`reportMarkdown`).
pub fn report_markdown(r: &IntakeReport) -> String {
    let mut l: Vec<String> = vec![
        format!("# Intake check: {}", r.name),
        String::new(),
        format!(
            "Date {}. Source `{}`. Page title \"{}\", {} elements, viewport {}. Picture: [capture.png](capture.png).",
            r.date,
            md_cell(&r.source),
            md_cell(&r.page.title),
            r.page.elements,
            r.page.viewport.iter().map(|x| n(*x)).collect::<Vec<_>>().join(" x ")
        ),
        String::new(),
        "## Findings".to_owned(),
        String::new(),
    ];
    if r.findings.is_empty() {
        l.push("No finding.".to_owned());
    }
    for f in &r.findings {
        l.push(format!(
            "- {} `{}`: {}",
            f.severity,
            f.rule,
            md_cell(&f.message)
        ));
    }
    l.extend(["".to_owned(), "## Grid".to_owned(), String::new()]);
    if r.grid.configured {
        l.push(format!(
            "{} blocks, {} edges: {} on a line, {} near miss, {} off the grid.",
            r.grid.blocks, r.grid.edges, r.grid.on, r.grid.near, r.grid.off
        ));
        l.push(String::new());
        if !r.grid.near_list.is_empty() {
            l.push("| Block | Edge | Value | Line | Delta |".to_owned());
            l.push("|---|---|---|---|---|".to_owned());
            for x in r.grid.near_list.iter().take(40) {
                l.push(format!(
                    "| `{}` | {} | {} | {} | {} |",
                    md_cell(&x.block),
                    x.edge,
                    n(x.value),
                    n(x.line),
                    n(x.delta)
                ));
            }
        }
    } else {
        l.push("The project has no grid (rules/grid.json).".to_owned());
    }
    l.extend(["".to_owned(), "## Navigation".to_owned(), String::new()]);
    if r.navigation.axes.is_empty() {
        l.push("- No tab axis prompt is seen.".to_owned());
    } else {
        l.push(
            r.navigation
                .axes
                .iter()
                .map(|a| format!("- Axis {} ({}), seen by {}.", a.axis, a.role, a.by))
                .collect::<Vec<_>>()
                .join("\n"),
        );
    }
    if r.navigation.tab_axes > 1 {
        l.push(String::new());
        l.push("Rule conflict: more than one tab-style axis. A second level must use another pattern (rotating filter).".to_owned());
    }
    l.extend([
        "".to_owned(),
        "## Raw values (not tokens)".to_owned(),
        String::new(),
    ]);
    if r.tokens.registry {
        l.push(
            "| Group | Page text (distinct) | Computed (distinct) | Most used computed values |"
                .to_owned(),
        );
        l.push("|---|---|---|---|".to_owned());
        for (g, src) in r.tokens.source.iter() {
            let comp = r.tokens.computed.get(g).map(Vec::as_slice).unwrap_or(&[]);
            l.push(format!(
                "| {g} | {} | {} | {} |",
                src.len(),
                comp.len(),
                comp.iter()
                    .take(6)
                    .map(|v| format!("`{}` x{}", md_cell(&v.value), v.count))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
    } else {
        l.push("The project has no token registry (tokens/tokens.json).".to_owned());
    }
    l.extend(["".to_owned(), "## Fonts".to_owned(), String::new()]);
    let or_dash = |v: Vec<String>| {
        if v.is_empty() {
            "-".to_owned()
        } else {
            v.join(", ")
        }
    };
    l.push(format!(
        "- Used: {}.",
        or_dash(r.fonts.used.iter().map(|x| md_cell(x)).collect())
    ));
    l.push(format!(
        "- Not in the registry: {}.",
        or_dash(r.fonts.not_in_registry.iter().map(|x| md_cell(x)).collect())
    ));
    l.push(format!(
        "- Faces that did not load: {}.",
        or_dash(unique(&r.fonts.failed).iter().map(|x| md_cell(x)).collect())
    ));
    l.extend([
        "".to_owned(),
        "## Network and errors".to_owned(),
        String::new(),
    ]);
    l.push(format!(
        "- Requests: {}. Blocked: {}. Missing files (404): {}. External references in the text: {}.",
        r.network.requests,
        r.network.blocked.len(),
        r.network.missing.len(),
        r.network.external_refs.len()
    ));
    for u in r.network.external_refs.iter().take(10) {
        l.push(format!(
            "  - `{}`",
            md_cell(&u.chars().take(120).collect::<String>())
        ));
    }
    l.push(format!("- Page errors: {}.", r.errors.len()));
    for e in r.errors.iter().take(10) {
        l.push(format!(
            "  - {}",
            md_cell(&e.text.chars().take(200).collect::<String>())
        ));
    }
    l.join("\n") + "\n"
}

/// Sections of the `spec.md` skeleton.
pub const SPEC_SECTIONS: [&str; 9] = [
    "Goal",
    "Place in the flow",
    "States",
    "Blocks",
    "Data",
    "Input",
    "New needs",
    "Rule conflicts",
    "Open questions",
];

/// `spec.md` skeleton (`specSkeleton`), ASCII only.
pub fn spec_skeleton(r: &IntakeReport) -> String {
    let fact = |s: &str| -> String {
        match s {
            "Blocks" => format!("Measured: {} boxed blocks. Give each block a pattern of the vocabulary (tabs, rotating filter, tile grid, ribbon, list, popup).", r.grid.blocks),
            "Input" => {
                if r.navigation.axes.is_empty() {
                    "No prompt axis is measured. List each action on pad and on keyboard.".to_owned()
                } else {
                    format!("Measured prompt axes: {}. List each action on pad and on keyboard.", r.navigation.axes.iter().map(|a| a.axis.as_str()).collect::<Vec<_>>().join(", "))
                }
            }
            "New needs" => {
                if r.tokens.registry {
                    let nn = if r.fonts.not_in_registry.is_empty() { "none".to_owned() } else { r.fonts.not_in_registry.join(", ") };
                    format!("Measured: {} distinct computed values are not tokens; fonts not in the registry: {nn}.", r.tokens.computed.values().map(Vec::len).sum::<usize>())
                } else {
                    "No token registry in the project.".to_owned()
                }
            }
            "Rule conflicts" => {
                if r.findings.is_empty() {
                    "No conflict is measured.".to_owned()
                } else {
                    r.findings.iter().map(|f| format!("- {}: {}", f.rule, f.message)).collect::<Vec<_>>().join("\n")
                }
            }
            "Open questions" => "Each question with a default answer.".to_owned(),
            _ => "TBD.".to_owned(),
        }
    };
    let mut l = vec![
        format!("# Intake spec: {}", r.name),
        String::new(),
        format!("Skeleton written by turboux intake check on {}. Source: `{}`. Facts: report.md. Describe what the screen DOES; do not copy its CSS, sizes or names.", r.date, r.source),
        String::new(),
    ];
    for s in SPEC_SECTIONS {
        l.push(format!("## {s}"));
        l.push(String::new());
        l.push(fact(s));
        l.push(String::new());
    }
    l.join("\n")
        .chars()
        .flat_map(|c| {
            if c.is_ascii() {
                vec![c]
            } else {
                vec!['?'; c.len_utf16()]
            }
        })
        .collect()
}

/// Options of [`check`].
#[derive(Clone, Debug)]
pub struct CheckOptions {
    /// Intake name.
    pub name: String,
    /// The page file.
    pub file: PathBuf,
    /// Output folder (`<project>/intake/<name>`).
    pub out_dir: PathBuf,
    /// Design size.
    pub size: [u32; 2],
    /// Real settle time in ms after the load.
    pub settle_ms: u64,
    /// HTTP ports.
    pub http_ports: Vec<u16>,
    /// DevTools port.
    pub cdp_port: u16,
    /// Grid.
    pub grid: Option<Grid>,
    /// `rules/navigation.json`.
    pub nav: Option<Value>,
    /// `tokens/tokens.json`.
    pub registry: Option<Value>,
    /// Hard time limit of the browser part.
    pub time_limit: Duration,
    /// Memory limit of the browser process tree.
    pub memory_limit: u64,
    /// Browser executable.
    pub executable: Option<PathBuf>,
}

/// Result of [`check`].
pub struct CheckResult {
    /// The report.
    pub report: IntakeReport,
    /// `false` when `spec.md` existed and was kept.
    pub wrote_spec: bool,
    /// Block count of the page.
    pub block_count: u64,
}

/// Largest page file accepted.
pub const MAX_PAGE_FILE: u64 = 32 << 20;

fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| char::from(b)).collect()
}

/// Runs the intake check and writes `capture.png`, `report.json`, `report.md` and `spec.md`
/// (only when absent). Fails on a missing or too large page, a browser that cannot start, the
/// hard time limit, or a page that returns more data than a limit allows.
pub async fn check(opts: &CheckOptions, log: &mut dyn FnMut(&str)) -> CaptureResult<CheckResult> {
    let len = std::fs::metadata(&opts.file)
        .map_err(|e| CaptureError::io("read", &opts.file, e))?
        .len();
    if len > MAX_PAGE_FILE {
        return Err(CaptureError::Limit(format!(
            "page larger than {} MB",
            MAX_PAGE_FILE >> 20
        )));
    }
    let bytes = std::fs::read(&opts.file).map_err(|e| CaptureError::io("read", &opts.file, e))?;
    let html = latin1(&bytes);
    let mut pages = HashMap::new();
    pages.insert("/index.html".to_owned(), Arc::new(bytes));
    let srv = server::serve(
        ServeConfig {
            root: None,
            pages,
            allow: None,
            block_external: true,
        },
        &opts.http_ports,
    )
    .await?;
    let base = srv.url().to_owned();
    let own = base.trim_end_matches('/').to_owned();
    let [w, h] = opts.size;
    let launch_opts = LaunchOptions {
        width: w,
        height: h,
        port: opts.cdp_port,
        executable: opts.executable.clone(),
        extra_args: OFFLINE_FLAGS.iter().map(|s| (*s).to_owned()).collect(),
        memory_limit: Some(opts.memory_limit),
        ..LaunchOptions::default()
    };
    let browser = match launch(&launch_opts).await {
        Ok(b) => b,
        Err(e) => {
            srv.close().await;
            return Err(e);
        }
    };
    log(&format!(
        "browser pid {}, page {base}index.html ({})",
        browser.pid(),
        opts.file.display()
    ));
    let run = async {
        let mut page = browser.new_page(Some((w, h))).await?;
        // Request interception: only the page origin passes; anything else fails in the browser.
        let mut events = page.subscribe(4096);
        let sender = page.sender();
        let prefix = format!("{own}/");
        let interceptor = tokio::spawn(async move {
            while let Some((m, p)) = events.recv().await {
                if m != "Fetch.requestPaused" {
                    continue;
                }
                let Some(id) = p
                    .get("requestId")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                else {
                    continue;
                };
                let url = p
                    .get("request")
                    .and_then(|r| r.get("url"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let (method, params) = if url.starts_with(&prefix) {
                    ("Fetch.continueRequest", json!({ "requestId": id }))
                } else {
                    (
                        "Fetch.failRequest",
                        json!({ "requestId": id, "errorReason": "BlockedByClient" }),
                    )
                };
                let _ = sender.send(method, params, Duration::from_secs(5)).await;
            }
        });
        page.send(
            "Fetch.enable",
            json!({ "patterns": [{ "urlPattern": "*" }] }),
        )
        .await?;
        page.set_viewport(w, h).await?;
        if let Err(e) = page
            .goto(
                &format!("{base}index.html"),
                Some("document.readyState === 'complete'"),
                Duration::from_secs(20),
            )
            .await
        {
            page.push_error(PageError {
                kind: "load".to_owned(),
                source: None,
                text: e.to_string(),
                url: None,
                line: None,
            });
            // A script that loops blocks the page: stop it, so the next calls can run.
            let _ = page
                .send_with(
                    "Runtime.terminateExecution",
                    json!({}),
                    Duration::from_secs(2),
                )
                .await;
        }
        page.wait_network_idle(Duration::from_millis(150), Duration::from_secs(8))
            .await;
        tokio::time::sleep(Duration::from_millis(opts.settle_ms)).await;
        let png = page
            .screenshot(Some(Clip {
                x: 0.0,
                y: 0.0,
                width: f64::from(w),
                height: f64::from(h),
                scale: 1.0,
            }))
            .await?;
        let mv = page
            .eval(&measure_expression(400), Duration::from_secs(60), true)
            .await?;
        check_strings(&mv, MAX_PAGE_STRING, "page facts")?;
        let measure: Measure = serde_json::from_value(mv)
            .map_err(|e| CaptureError::Invalid(format!("page facts: {e}")))?;
        let (count, urls) = page.requests();
        if usize::try_from(count).unwrap_or(usize::MAX) > MAX_REQUEST_URLS
            || urls.len() < usize::try_from(count).unwrap_or(usize::MAX)
        {
            return Err(CaptureError::Limit(format!(
                "the page made more than {MAX_REQUEST_URLS} requests"
            )));
        }
        let errors = page.errors();
        interceptor.abort();
        page.close().await;
        CaptureResult::Ok((png, measure, urls, errors))
    };
    let res = tokio::time::timeout(opts.time_limit, run).await;
    if matches!(res, Ok(Ok(_))) {
        browser.close().await;
    } else {
        // A page that failed may not answer a polite close: stop the tree at once.
        browser.kill().await;
    }
    srv.close().await;
    let (png, measure, urls, all_errors) = match res {
        Ok(r) => r?,
        Err(_) => {
            return Err(CaptureError::Timeout(format!(
                "intake check: time limit of {} s reached",
                opts.time_limit.as_secs()
            )))
        }
    };
    let mut network = Network::default();
    for u in &urls {
        let l = u.to_ascii_lowercase();
        if l.starts_with("data:") || l.starts_with("blob:") || l.starts_with("about:") {
            continue;
        }
        network.requests += 1;
        if !u.starts_with(&own) {
            network.blocked.push(u.chars().take(200).collect());
        }
    }
    // A blocked request is reported by the CSP (or by the interception) as an error: list it
    // once, as a blocked request. A missing relative file (404) is a fact of the page, not a
    // script error. The browser asks for /favicon.ico by itself: never a fact of the page.
    let rest: Vec<PageError> = all_errors
        .into_iter()
        .filter(|e| {
            let t = e.text.to_ascii_lowercase();
            !t.contains("content security policy")
                && !e.text.contains("ERR_BLOCKED_BY_CLIENT")
                && !e.url.as_deref().unwrap_or("").ends_with("/favicon.ico")
        })
        .collect();
    let is_404 =
        |e: &PageError| e.source.as_deref() == Some("network") && e.text.contains("status of 404");
    network.missing = rest
        .iter()
        .filter(|e| is_404(e))
        .map(|e| {
            e.url
                .as_deref()
                .unwrap_or("")
                .replacen(&own, "", 1)
                .chars()
                .take(200)
                .collect()
        })
        .collect();
    let errors: Vec<PageError> = rest.into_iter().filter(|e| !is_404(e)).collect();
    let source = opts.file.display().to_string().replace('\\', "/");
    let report = build_report(&ReportInput {
        name: &opts.name,
        source: &source,
        html: &html,
        measure: &measure,
        network: &network,
        errors: &errors,
        grid: opts.grid.as_ref(),
        nav: opts.nav.as_ref(),
        registry: opts.registry.as_ref(),
        date: crate::golden::capture::now_iso(),
    });
    let dir = &opts.out_dir;
    std::fs::create_dir_all(dir).map_err(|e| CaptureError::io("create folder", dir, e))?;
    let write =
        |p: &Path, b: &[u8]| std::fs::write(p, b).map_err(|e| CaptureError::io("write", p, e));
    write(&dir.join("capture.png"), &png)?;
    write(
        &dir.join("report.json"),
        to_text(&report, JsonStyle::CONTRACT)?.as_bytes(),
    )?;
    write(&dir.join("report.md"), report_markdown(&report).as_bytes())?;
    let spec = dir.join("spec.md");
    let wrote_spec = !spec.exists();
    if wrote_spec {
        write(&spec, spec_skeleton(&report).as_bytes())?;
    }
    Ok(CheckResult {
        report,
        wrote_spec,
        block_count: measure.block_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nav() -> Value {
        json!({ "axes": [
            { "id": "LB/RB", "role": "tabs", "glyphs": ["Gamepad_LeftShoulder", "Gamepad_RightShoulder"], "pairs": [["A", "E"]] },
            { "id": "LT/RT", "role": "tabs", "glyphs": ["Gamepad_LeftTriggerAxis", "Gamepad_RightTriggerAxis"], "pairs": [["PageUp", "PageDown"]] },
        ] })
    }

    fn registry() -> Value {
        json!({ "version": 1, "revision": 1, "groups": { "color": [{ "name": "c", "value": "#fff" }], "fontSize": [{ "name": "s", "value": "18px" }], "radius": [{ "name": "r", "value": "6px" }], "fontFamily": [{ "name": "f", "value": "Demo, sans-serif" }] } })
    }

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| (*x).to_owned()).collect()
    }

    #[test]
    fn grid_check_on_near_off() {
        let grid = Grid {
            v: vec![76.0, 164.0, 196.0],
            h: vec![52.0, 156.0],
            tolerance: 0.5,
            near_miss: None,
        };
        let r = grid_check(
            &[
                Block {
                    label: "a".into(),
                    rect: [76.0, 156.0, 88.0, 100.0],
                },
                Block {
                    label: "b".into(),
                    rect: [79.0, 52.0, 200.0, 104.0],
                },
            ],
            Some(&grid),
            6.0,
        );
        assert_eq!((r.edges, r.on, r.near), (8, 5, 1));
        assert_eq!(
            r.near_list[0],
            NearMiss {
                block: "b".into(),
                edge: "left".into(),
                value: 79.0,
                line: 76.0,
                delta: 3.0
            }
        );
        assert!(!grid_check(&[], None, 6.0).configured);
    }

    #[test]
    fn prompt_axes() {
        let n = nav();
        assert_eq!(
            prompt_axes_from_hints(&s(&["LB", "Tabs", "RB"]), Some(&n))
                .iter()
                .map(|a| a.axis.as_str())
                .collect::<Vec<_>>(),
            ["LB/RB"]
        );
        assert!(prompt_axes_from_hints(&s(&["LB"]), Some(&n)).is_empty());
        let two = prompt_axes_from_hints(&s(&["L1", "R1", "PageUp", "PageDown"]), Some(&n));
        assert_eq!(
            two.iter().map(|a| a.axis.as_str()).collect::<Vec<_>>(),
            ["LB/RB", "LT/RT"]
        );
        assert_eq!(two[1].by, "keys PageUp/PageDown");
        assert_eq!(
            prompt_axes_from_hints(
                &s(&[
                    "img/glyphs/Gamepad_LeftTriggerAxis.png",
                    "Gamepad_RightTriggerAxis"
                ]),
                Some(&n)
            )[0]
            .axis,
            "LT/RT"
        );
    }

    #[test]
    fn raw_values_fonts_report_markdown_spec() {
        let html = "<style>.a{color:#fff;font-size:18px}.b{color:#ff0000;font-size:13px;border-radius:6px}</style><link href=\"https://fonts.example/x.css\">";
        let c = |color: Option<&str>,
                 fs: Option<&str>,
                 family: Option<&str>,
                 bg: Option<&str>,
                 radius: Option<&str>| Computed {
            color: color.map(str::to_owned),
            font_size: fs.map(str::to_owned),
            family: family.map(str::to_owned),
            bg: bg.map(str::to_owned),
            radius: radius.map(str::to_owned),
        };
        let computed = vec![
            c(
                Some("rgb(255, 255, 255)"),
                Some("18px"),
                Some("Demo, sans-serif"),
                None,
                None,
            ),
            c(
                Some("rgb(255, 0, 0)"),
                Some("13px"),
                Some("Other"),
                None,
                None,
            ),
            c(None, None, None, Some("rgb(1, 2, 3)"), Some("6px")),
        ];
        let reg = registry();
        let raw = raw_values(html, &computed, Some(&reg));
        let vals = |m: &OrderedMap<String, Vec<Counted>>, g: &str| {
            m.get(g)
                .unwrap()
                .iter()
                .map(|v| v.value.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(vals(&raw.source, "color"), ["#ff0000"]);
        assert_eq!(vals(&raw.source, "fontSize"), ["13px"]);
        let mut cc = vals(&raw.computed, "color");
        cc.sort();
        assert_eq!(cc, ["rgb(1, 2, 3)", "rgb(255, 0, 0)"]);
        assert!(raw.computed.get("radius").unwrap().is_empty());
        let fonts = font_report(
            &[Face {
                family: "Other".into(),
                weight: "400".into(),
                style: "normal".into(),
                status: "error".into(),
            }],
            &s(&["Demo, sans-serif", "\"Other\", serif"]),
            Some(&reg),
        );
        assert_eq!(fonts.not_in_registry, ["Other"]);
        assert_eq!(fonts.failed, ["Other"]);
        assert_eq!(
            external_refs(&format!("{html}<svg xmlns=\"http://www.w3.org/2000/svg\">")),
            ["https://fonts.example/x.css"]
        );
        let measure = Measure {
            title: "T".into(),
            viewport: vec![1920.0, 1080.0],
            elements: 10,
            blocks: vec![Block {
                label: "div.p".into(),
                rect: [79.0, 156.0, 100.0, 100.0],
            }],
            hints: s(&["LB", "RB", "LT", "RT"]),
            computed,
            fonts_used: s(&["Demo", "Other"]),
            ..Measure::default()
        };
        let network = Network {
            requests: 2,
            blocked: s(&["https://fonts.example/x.css"]),
            missing: s(&["/a.png"]),
        };
        let grid = Grid {
            v: vec![76.0],
            h: vec![156.0],
            tolerance: 0.5,
            near_miss: Some(6.0),
        };
        let n = nav();
        let r = build_report(&ReportInput {
            name: "n",
            source: "page.html",
            html,
            measure: &measure,
            network: &network,
            errors: &[],
            grid: Some(&grid),
            nav: Some(&n),
            registry: Some(&reg),
            date: "2026-12-04T00:00:00Z".into(),
        });
        assert_eq!(r.navigation.tab_axes, 2);
        let rules: Vec<&str> = r.findings.iter().map(|f| f.rule.as_str()).collect();
        for k in [
            "nav.single-tabs",
            "grid.block-on-grid",
            "token.no-raw-value",
            "fonts",
            "offline",
        ] {
            assert!(rules.contains(&k), "{k}");
        }
        let md = report_markdown(&r);
        assert!(md.contains("Rule conflict: more than one tab-style axis"));
        let spec = spec_skeleton(&r);
        for s in SPEC_SECTIONS {
            assert!(spec.lines().any(|l| l == format!("## {s}")));
        }
        assert!((spec + &md)
            .bytes()
            .all(|b| b == b'\n' || b == b'\t' || (32..127).contains(&b)));
    }
}
