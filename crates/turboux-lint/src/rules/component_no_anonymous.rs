//! `component.no-anonymous`: repeated elements with no element ID and the same class signature,
//! per screen (`live-contract.md` 9.2). Each cluster is a component candidate: map it in
//! `ids/<screen>.json` or accept it as a one-off. Info only, with the ratchet: a new cluster on a
//! screen is a new key.

use std::collections::HashSet;

use crate::components::anonymous_clusters;
use crate::engine::{Finding, Rule, RuleCtx};
use crate::error::LintResult;
use crate::js;
use crate::rules::SCREEN_STATE;

pub(crate) struct ComponentNoAnonymous;

impl Rule for ComponentNoAnonymous {
    fn id(&self) -> &'static str {
        "component.no-anonymous"
    }

    fn describe(&self) -> &'static str {
        "Repeated unmapped elements with the same class signature (component candidates), per screen"
    }

    fn check(&self, ctx: &mut RuleCtx<'_, '_>) -> LintResult<Vec<Finding>> {
        let Some(golden) = ctx.golden else {
            return Ok(ctx.not_configured("needs --golden (geometry with element IDs)"));
        };
        let cfg = ctx.rule_data("components")?.unwrap_or_default();
        let min_repeat = js::get(&cfg, "minRepeat").map_or(3.0, js::to_number);
        let mut clusters = anonymous_clusters(golden, ctx.state_screens(), min_repeat)?;
        let ignore: HashSet<String> = js::get_arr(&cfg, "ignore")
            .into_iter()
            .flatten()
            .map(js::string_of)
            .collect();
        let screens = clusters.len();
        clusters.sort_by(|a, b| js::cmp(&a.0, &b.0));
        let mut findings = Vec::new();
        for (screen, mut sigs) in clusters {
            sigs.sort_by(|a, b| js::cmp(&a.0, &b.0));
            for (sig, v) in sigs {
                if ignore.contains(&sig) {
                    continue;
                }
                let mut f = Finding::new(
                    "info",
                    format!("{screen}|{sig}"),
                    format!(
                        "{} repeated unmapped \"{sig}\" on {screen} ({} state(s), for example {}): map it as a component or accept it as a one-off",
                        v.count,
                        v.states.len(),
                        v.state
                    ),
                    SCREEN_STATE,
                );
                f.screen = Some(screen.clone());
                f.state = Some(v.state.clone());
                findings.push(f);
            }
        }
        ctx.stat("clusters", js::count(findings.len()));
        ctx.stat("screens", js::count(screens));
        Ok(findings)
    }
}
