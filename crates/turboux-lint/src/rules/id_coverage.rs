//! `id.coverage`: per screen, the share of visible elements that carry text or an interactive
//! role and that have an element ID. Info level: it measures how far the ID maps reach. A screen
//! is the screen map that was active in the state (geometry `idScreens`); a state with no active
//! screen map is grouped by the first part of its state ID.
//!
//! Limits: the geometry has no ARIA role, so "interactive" is declared by classes and tags.

use std::collections::HashMap;
use std::sync::OnceLock;

use regex::Regex;

use crate::engine::{Finding, Rule, RuleCtx};
use crate::error::LintResult;
use crate::golden::wanted_classes;
use crate::js::{self, JsObject};
use crate::rules::SCREEN;

pub(crate) struct IdCoverage;

/// Length in UTF-16 units of a text without white space and punctuation
/// (`text.replace(/[\s\p{P}]/gu, '').length`).
fn letters_len(text: &str) -> usize {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    let Some(re) = RE
        .get_or_init(|| Regex::new(&format!(r"[{}\p{{P}}]", js::JS_SPACE_CLASS)).ok())
        .as_ref()
    else {
        return js::len(text);
    };
    let removed: usize = re.find_iter(text).map(|m| js::len(m.as_str())).sum();
    js::len(text) - removed
}

#[derive(Default)]
struct ScreenStat {
    states: usize,
    candidates: usize,
    covered: usize,
    missing: Vec<(String, usize)>,
    missing_index: HashMap<String, usize>,
}

impl Rule for IdCoverage {
    fn id(&self) -> &'static str {
        "id.coverage"
    }

    fn describe(&self) -> &'static str {
        "Share of visible text and interactive elements that have an element ID, per screen"
    }

    #[allow(clippy::too_many_lines)] // One pass in the order of the reference.
    fn check(&self, ctx: &mut RuleCtx<'_, '_>) -> LintResult<Vec<Finding>> {
        let Some(cfg) = ctx.rule_data("ids")? else {
            return Ok(ctx.not_configured("no rules/ids.json"));
        };
        let Some(golden) = ctx.golden else {
            return Ok(ctx.not_configured("needs --golden"));
        };
        let mut with_ids = Vec::new();
        for i in 0..golden.ids.len() {
            if golden.geom(i)?.geom.id_screens.is_some() {
                with_ids.push(i);
            }
        }
        if with_ids.is_empty() {
            return Ok(ctx.not_configured(
                "the golden set has no element IDs (capture it with a project that has ID maps)",
            ));
        }
        let tags: Vec<String> = match js::get_arr(&cfg, "interactiveTags")
            .filter(|_| js::get(&cfg, "interactiveTags").is_some())
        {
            Some(list) => list.iter().map(js::string_of).collect(),
            None => ["button", "a", "input", "select", "textarea"]
                .iter()
                .map(|s| (*s).to_owned())
                .collect(),
        };
        let classes: Vec<Vec<String>> = js::get_arr(&cfg, "interactiveClasses")
            .into_iter()
            .flatten()
            .map(|c| wanted_classes(&js::string_of(c)))
            .collect();
        let min_letters = js::get_num(&cfg, "minTextChars", 1.0);
        let mut screens: Vec<(String, ScreenStat)> = Vec::new();
        let mut screen_index: HashMap<String, usize> = HashMap::new();
        for &gi in &with_ids {
            let view = golden.geom(gi)?;
            let sid = golden.ids.get(gi).map_or("", String::as_str);
            let screen = view
                .geom
                .id_screens
                .as_ref()
                .and_then(|s| s.first())
                .filter(|s| !s.is_empty())
                .cloned()
                .unwrap_or_else(|| format!("state:{}", sid.split('.').next().unwrap_or("")));
            let k = *screen_index.entry(screen.clone()).or_insert_with(|| {
                screens.push((screen, ScreenStat::default()));
                screens.len() - 1
            });
            let Some((_, s)) = screens.get_mut(k) else {
                continue;
            };
            s.states += 1;
            for (i, e) in view.elements() {
                if !view.is_visible(i) {
                    continue;
                }
                let interactive =
                    tags.contains(&e.tag) || classes.iter().any(|c| view.has_classes(i, c));
                if js::countf(letters_len(&e.text)) < min_letters && !interactive {
                    continue;
                }
                s.candidates += 1;
                if e.id.is_some() {
                    s.covered += 1;
                } else {
                    let base = if e.cls.is_empty() { &e.tag } else { &e.cls };
                    let key = base.split(' ').next().unwrap_or("").to_owned();
                    match s.missing_index.get(&key) {
                        Some(&m) => {
                            if let Some(slot) = s.missing.get_mut(m) {
                                slot.1 += 1;
                            }
                        }
                        None => {
                            s.missing_index.insert(key.clone(), s.missing.len());
                            s.missing.push((key, 1));
                        }
                    }
                }
            }
        }
        // [...screens].sort(): each [key, value] pair is compared as the text "key,[object Object]".
        screens.sort_by_cached_key(|(k, _)| {
            format!("{k},[object Object]")
                .encode_utf16()
                .collect::<Vec<u16>>()
        });
        let threshold = js::get_num(&cfg, "threshold", 0.5);
        let mut findings = Vec::new();
        let mut table = JsObject::new();
        for (screen, s) in &mut screens {
            let share = if s.candidates > 0 {
                js::countf(s.covered) / js::countf(s.candidates)
            } else {
                1.0
            };
            table.set(
                screen,
                format!(
                    "{}% of {} in {} states",
                    js::to_fixed0(share * 100.0),
                    s.candidates,
                    s.states
                )
                .into(),
            );
            if share >= threshold {
                continue;
            }
            s.missing.sort_by_key(|m| std::cmp::Reverse(m.1));
            let top: Vec<String> = s
                .missing
                .iter()
                .take(5)
                .map(|(k, n)| format!("{k} x{n}"))
                .collect();
            let mut f = Finding::new(
                "info",
                screen.clone(),
                format!(
                    "ID coverage {}% ({}/{}) is under {}% in {} state(s). Most missing: {}",
                    js::to_fixed0(share * 100.0),
                    s.covered,
                    s.candidates,
                    js::to_fixed0(threshold * 100.0),
                    s.states,
                    top.join(", ")
                ),
                SCREEN,
            );
            f.screen = Some(screen.clone());
            findings.push(f);
        }
        ctx.stat("screens", table.into_json());
        Ok(findings)
    }
}
