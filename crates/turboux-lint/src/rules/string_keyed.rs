//! `string.keyed`: a text that is the same in two languages, and has letters, is a candidate for
//! a string with no key (the page did not translate it). The project lists pairs of states (the
//! same setup in two languages) and an allow-list of texts that stay the same.
//!
//! Limits: a candidate is not a proof. Elements are paired by their geometry path, so a state
//! pair with another structure is skipped. `allowPatterns` are compiled by the `regex` crate
//! (linear time, case-insensitive): no lookaround and no backreference, and `\d`, `\w`, `\b`
//! are Unicode-aware where JavaScript reads them as ASCII.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::{Regex, RegexBuilder};
use turboux_core::json::Json;

use crate::assets::REGEX_SIZE_LIMIT;
use crate::engine::{Finding, Rule, RuleCtx};
use crate::error::{LintError, LintResult};
use crate::js;
use crate::rules::STATE_ELEMENT;

pub(crate) struct StringKeyed;

fn letter_count(s: &str) -> usize {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\p{L}").ok())
        .as_ref()
        .map_or(0, |re| re.find_iter(s).count())
}

fn pair_of(p: &Json) -> LintResult<(String, String)> {
    let undefined = || "undefined".to_owned();
    match p {
        Json::Array(items) => Ok((
            items.first().map_or_else(undefined, js::string_of),
            items.get(1).map_or_else(undefined, js::string_of),
        )),
        Json::String(s) => {
            let mut c = s.chars();
            Ok((
                c.next().map_or_else(undefined, String::from),
                c.next().map_or_else(undefined, String::from),
            ))
        }
        _ => Err(LintError::data(
            "a pair of rules/strings.json is not a list",
        )),
    }
}

impl Rule for StringKeyed {
    fn id(&self) -> &'static str {
        "string.keyed"
    }

    fn describe(&self) -> &'static str {
        "Texts identical in two languages are candidates for strings with no key"
    }

    fn check(&self, ctx: &mut RuleCtx<'_, '_>) -> LintResult<Vec<Finding>> {
        let cfg = ctx.rule_data("strings")?;
        let Some(cfg) = cfg.filter(|c| js::get_arr(c, "pairs").is_some()) else {
            return Ok(ctx.not_configured("no rules/strings.json with \"pairs\""));
        };
        let Some(golden) = ctx.golden else {
            return Ok(ctx.not_configured("needs --golden"));
        };
        let allow: HashSet<String> = js::get_arr(&cfg, "allow")
            .into_iter()
            .flatten()
            .map(|s| js::string_of(s).to_lowercase())
            .collect();
        let mut allow_re = Vec::new();
        for p in js::get_arr(&cfg, "allowPatterns").into_iter().flatten() {
            let text = js::string_of(p);
            let re = RegexBuilder::new(&text)
                .case_insensitive(true)
                .size_limit(REGEX_SIZE_LIMIT)
                .build()
                .map_err(|e| LintError::data(format!("allowPatterns \"{text}\": {e}")))?;
            allow_re.push(re);
        }
        let min_letters = js::get_num(&cfg, "minLetters", 2.0);
        let severity = js::get_text(&cfg, "severity").unwrap_or_else(|| "warning".to_owned());
        let pairs = js::get_arr(&cfg, "pairs").map_or(&[][..], Vec::as_slice);
        let mut findings = Vec::new();
        let (mut compared, mut same, mut translated, mut skipped, mut allowed) = (0, 0, 0, 0, 0);
        for p in pairs {
            let (a, b) = pair_of(p)?;
            let (Some(ia), Some(ib)) = (golden.position(&a), golden.position(&b)) else {
                skipped += 1;
                ctx.note(format!("pair {a} / {b}: state missing in the golden set"));
                continue;
            };
            let ga = golden.geom(ia)?;
            let gb = golden.geom(ib)?;
            let mut by_path: HashMap<&str, usize> = HashMap::with_capacity(gb.geom.elements.len());
            for (i, e) in gb.elements() {
                by_path.insert(&e.path, i);
            }
            let mut seen: HashSet<String> = HashSet::new();
            for (ia_el, ea) in ga.elements() {
                let Some(&ib_el) = by_path.get(ea.path.as_str()) else {
                    continue;
                };
                let Some(eb) = gb.geom.elements.get(ib_el) else {
                    continue;
                };
                if eb.tag != ea.tag
                    || ea.text.is_empty()
                    || eb.text.is_empty()
                    || !ga.is_visible(ia_el)
                    || !gb.is_visible(ib_el)
                {
                    continue;
                }
                if js::countf(letter_count(&ea.text)) < min_letters {
                    continue;
                }
                compared += 1;
                if ea.text != eb.text {
                    translated += 1;
                    continue;
                }
                same += 1;
                let t = js::trim(&ea.text);
                if allow.contains(&t.to_lowercase()) || allow_re.iter().any(|re| re.is_match(t)) {
                    allowed += 1;
                    continue;
                }
                if !seen.insert(t.to_owned()) {
                    continue;
                }
                let mut f = Finding::new(
                    &severity,
                    format!("{b}|{t}"),
                    format!(
                        "\"{t}\" is the same in {a} and {b}: no translation, maybe no string key"
                    ),
                    STATE_ELEMENT,
                );
                f.state = Some(b.clone());
                f.element = Some(
                    ea.id
                        .as_ref()
                        .map_or_else(|| ea.path.clone(), |id| id.as_str().to_owned()),
                );
                findings.push(f);
            }
        }
        ctx.stat("pairs", js::count(pairs.len().saturating_sub(skipped)));
        ctx.stat("textsCompared", js::count(compared));
        ctx.stat("translated", js::count(translated));
        ctx.stat("identical", js::count(same));
        ctx.stat("identicalAllowed", js::count(allowed));
        Ok(findings)
    }
}
