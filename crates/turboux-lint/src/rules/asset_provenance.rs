//! `asset.provenance`: each asset file of the project, and each asset that a golden state
//! shows, must match a record of `provenance.json`. No record = error, `unknown` = warning,
//! `ai-placeholder` = info (listed so the owner sees what still stands in for real art).
//!
//! Limits: element records (selectors) need a live page, so they are listed, not checked.

use std::collections::{BTreeSet, HashMap, HashSet};

use turboux_core::json::Json;

use crate::assets::{element_asset_refs, resolve_asset_ref, ProvenanceRules, RefKind};
use crate::engine::{Finding, Rule, RuleCtx};
use crate::error::LintResult;
use crate::js::{self, JsObject};
use crate::project::{exists, walk_files};
use crate::provenance::provenance_folders;
use crate::rules::{ELEMENT, FILE};

pub(crate) struct AssetProvenance;

struct Used {
    states: Vec<String>,
    state_set: HashSet<String>,
    kind: RefKind,
    names: Vec<String>,
}

impl Rule for AssetProvenance {
    fn id(&self) -> &'static str {
        "asset.provenance"
    }

    fn describe(&self) -> &'static str {
        "Each asset (folder file or asset shown in a state) has a provenance record"
    }

    #[allow(clippy::too_many_lines)] // One pass in the order of the reference, kept in one place.
    fn check(&self, ctx: &mut RuleCtx<'_, '_>) -> LintResult<Vec<Finding>> {
        let shared = ctx.ctx;
        let Some(prov) = shared
            .provenance
            .as_ref()
            .filter(|p| js::get_arr(p, "assets").is_some())
        else {
            return Ok(ctx.not_configured("no provenance.json with an \"assets\" list"));
        };
        let cfg = ctx.rule_data("provenance")?;
        let folders = provenance_folders(
            cfg.as_ref().filter(|c| js::truthy(c)),
            ctx.project.asset_dirs(),
        );
        let store = &ctx.project.store;
        let files = walk_files(store, &folders, &|_| true)?;
        let file_set: HashSet<&str> = files.iter().map(String::as_str).collect();
        let mut used: Vec<(String, Used)> = Vec::new();
        let mut used_index: HashMap<String, usize> = HashMap::new();
        let (mut unresolved, mut inline) = (0, 0);
        if let Some(golden) = ctx.golden {
            let index = ctx.ctx.asset_index()?;
            for (gi, sid) in golden.ids.iter().enumerate() {
                let view = golden.geom(gi)?;
                for (i, e) in view.elements() {
                    if !view.is_visible(i) {
                        continue;
                    }
                    for r in element_asset_refs(e) {
                        let a = resolve_asset_ref(&r, index);
                        match a.kind {
                            RefKind::Unresolved => {
                                unresolved += 1;
                                continue;
                            }
                            RefKind::Inline => {
                                inline += 1;
                                continue;
                            }
                            _ => {}
                        }
                        let k = match used_index.get(&a.path) {
                            Some(&k) => k,
                            None => {
                                used_index.insert(a.path.clone(), used.len());
                                used.push((
                                    a.path.clone(),
                                    Used {
                                        states: Vec::new(),
                                        state_set: HashSet::new(),
                                        kind: a.kind,
                                        names: a.names.clone(),
                                    },
                                ));
                                used.len() - 1
                            }
                        };
                        if let Some((_, u)) = used.get_mut(k) {
                            if u.state_set.insert(sid.clone()) {
                                u.states.push(sid.clone());
                            }
                        }
                    }
                }
            }
        } else {
            ctx.note("no --golden: only the asset folders are checked");
        }
        let assets = js::get_arr(prov, "assets").map_or(&[][..], Vec::as_slice);
        let rules = ProvenanceRules::new(assets)?;
        let mut all: Vec<&str> = files
            .iter()
            .map(String::as_str)
            .chain(used.iter().map(|(p, _)| p.as_str()))
            .collect::<BTreeSet<&str>>()
            .into_iter()
            .collect();
        js::sort_strings(&mut all);
        let mut findings = Vec::new();
        let mut counts = JsObject::new();
        for path in all {
            let u = used_index
                .get(path)
                .and_then(|&k| used.get(k))
                .map(|x| &x.1);
            let where_text = u.map_or_else(
                || " Not shown in a captured state.".to_owned(),
                |u| {
                    format!(
                        " Shown in {} state(s), for example {}.",
                        u.states.len(),
                        u.states.first().map_or("", String::as_str)
                    )
                },
            );
            let names = match u {
                Some(u) if !u.names.is_empty() => {
                    format!(
                        " Source key: {}.",
                        u.names
                            .iter()
                            .take(3)
                            .cloned()
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                }
                _ => String::new(),
            };
            if u.is_some_and(|u| u.kind == RefKind::File)
                && !file_set.contains(path)
                && !exists(store, path)
            {
                let mut f = Finding::new(
                    "error",
                    format!("missing|{path}"),
                    format!("{path} is used but is not a file of the project.{where_text}"),
                    FILE,
                );
                f.file = Some(path.to_owned());
                findings.push(f);
                continue;
            }
            let rec = rules.of(path);
            let p = rec.map_or_else(
                || "none".to_owned(),
                |r| {
                    r.get("provenance")
                        .map_or_else(|| "undefined".to_owned(), js::string_of)
                },
            );
            let n = counts.get(&p).and_then(Json::as_f64).unwrap_or(0.0);
            counts.set(&p, js::num(n + 1.0));
            let mut f = match rec {
                None => Finding::new(
                    "error",
                    format!("none|{path}"),
                    format!("{path} has no provenance record.{where_text}{names}"),
                    FILE,
                ),
                Some(rec) => {
                    let sev = match p.as_str() {
                        "ai-placeholder" => "info",
                        "unknown" => "warning",
                        _ => continue,
                    };
                    let matched = rec
                        .get("match")
                        .map_or_else(|| "undefined".to_owned(), js::string_of);
                    let stands = js::get_text(rec, "standsFor")
                        .map_or(String::new(), |s| format!(", stands for {s}"));
                    Finding::new(
                        sev,
                        format!("{p}|{path}"),
                        format!("{path} is \"{p}\" (record {matched}{stands}).{where_text}"),
                        FILE,
                    )
                }
            };
            f.file = Some(path.to_owned());
            findings.push(f);
        }
        for e in js::get_arr(prov, "elements").into_iter().flatten() {
            let p = e.get("provenance").and_then(Json::as_str);
            if !matches!(p, Some("unknown" | "ai-placeholder")) {
                continue;
            }
            let selector = e.get("selector").map(js::string_of);
            let sel_text = selector.clone().unwrap_or_else(|| "undefined".to_owned());
            let mut f = Finding::new(
                "info",
                format!("element|{sel_text}"),
                format!(
                    "element record {sel_text} is \"{}\": {} (listed, not checked: selectors need a live page)",
                    p.unwrap_or(""),
                    js::get_text(e, "standsFor").unwrap_or_default()
                ),
                ELEMENT,
            );
            f.element = selector;
            findings.push(f);
        }
        ctx.stat("files", js::count(files.len()));
        ctx.stat("usedAssets", js::count(used.len()));
        ctx.stat("byProvenance", counts.into_json());
        if unresolved > 0 {
            ctx.note(format!(
                "{unresolved} hashed values in the geometry match no data URI of the sources (computed or composite values)"
            ));
        }
        if inline > 0 {
            ctx.note(format!(
                "{inline} uses of short inline data URIs (no file, not checked)"
            ));
        }
        Ok(findings)
    }
}
