//! `grid.block-on-grid`: each edge of a declared block lies on a grid line (tolerance in px).
//! The grid and the list of blocks are project data (`rules/grid.json`). An edge that is close
//! to a line but not on it ("near miss", up to `nearMiss` px) is the likely mistake; an edge far
//! from every line is reported at a lower level, because a block can be off the grid on purpose.
//!
//! Limits: only declared blocks are checked; a block is matched by element ID (needs a golden
//! set with IDs) or by classes. A column count above 10000 is cut to 10000.

use turboux_core::json::Json;

use crate::engine::{Finding, Rule, RuleCtx};
use crate::error::{LintError, LintResult};
use crate::golden::{wanted_classes, GeomView};
use crate::js;
use crate::rules::STATE_ELEMENT;

/// Most columns that the grid expands.
const MAX_COLUMNS: f64 = 10_000.0;

pub(crate) struct GridBlockOnGrid;

/// The vertical and horizontal grid lines, sorted.
#[derive(Clone, Debug, PartialEq)]
pub struct GridLines {
    /// Vertical lines (x).
    pub v: Vec<f64>,
    /// Horizontal lines (y).
    pub h: Vec<f64>,
}

fn add_unique(list: &mut Vec<f64>, x: f64) {
    if !list.iter().any(|&y| y == x || (y.is_nan() && x.is_nan())) {
        list.push(x);
    }
}

fn sort_numbers(list: &mut [f64]) {
    list.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
}

fn num_or(v: Option<&Json>, default: f64) -> f64 {
    match v {
        None => default,
        Some(Json::Null) => 0.0,
        Some(x) => js::to_number(x),
    }
}

/// `gridLines` of the reference: 0, the design width, the extra lines, the margins and both
/// edges of each column; the horizontal lines of the data.
pub fn grid_lines(cfg: &Json) -> GridLines {
    let w = match js::get(cfg, "design") {
        Some(Json::Array(d)) => d.first().map_or(f64::NAN, js::to_number),
        Some(_) => f64::NAN,
        None => 1920.0,
    };
    let vertical = cfg.get("vertical").cloned().unwrap_or(Json::Null);
    let mut v = Vec::new();
    for x in [0.0, w] {
        add_unique(&mut v, x);
    }
    for x in js::get_arr(&vertical, "extra").into_iter().flatten() {
        add_unique(&mut v, js::to_number(x));
    }
    let margin = num_or(vertical.get("margin"), 0.0);
    let columns = num_or(vertical.get("columns"), 0.0);
    let column_width = num_or(vertical.get("columnWidth"), 0.0);
    let gutter = num_or(vertical.get("gutter"), 0.0);
    if columns != 0.0 && !columns.is_nan() {
        add_unique(&mut v, margin);
        add_unique(&mut v, w - margin);
        let mut i = 0.0;
        while i < columns.min(MAX_COLUMNS) {
            let x = margin + i * (column_width + gutter);
            add_unique(&mut v, x);
            add_unique(&mut v, x + column_width);
            i += 1.0;
        }
    }
    let mut h = Vec::new();
    if let Some(lines) = cfg
        .get("horizontal")
        .and_then(|hz| js::get_arr(hz, "lines"))
    {
        for x in lines {
            add_unique(&mut h, js::to_number(x));
        }
    }
    sort_numbers(&mut v);
    sort_numbers(&mut h);
    GridLines { v, h }
}

fn nearest(x: f64, lines: &[f64]) -> (Option<f64>, f64) {
    let mut best = lines.first().copied();
    let mut d = f64::INFINITY;
    for &l in lines {
        let dd = (x - l).abs();
        if dd < d {
            d = dd;
            best = Some(l);
        }
    }
    let delta = best.map_or(f64::NAN, |b| js::round2(x - b));
    (best, delta)
}

fn block_matches(view: &GeomView, i: usize, b: &Json, want: &[String]) -> bool {
    let Some(e) = view.geom.elements.get(i) else {
        return false;
    };
    if let Some(id) = js::get(b, "id") {
        return id
            .as_str()
            .is_some_and(|id| e.id.as_ref().is_some_and(|x| x.as_str() == id));
    }
    if js::get(b, "cls").is_some() {
        return view.has_classes(i, want)
            && (js::get(b, "topLevel").is_none() || !e.path.contains('>'));
    }
    false
}

fn edge_letters(b: &Json) -> Vec<String> {
    match js::get(b, "edges") {
        None => ["l", "r", "t", "b"]
            .iter()
            .map(|s| (*s).to_owned())
            .collect(),
        Some(Json::String(s)) => s.chars().map(String::from).collect(),
        Some(Json::Array(items)) => items.iter().map(js::string_of).collect(),
        Some(other) => js::string_of(other).chars().map(String::from).collect(),
    }
}

/// Result of [`check_geometry`].
#[derive(Debug, Default)]
pub struct GridResult {
    /// Findings of the state.
    pub findings: Vec<Finding>,
    /// Edges checked.
    pub edges: usize,
    /// Edges on a line.
    pub on: usize,
}

/// `checkGeometry` of the reference: the edges of the visible blocks of one state. Fails for an
/// edge letter other than `l`, `r`, `t`, `b`.
pub fn check_geometry(
    sid: &str,
    view: &GeomView,
    cfg: &Json,
    lines: &GridLines,
) -> LintResult<GridResult> {
    let tol = js::get_num(cfg, "tolerance", 0.5);
    let near = js::get_num(cfg, "nearMiss", 6.0);
    let near_sev = js::get_text(cfg, "nearMissSeverity").unwrap_or_else(|| "warning".to_owned());
    let off_sev = js::get_text(cfg, "offGridSeverity").unwrap_or_else(|| "info".to_owned());
    let mut out = GridResult::default();
    for b in js::get_arr(cfg, "blocks").into_iter().flatten() {
        let cls_text = js::get(b, "cls").map(js::string_of);
        let want = wanted_classes(cls_text.as_deref().unwrap_or(""));
        let label = js::get_text(b, "name")
            .or_else(|| js::get_text(b, "id"))
            .or_else(|| cls_text.clone())
            .unwrap_or_else(|| "undefined".to_owned());
        let letters = edge_letters(b);
        for (i, e) in view.elements() {
            if !view.is_visible(i) || !block_matches(view, i, b, &want) {
                continue;
            }
            let Some([x0, y0, w, h]) = e.rect else {
                continue;
            };
            let name = if js::get(b, "id").is_some() {
                let id = e.id.as_ref().map_or("", |x| x.as_str());
                match e.idn {
                    Some(n) => format!("{id}#{n}"),
                    None => id.to_owned(),
                }
            } else {
                let cls = cls_text.as_deref().unwrap_or("");
                let mut dotted = String::with_capacity(cls.len());
                let mut space = false;
                for c in cls.chars() {
                    if js::is_space(c) {
                        if !space {
                            dotted.push('.');
                        }
                        space = true;
                    } else {
                        dotted.push(c);
                        space = false;
                    }
                }
                format!(".{dotted}@{}", e.path)
            };
            for k in &letters {
                let (edge, vertical, raw) = match k.as_str() {
                    "l" => ("left", true, x0),
                    "r" => ("right", true, x0 + w),
                    "t" => ("top", false, y0),
                    "b" => ("bottom", false, y0 + h),
                    other => {
                        return Err(LintError::data(format!(
                            "edge \"{other}\" of block {label} is not one of l, r, t, b"
                        )))
                    }
                };
                let x = js::round2(raw);
                let (line, delta) = nearest(x, if vertical { &lines.v } else { &lines.h });
                out.edges += 1;
                if delta.abs() <= tol {
                    out.on += 1;
                    continue;
                }
                let near_miss = delta.abs() <= near;
                let mut f = Finding::new(
                    if near_miss { &near_sev } else { &off_sev },
                    format!("{sid}|{name}|{edge}"),
                    format!(
                        "{}: {edge} edge {} is {}{} px from line {} (block {label})",
                        if near_miss { "near miss" } else { "off grid" },
                        js::num_text(x),
                        if delta > 0.0 { "+" } else { "" },
                        js::num_text(delta),
                        line.map_or_else(|| "undefined".to_owned(), js::num_text),
                    ),
                    STATE_ELEMENT,
                );
                f.state = Some(sid.to_owned());
                f.element = Some(name.clone());
                out.findings.push(f);
            }
        }
    }
    Ok(out)
}

impl Rule for GridBlockOnGrid {
    fn id(&self) -> &'static str {
        "grid.block-on-grid"
    }

    fn describe(&self) -> &'static str {
        "Edges of declared blocks lie on the layout grid lines"
    }

    fn check(&self, ctx: &mut RuleCtx<'_, '_>) -> LintResult<Vec<Finding>> {
        let cfg = ctx.rule_data("grid")?;
        let Some(cfg) = cfg.filter(|c| {
            js::get(c, "vertical").is_some()
                && js::get(c, "horizontal").is_some()
                && js::get_arr(c, "blocks").is_some()
        }) else {
            return Ok(
                ctx.not_configured("no rules/grid.json with vertical, horizontal and blocks")
            );
        };
        let Some(golden) = ctx.golden else {
            return Ok(ctx.not_configured("needs --golden"));
        };
        let lines = grid_lines(&cfg);
        let by_id = js::get_arr(&cfg, "blocks")
            .into_iter()
            .flatten()
            .any(|b| js::get(b, "id").is_some());
        if by_id {
            let mut any = false;
            for i in 0..golden.ids.len() {
                if golden.geom(i)?.geom.elements.iter().any(|e| e.id.is_some()) {
                    any = true;
                    break;
                }
            }
            if !any {
                ctx.note("blocks by element ID need a golden set captured with ID maps; those blocks are not checked");
            }
        }
        let mut findings = Vec::new();
        let (mut edges, mut on) = (0, 0);
        for (i, sid) in golden.ids.iter().enumerate() {
            let view = golden.geom(i)?;
            let r = check_geometry(sid, &view, &cfg, &lines)?;
            findings.extend(r.findings);
            edges += r.edges;
            on += r.on;
        }
        let near = findings
            .iter()
            .filter(|f| f.message.starts_with("near"))
            .count();
        let off = findings
            .iter()
            .filter(|f| f.message.starts_with("off"))
            .count();
        ctx.stat("edgesChecked", js::count(edges));
        ctx.stat("edgesOnGrid", js::count(on));
        ctx.stat("nearMiss", js::count(near));
        ctx.stat("offGrid", js::count(off));
        Ok(findings)
    }
}
