//! `nav.single-tabs`: a page has at most one tab-style navigation axis. A second level must use
//! a pattern of the vocabulary (rotating filter, scrollable tiles, ribbon), declared per state.
//! Detection, from project data: the prompts of the action bar (glyph names, read back from the
//! geometry hash of each glyph picture) and the visible tab bar elements.
//!
//! Limits: an axis with no prompt and no declared tab bar is not seen; a prompt label decides
//! when a pair of keys is not navigation (for example a zoom on the triggers).

use std::collections::HashSet;

use turboux_core::json::Json;

use crate::assets::AssetIndex;
use crate::engine::{Finding, Rule, RuleCtx};
use crate::error::LintResult;
use crate::golden::{wanted_classes, GeomView};
use crate::js;
use crate::rules::STATE;

pub(crate) struct NavSingleTabs;

/// One navigation axis of an action bar.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PromptAxis {
    /// Axis ID of the data.
    pub axis: String,
    /// Role (`tabs` by default).
    pub role: String,
    /// Prompt label.
    pub label: String,
}

fn is_direct_child(parent: &str, path: &str) -> bool {
    path.len() > parent.len()
        && path.starts_with(parent)
        && path.as_bytes().get(parent.len()) == Some(&b'>')
        && !path
            .get(parent.len() + 1..)
            .is_some_and(|r| r.contains('>'))
}

/// `promptAxes`: the visible action bar of one state and the axes of its prompts. Returns the
/// bar element index and the axes.
pub fn prompt_axes(
    view: &GeomView,
    cfg: &Json,
    index: &AssetIndex,
) -> (Option<usize>, Vec<PromptAxis>) {
    let bar_cfg = cfg.get("actionBar").cloned().unwrap_or(Json::Null);
    let bar_want = wanted_classes(
        &bar_cfg
            .get("cls")
            .map_or_else(|| "undefined".to_owned(), js::string_of),
    );
    let any_level = bar_cfg.get("topLevel") == Some(&Json::Bool(false));
    let bar = view.elements().find(|(i, e)| {
        view.is_visible(*i)
            && view.has_classes(*i, &bar_want)
            && (any_level || !e.path.contains('>'))
    });
    let Some((bar_i, bar)) = bar else {
        return (None, Vec::new());
    };
    let item_want = cfg
        .get("item")
        .filter(|it| js::truthy(it))
        .and_then(|it| js::get(it, "cls"))
        .map(|c| wanted_classes(&js::string_of(c)));
    let skip: HashSet<String> = js::get_arr(cfg, "notNavigation")
        .into_iter()
        .flatten()
        .map(|s| js::string_of(s).to_lowercase())
        .collect();
    let axes_cfg = js::get_arr(cfg, "axes").map_or(&[][..], Vec::as_slice);
    let mut out: Vec<PromptAxis> = Vec::new();
    for (i, it) in view.elements() {
        if !is_direct_child(&bar.path, &it.path) || !view.is_visible(i) {
            continue;
        }
        if item_want.as_ref().is_some_and(|w| !view.has_classes(i, w)) {
            continue;
        }
        let prefix = format!("{}>", it.path);
        let mut names: HashSet<&str> = HashSet::new();
        for (k, x) in view.elements() {
            if x.tag != "img" || !x.path.starts_with(&prefix) || !view.is_visible(k) {
                continue;
            }
            if let Some(rec) = x
                .src
                .as_deref()
                .filter(|s| !s.is_empty())
                .and_then(|s| index.get(s))
            {
                names.extend(rec.names.iter().map(String::as_str));
            }
        }
        let label = js::trim(&it.text).to_owned();
        for ax in axes_cfg {
            let has = |g: &Json| names.contains(js::string_of(g).as_str());
            let hit = js::get_arr(ax, "glyphs").into_iter().flatten().any(has)
                || js::get_arr(ax, "pairs")
                    .into_iter()
                    .flatten()
                    .any(|p| p.as_array().is_some_and(|p| p.iter().all(has)));
            if !hit || skip.contains(&label.to_lowercase()) {
                continue;
            }
            let id = ax
                .get("id")
                .map_or_else(|| "undefined".to_owned(), js::string_of);
            if !out.iter().any(|o| o.axis == id) {
                out.push(PromptAxis {
                    axis: id,
                    role: js::get_text(ax, "role").unwrap_or_else(|| "tabs".to_owned()),
                    label: label.clone(),
                });
            }
        }
    }
    (Some(bar_i), out)
}

impl Rule for NavSingleTabs {
    fn id(&self) -> &'static str {
        "nav.single-tabs"
    }

    fn describe(&self) -> &'static str {
        "At most one tab-style navigation axis per state (prompts and tab bars)"
    }

    fn check(&self, ctx: &mut RuleCtx<'_, '_>) -> LintResult<Vec<Finding>> {
        let cfg = ctx.rule_data("navigation")?;
        let Some(cfg) =
            cfg.filter(|c| js::get_arr(c, "axes").is_some() && js::get(c, "actionBar").is_some())
        else {
            return Ok(
                ctx.not_configured("no rules/navigation.json with \"actionBar\" and \"axes\"")
            );
        };
        let Some(golden) = ctx.golden else {
            return Ok(ctx.not_configured("needs --golden"));
        };
        let index = ctx.ctx.asset_index()?;
        let mut allow: Vec<(String, String)> = Vec::new();
        for a in js::get_arr(&cfg, "allow").into_iter().flatten() {
            let state = a
                .get("state")
                .map_or_else(|| "undefined".to_owned(), js::string_of);
            let reason = a
                .get("reason")
                .map_or_else(|| "undefined".to_owned(), js::string_of);
            match allow.iter_mut().find(|x| x.0 == state) {
                Some(slot) => slot.1 = reason,
                None => allow.push((state, reason)),
            }
        }
        let tab_bars: Vec<(Vec<String>, String)> = js::get_arr(&cfg, "tabBars")
            .into_iter()
            .flatten()
            .map(|tb| {
                let cls = tb
                    .get("cls")
                    .map_or_else(|| "undefined".to_owned(), js::string_of);
                let name = js::get_text(tb, "name").unwrap_or_else(|| cls.clone());
                (wanted_classes(&cls), name)
            })
            .collect();
        let severity = js::get_text(&cfg, "severity").unwrap_or_else(|| "error".to_owned());
        let mut findings = Vec::new();
        let (mut with_bar, mut multi, mut axis_states) = (0, 0, 0);
        for (gi, sid) in golden.ids.iter().enumerate() {
            let view = golden.geom(gi)?;
            let (bar, axes) = prompt_axes(&view, &cfg, index);
            if bar.is_some() {
                with_bar += 1;
            }
            let tabs: Vec<&PromptAxis> = axes.iter().filter(|a| a.role == "tabs").collect();
            let bars: Vec<&str> = tab_bars
                .iter()
                .filter(|(want, _)| {
                    view.elements()
                        .any(|(i, _)| view.is_visible(i) && view.has_classes(i, want))
                })
                .map(|(_, name)| name.as_str())
                .collect();
            if !tabs.is_empty() {
                axis_states += 1;
            }
            let n = tabs.len().max(bars.len());
            if n < 2 {
                continue;
            }
            multi += 1;
            let axes_text = if tabs.is_empty() {
                "no prompt axis".to_owned()
            } else {
                tabs.iter()
                    .map(|a| format!("{} (\"{}\")", a.axis, a.label))
                    .collect::<Vec<_>>()
                    .join(" + ")
            };
            let what = if bars.is_empty() {
                axes_text
            } else {
                format!("{axes_text}; tab bars: {}", bars.join(", "))
            };
            if let Some((_, reason)) = allow.iter().find(|a| a.0 == *sid) {
                ctx.note(format!("{sid}: allowed ({reason}): {what}"));
                continue;
            }
            let mut f = Finding::new(
                &severity,
                sid.clone(),
                format!("{n} tab-style axes: {what}"),
                STATE,
            );
            f.state = Some(sid.clone());
            findings.push(f);
        }
        ctx.stat("statesWithActionBar", js::count(with_bar));
        ctx.stat("statesWithATabAxis", js::count(axis_states));
        ctx.stat("statesWithMoreThanOne", js::count(multi));
        Ok(findings)
    }
}
