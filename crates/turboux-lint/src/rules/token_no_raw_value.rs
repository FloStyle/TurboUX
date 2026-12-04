//! `token.no-raw-value`: static scan of the project styles and modules for raw values (hex
//! colors, font sizes, inline style attributes).
//!
//! With a token registry (`tokens/tokens.json`): one finding per file, group and value that is
//! not in the registry; its key names the value, so a new raw value is a new key and fails the
//! ratchet. With no registry: one finding per file and kind, with a count that must not grow.
//!
//! Limits: the scan is text based. A selector like `#fade` reads as a hex color; values built
//! at run time are not seen; custom property definitions are not counted.

use std::collections::{HashMap, HashSet};

use turboux_core::json::Json;

use crate::engine::{Finding, Rule, RuleCtx};
use crate::error::{LintError, LintResult};
use crate::js;
use crate::project::{list_dir, read_bytes, read_json_lenient, walk_files, MAX_SOURCE_FILE};
use crate::rules::FILE_COUNT;
use crate::tokens::{
    exclude_globs as excludes_of, is_source_file, registry_values, scan_text, scan_values,
    style_attrs, Group, TOKENS_FILE,
};

pub(crate) struct TokenNoRawValue;

fn folders_of(cfg: &Json) -> Vec<String> {
    match js::get(cfg, "folders").and_then(Json::as_array) {
        Some(list) => list.iter().map(js::string_of).collect(),
        None => vec!["styles".to_owned(), "modules".to_owned()],
    }
}

fn check_registry(ctx: &mut RuleCtx<'_, '_>, cfg: &Json, reg: &Json) -> LintResult<Vec<Finding>> {
    let store = &ctx.project.store;
    let folders = folders_of(cfg);
    let exclude = excludes_of(cfg)?;
    let known = registry_values(reg);
    let severity = js::get_text(cfg, "severity").unwrap_or_else(|| "warning".to_owned());
    let mut findings = Vec::new();
    let (mut files, mut uses, mut off, mut style_uses) = (0, 0, 0, 0);
    for rel in walk_files(store, &folders, &is_source_file)? {
        if exclude.iter().any(|re| re.is_match(&rel)) {
            continue;
        }
        files += 1;
        let text = read_bytes(store, &rel, MAX_SOURCE_FILE)?.unwrap_or_default();
        let mut per: Vec<(String, Group, String, usize, usize)> = Vec::new();
        let mut index: HashMap<String, usize> = HashMap::new();
        for v in scan_values(&text) {
            uses += 1;
            let known_value = known
                .get(Group::ALL.iter().position(|g| *g == v.group).unwrap_or(0))
                .is_some_and(|s| s.contains(&v.value));
            if v.def || known_value {
                continue;
            }
            let k = format!("{}|{}", v.group.name(), v.value);
            match index.get(&k) {
                Some(&i) => {
                    if let Some(slot) = per.get_mut(i) {
                        slot.4 += 1;
                    }
                }
                None => {
                    index.insert(k.clone(), per.len());
                    per.push((k, v.group, v.value, v.line, 1));
                }
            }
        }
        for (k, group, value, line, count) in per {
            off += count;
            let mut f = Finding::new(
                &severity,
                format!("{rel}|{k}"),
                format!(
                    "{} value {value} is not in the token registry ({count} use{} in {rel}, first at line {line})",
                    group.name(),
                    if count > 1 { "s" } else { "" }
                ),
                FILE_COUNT,
            );
            f.file = Some(rel.clone());
            f.line = Some(line);
            f.count = Some(count);
            findings.push(f);
        }
        let (styles, first) = style_attrs(&text);
        if styles > 0 {
            style_uses += styles;
            let mut f = Finding::new(
                &severity,
                format!("{rel}|style-attr"),
                format!("{styles} inline style attributes in {rel}"),
                FILE_COUNT,
            );
            f.file = Some(rel.clone());
            f.line = first;
            f.count = Some(styles);
            findings.push(f);
        }
    }
    ctx.stat(
        "registryRevision",
        js::get_some(reg, "revision").cloned().unwrap_or(Json::Null),
    );
    ctx.stat("files", js::count(files));
    ctx.stat("scannedUses", js::count(uses));
    ctx.stat("offRegistryUses", js::count(off));
    ctx.stat("inlineStyleAttrs", js::count(style_uses));
    ctx.note("mode: token registry (tokens/tokens.json)");
    Ok(findings)
}

fn sizes_message(sizes: &[(String, usize)]) -> String {
    let mut keys: Vec<&str> = sizes.iter().map(|(k, _)| k.as_str()).collect();
    keys.sort_by(|a, b| {
        let d = js::parse_float(a) - js::parse_float(b);
        d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
    });
    let shown: Vec<&str> = keys.into_iter().take(12).collect();
    format!(
        "{}{}",
        shown.join(" "),
        if sizes.len() > 12 { " ..." } else { "" }
    )
}

impl Rule for TokenNoRawValue {
    fn id(&self) -> &'static str {
        "token.no-raw-value"
    }

    fn describe(&self) -> &'static str {
        "No raw color, font size or inline style outside a token (count per file must not grow)"
    }

    #[allow(clippy::too_many_lines)] // One pass in the order of the reference.
    fn check(&self, ctx: &mut RuleCtx<'_, '_>) -> LintResult<Vec<Finding>> {
        let Some(cfg) = ctx.rule_data("tokens")? else {
            return Ok(ctx.not_configured("no rules/tokens.json"));
        };
        let reg = read_json_lenient(
            &ctx.project.store,
            TOKENS_FILE,
            turboux_core::validate::MAX_SERVICE_FILE,
        );
        if let Some(reg) = reg.filter(|r| js::get(r, "groups").is_some()) {
            return check_registry(ctx, &cfg, &reg);
        }
        let store = &ctx.project.store;
        let folders = folders_of(&cfg);
        let exclude = excludes_of(&cfg)?;
        let allow = cfg.get("allow").filter(|a| js::truthy(a));
        let ok_colors: HashSet<String> = allow
            .and_then(|a| js::get_arr(a, "colors"))
            .into_iter()
            .flatten()
            .map(|c| js::string_of(c).to_lowercase())
            .collect();
        let ok_sizes: HashSet<String> = allow
            .and_then(|a| js::get_arr(a, "fontSizes"))
            .into_iter()
            .flatten()
            .map(js::string_of)
            .collect();
        let severity = js::get_text(&cfg, "severity").unwrap_or_else(|| "warning".to_owned());
        let (mut all_colors, mut all_sizes, mut in_all, mut sz_all) = (
            HashSet::new(),
            HashSet::new(),
            HashSet::new(),
            HashSet::new(),
        );
        let (mut hex_uses, mut size_uses, mut style_uses, mut excluded) = (0, 0, 0, 0);
        let mut findings = Vec::new();
        for folder in &folders {
            for (name, is_dir) in list_dir(store, folder)? {
                if is_dir {
                    return Err(LintError::data(
                        "EISDIR: illegal operation on a directory, read",
                    ));
                }
                let rel = format!("{folder}/{name}");
                let text = read_bytes(store, &rel, MAX_SOURCE_FILE)?.unwrap_or_default();
                let r = scan_text(&text, &ok_colors, &ok_sizes);
                in_all.extend(r.colors.iter().map(|c| c.0.clone()));
                sz_all.extend(r.sizes.iter().map(|c| c.0.clone()));
                if exclude.iter().any(|re| re.is_match(&rel)) {
                    excluded += 1;
                    continue;
                }
                let n_hex: usize = r.colors.iter().map(|c| c.1).sum();
                let n_size: usize = r.sizes.iter().map(|c| c.1).sum();
                all_colors.extend(r.colors.iter().map(|c| c.0.clone()));
                all_sizes.extend(r.sizes.iter().map(|c| c.0.clone()));
                hex_uses += n_hex;
                size_uses += n_size;
                style_uses += r.styles;
                let mut push = |key: &str, line: Option<usize>, count: usize, message: String| {
                    let mut f =
                        Finding::new(&severity, format!("{rel}|{key}"), message, FILE_COUNT);
                    f.file = Some(rel.clone());
                    f.line = line;
                    f.count = Some(count);
                    findings.push(f);
                };
                if n_hex > 0 {
                    push(
                        "hex",
                        r.first_hex,
                        n_hex,
                        format!(
                            "{n_hex} raw hex colors ({} distinct) in {rel}",
                            r.colors.len()
                        ),
                    );
                }
                if n_size > 0 {
                    push(
                        "font-size",
                        r.first_size,
                        n_size,
                        format!(
                            "{n_size} raw font sizes ({} distinct: {}) in {rel}",
                            r.sizes.len(),
                            sizes_message(&r.sizes)
                        ),
                    );
                }
                if r.styles > 0 {
                    push(
                        "style-attr",
                        r.first_style,
                        r.styles,
                        format!("{} inline style attributes in {rel}", r.styles),
                    );
                }
            }
        }
        ctx.stat("distinctHexColors", js::count(all_colors.len()));
        ctx.stat("distinctFontSizes", js::count(all_sizes.len()));
        ctx.stat("hexUses", js::count(hex_uses));
        ctx.stat("fontSizeUses", js::count(size_uses));
        ctx.stat("inlineStyleAttrs", js::count(style_uses));
        ctx.stat("allFilesDistinctHexColors", js::count(in_all.len()));
        ctx.stat("allFilesDistinctFontSizes", js::count(sz_all.len()));
        if excluded > 0 {
            ctx.note(format!(
                "{excluded} files excluded by rules/tokens.json (mockup tooling, not game UI)"
            ));
        }
        if ok_colors.is_empty() && ok_sizes.is_empty() {
            ctx.note("no allowed token values declared: every raw value counts");
        }
        Ok(findings)
    }
}
