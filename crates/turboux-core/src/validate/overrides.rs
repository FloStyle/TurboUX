//! Override records: the port of `validateRecord`, `validateOverrides`, `applyWrite`,
//! `recordId` and the style text (`selectorFor`, `declarations`, `cssText`) of
//! `tux/lib/overrides.mjs`.
//!
//! Differences from the reference, on purpose:
//! - `screen` and `state` of a record follow the ID rules ([`ScreenId`], [`StateId`]); the
//!   reference accepts any text of 120 and 160 characters.
//! - `date` keeps a client date only in the ISO 8601 forms of [`super::is_iso_date`]; another
//!   form that a browser reads is replaced by the current date, as an invalid date is.
//! - The random part of a new insert ID comes from the caller ([`RecordContext::nonce`]), so a
//!   test is deterministic.

use std::collections::HashSet;

use crate::error::{CoreError, CoreResult};
use crate::ids::{ComponentId, ElementId, RecordId, ScreenId, StateId};
use crate::json::{
    js_len, js_number_text, js_trim, to_string, Json, JsonStyle, ObjectMap, OrderedMap,
};
use crate::model::records::{
    CssProperty, OverrideCss, OverrideRecord, OverrideTarget, OverrideText, OverridesFile,
    RecordOp, RecordStatus,
};
use crate::validate::css::{check_value, forbidden_selector, CssValueError};

/// Bounds of the records (`LIMITS` of the reference).
pub mod limits {
    /// Records of a file.
    pub const RECORDS: usize = 2000;
    /// Element ID.
    pub const ID: usize = 200;
    /// CSS path.
    pub const PATH: usize = 600;
    /// Screen.
    pub const SCREEN: usize = 120;
    /// State.
    pub const STATE: usize = 160;
    /// State key.
    pub const STATE_KEY: usize = 300;
    /// CSS value.
    pub const VALUE: usize = 120;
    /// Text.
    pub const TEXT: usize = 2000;
    /// Note and reason.
    pub const NOTE: usize = 2000;
    /// Author.
    pub const AUTHOR: usize = 80;
    /// Date text.
    pub const DATE: usize = 40;
    /// Component ID.
    pub const COMPONENT: usize = 120;
    /// Text props of an insert.
    pub const PROPS: usize = 20;
    /// Token name.
    pub const TOKEN: usize = 120;
    /// One component template.
    pub const TEMPLATE: usize = 65_536;
    /// All templates of a build.
    pub const TEMPLATES: usize = 1_048_576;
    /// Tokens per group in a build.
    pub const TOKENS: usize = 600;
    /// Keys of `source`.
    pub const SOURCE_KEYS: usize = 8;
    /// Length of a `source` value.
    pub const SOURCE_VALUE: usize = 200;
    /// Largest child index of an insert.
    pub const INSERT_INDEX: u32 = 10_000;
    /// Largest instance index of a target.
    pub const TARGET_INDEX: u32 = 100_000;
}

/// FNV-1a, 32 bit, over the UTF-16 units of the text, as 8 lower case hex digits. The page
/// runtime has the same function: an ID made in the page and one made here are equal.
pub fn fnv(s: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for unit in s.encode_utf16() {
        h ^= u32::from(unit);
        h = h.wrapping_mul(0x0100_0193);
    }
    format!("{h:08x}")
}

/// The ID of a set record: `o-` and the FNV-1a of the target and the state scope.
pub fn record_id(target: &OverrideTarget, state: Option<&str>) -> RecordId {
    let key = match &target.id {
        Some(id) => match target.index {
            Some(i) if i != 0 => format!("id:{id}#{i}"),
            _ => format!("id:{id}"),
        },
        None => format!("path:{}", target.path.as_deref().unwrap_or("")),
    };
    // `o-` and 8 lower case hex digits: the form of the rule by construction.
    RecordId::trusted(&format!(
        "o-{}",
        fnv(&format!("{key}|{}", state.unwrap_or("*")))
    ))
}

/// Facts that the normalization takes from the caller.
#[derive(Clone, Debug)]
pub struct RecordContext<'a> {
    /// The current date (ISO 8601), used when the record has no valid date.
    pub now: &'a str,
    /// Random text for a new insert ID (the reference uses `Math.random()`).
    pub nonce: &'a str,
    /// The component registry: an insert must name one of these. `None`: only the form of the
    /// component ID is checked.
    pub components: Option<&'a HashSet<String>>,
}

fn is_prop_name(s: &str) -> bool {
    (1..=40).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
}

fn str_max(v: &Json, max: usize) -> Option<&str> {
    v.as_str().filter(|s| js_len(s) <= max)
}

fn js_integer(v: &Json) -> Option<f64> {
    v.as_f64().filter(|f| f.is_finite() && f.fract() == 0.0)
}

fn absent(v: Option<&Json>) -> bool {
    v.is_none_or(Json::is_null)
}

fn css_text_of(v: &Json) -> Option<String> {
    match v {
        Json::String(s) => Some(s.to_string()),
        Json::Number(n) => Some(n.as_f64().map_or_else(|| n.to_string(), js_number_text)),
        _ => None,
    }
}

fn short(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// Validates and normalizes one record from client input (`validateRecord`).
///
/// Returns the record with kebab-case CSS names, no unknown field, a date and an ID; or the
/// list of every error found (the messages of the reference). A record with an error is never
/// written.
// One function, in the order of `validateRecord`, so a review can compare it line by line.
#[allow(clippy::too_many_lines, clippy::single_match_else)]
pub fn normalize_record(
    input: &Json,
    ctx: &RecordContext<'_>,
) -> Result<OverrideRecord, Vec<String>> {
    let Some(obj) = input.as_object() else {
        return Err(vec!["record is not an object".to_owned()]);
    };
    let mut errors: Vec<String> = Vec::new();
    let op = match obj.get("op") {
        None => RecordOp::Set,
        Some(v) => match v.as_str().and_then(RecordOp::from_text) {
            Some(op) => op,
            None => {
                errors.push(format!("op must be one of {}", RecordOp::allowed()));
                RecordOp::Set
            }
        },
    };
    let insert = op == RecordOp::Insert;
    let mut component: Option<ComponentId> = None;
    let mut index: Option<u32> = None;
    if insert {
        match obj
            .get("component")
            .and_then(|v| str_max(v, limits::COMPONENT))
            .and_then(|s| ComponentId::new(s).ok())
        {
            None => errors.push("component must be a component ID".to_owned()),
            Some(c) => {
                if let Some(known) = ctx.components {
                    if !known.contains(c.as_str()) {
                        errors.push(format!("component {c} is not in the component registry"));
                    }
                }
                component = Some(c);
            }
        }
        if let Some(v) = obj.get("index").filter(|v| !v.is_null()) {
            match js_integer(v) {
                Some(i) if (0.0..=f64::from(limits::INSERT_INDEX)).contains(&i) => {
                    // The guard keeps the value in the u32 range.
                    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                    let n = i as u32;
                    index = Some(n);
                }
                _ => errors.push("index must be an integer from 0 to 10000".to_owned()),
            }
        }
        if obj.contains_key("html") || obj.contains_key("template") {
            errors.push("an insert record cannot carry HTML".to_owned());
        }
    }
    let mut target: Option<OverrideTarget> = None;
    match obj.get("target").and_then(Json::as_object) {
        None => errors.push("target must be { id } or { path }".to_owned()),
        Some(t) => {
            let mut out = OverrideTarget {
                id: None,
                index: None,
                path: None,
            };
            if let Some(v) = t.get("id") {
                match v.as_str().and_then(|s| ElementId::new(s).ok()) {
                    Some(id) => out.id = Some(id),
                    None => errors.push("target.id is not a valid element ID".to_owned()),
                }
            }
            if let Some(v) = t.get("index") {
                match js_integer(v) {
                    Some(i) if (1.0..=f64::from(limits::TARGET_INDEX)).contains(&i) => {
                        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                        let n = i as u32;
                        out.index = Some(n);
                    }
                    _ => errors.push("target.index must be an integer >= 1".to_owned()),
                }
            }
            if let Some(v) = t.get("path") {
                match str_max(v, limits::PATH) {
                    Some(p) if !js_trim(p).is_empty() && !forbidden_selector(p) => {
                        out.path = Some(p.to_owned());
                    }
                    _ => errors.push("target.path is not a safe CSS path".to_owned()),
                }
            }
            if out.id.is_none() && out.path.is_none() {
                errors.push("target needs an id or a path".to_owned());
            }
            if out
                .id
                .as_ref()
                .is_some_and(|id| id.as_str().contains("[*]"))
                && out.path.is_none()
            {
                errors.push("a repeated element ID ([*]) needs target.path".to_owned());
            }
            target = Some(out);
        }
    }
    let mut screen: Option<ScreenId> = None;
    let mut state: Option<StateId> = None;
    let mut state_key: Option<String> = None;
    for (k, max) in [
        ("screen", limits::SCREEN),
        ("state", limits::STATE),
        ("stateKey", limits::STATE_KEY),
    ] {
        let v = obj.get(k);
        if absent(v) {
            continue;
        }
        let Some(s) = v.and_then(|v| str_max(v, max)) else {
            errors.push(format!("{k} must be a string of {max} characters or less"));
            continue;
        };
        match k {
            "screen" => match ScreenId::new(s) {
                Ok(id) => screen = Some(id),
                Err(_) => errors.push("screen must be a screen ID".to_owned()),
            },
            "state" => match StateId::new(s) {
                Ok(id) => state = Some(id),
                Err(_) => errors.push("state must be a state ID".to_owned()),
            },
            _ => state_key = Some(s.to_owned()),
        }
    }
    let state_given = state.is_some()
        || obj
            .get("state")
            .is_some_and(|v| v.as_str().is_some_and(|s| !s.is_empty()));
    if state_given && state_key.as_deref().is_none_or(str::is_empty) {
        errors.push("a record scoped to a state needs stateKey".to_owned());
    }
    if state_key.as_deref().is_some_and(forbidden_selector) {
        errors.push("stateKey has a forbidden character".to_owned());
    }
    let mut css: OverrideCss = OrderedMap::new();
    match obj.get("css") {
        None => {}
        Some(Json::Object(map)) => {
            for (k0, v) in map.iter() {
                let Some(prop) = CssProperty::from_name(k0) else {
                    errors.push(format!("css.{k0} is not an allowed property"));
                    continue;
                };
                let Some(text) = css_text_of(v) else {
                    errors.push(format!("css.{k0} must be a string"));
                    continue;
                };
                let s = js_trim(&text);
                match check_value(prop, s) {
                    Ok(()) => {
                        css.insert(prop, s.to_owned());
                    }
                    Err(CssValueError::EmptyOrTooLong) => {
                        errors.push(format!("css.{k0} is empty or too long"));
                    }
                    Err(CssValueError::Forbidden) => {
                        errors.push(format!("css.{k0} has a forbidden text"));
                    }
                    Err(CssValueError::WrongForm) => {
                        errors.push(format!("css.{k0} value \"{s}\" has a wrong form"));
                    }
                }
            }
        }
        Some(_) => errors.push("css must be an object".to_owned()),
    }
    let mut text: Option<OverrideText> = None;
    if let Some(v) = obj.get("text").filter(|v| !v.is_null()) {
        if insert {
            match v.as_object() {
                None => errors.push("text of an insert must be { <prop>: text }".to_owned()),
                Some(t) => {
                    if t.len() > limits::PROPS {
                        errors.push(format!("text has more than {} props", limits::PROPS));
                    }
                    let mut props: OrderedMap<String, String> = OrderedMap::new();
                    for (k, pv) in t.iter().take(limits::PROPS) {
                        if !is_prop_name(k) {
                            errors.push(format!("text.{} is not a prop name", short(k, 40)));
                        } else if let Some(s) = str_max(pv, limits::TEXT) {
                            props.insert(k.to_string(), s.to_owned());
                        } else {
                            errors.push(format!(
                                "text.{k} must be a string of {} characters or less",
                                limits::TEXT
                            ));
                        }
                    }
                    text = Some(OverrideText::Props(props));
                }
            }
        } else if let Some(s) = str_max(v, limits::TEXT) {
            text = Some(OverrideText::Plain(s.to_owned()));
        } else {
            errors.push(format!(
                "text must be a string of {} characters or less",
                limits::TEXT
            ));
        }
    }
    if !insert && css.is_empty() && text.is_none() {
        errors.push("a record needs css or text".to_owned());
    }
    let mut tokens: Option<OrderedMap<CssProperty, String>> = None;
    if let Some(v) = obj.get("tokens").filter(|v| !v.is_null()) {
        match v.as_object() {
            None => errors.push("tokens must be { <property>: <token name> }".to_owned()),
            Some(t) => {
                let mut out: OrderedMap<CssProperty, String> = OrderedMap::new();
                for (k0, tv) in t.iter() {
                    let prop = CssProperty::from_name(k0).filter(|p| p.token_group().is_some());
                    match prop {
                        None => {
                            errors
                                .push(format!("tokens.{} is not a token property", short(k0, 40)));
                        }
                        Some(p) => match str_max(tv, limits::TOKEN) {
                            Some(name)
                                if !name.is_empty()
                                    && !name.chars().any(|c| {
                                        (c as u32) < 0x20
                                            || matches!(c, '\u{7f}' | '<' | '>' | '{' | '}')
                                    }) =>
                            {
                                out.insert(p, name.to_owned());
                            }
                            _ => errors.push(format!("tokens.{k0} is not a token name")),
                        },
                    }
                }
                if !out.is_empty() {
                    tokens = Some(out);
                }
            }
        }
    }
    let mut off_token: Option<bool> = None;
    if let Some(v) = obj.get("offToken").filter(|v| !v.is_null()) {
        match v {
            Json::Bool(true) => off_token = Some(true),
            Json::Bool(false) => {}
            _ => errors.push("offToken must be true or false".to_owned()),
        }
    }
    let mut note = String::new();
    if let Some(v) = obj.get("note").filter(|v| !v.is_null()) {
        match str_max(v, limits::NOTE) {
            Some(s) => s.clone_into(&mut note),
            None => errors.push("note is too long".to_owned()),
        }
    }
    let mut author = String::new();
    if let Some(v) = obj.get("author").filter(|v| !v.is_null()) {
        match str_max(v, limits::AUTHOR) {
            Some(s) => s.clone_into(&mut author),
            None => errors.push("author is too long".to_owned()),
        }
    }
    let date = obj
        .get("date")
        .and_then(|v| str_max(v, limits::DATE))
        .filter(|s| super::is_iso_date(s))
        .map_or_else(|| ctx.now.to_owned(), str::to_owned);
    let status = match obj.get("status") {
        None => RecordStatus::Pending,
        Some(v) => match v.as_str().and_then(RecordStatus::from_text) {
            Some(s) => s,
            None => {
                errors.push(format!("status must be one of {}", RecordStatus::allowed()));
                RecordStatus::Pending
            }
        },
    };
    let mut reason: Option<String> = None;
    if let Some(v) = obj.get("reason").filter(|v| !v.is_null()) {
        match str_max(v, limits::NOTE) {
            Some(s) if !s.is_empty() => reason = Some(s.to_owned()),
            Some(_) => {}
            None => errors.push("reason is too long".to_owned()),
        }
    }
    let mut source: Option<OrderedMap<String, Json>> = None;
    if let Some(v) = obj.get("source").filter(|v| !v.is_null()) {
        match v.as_object() {
            Some(s) if s.len() <= limits::SOURCE_KEYS => {
                let mut out: OrderedMap<String, Json> = OrderedMap::new();
                for (k, sv) in s.iter() {
                    let text = match sv {
                        Json::String(t) => Some(t.to_string()),
                        Json::Number(n) => {
                            Some(n.as_f64().map_or_else(|| n.to_string(), js_number_text))
                        }
                        Json::Bool(b) => Some(b.to_string()),
                        _ => None,
                    };
                    if !is_prop_name(k) || text.is_none_or(|t| js_len(&t) > limits::SOURCE_VALUE) {
                        errors.push(format!("source.{} must be a short text", short(k, 40)));
                    } else {
                        out.insert(k.to_string(), sv.clone());
                    }
                }
                source = Some(out);
            }
            _ => errors.push("source must be an object of up to 8 text fields".to_owned()),
        }
    }
    let Some(target) = target else {
        return Err(errors);
    };
    if !errors.is_empty() {
        return Err(errors);
    }
    let id = if insert {
        match obj.get("id") {
            Some(v) => {
                match v
                    .as_str()
                    .and_then(|s| s.starts_with("i-").then(|| RecordId::new(s).ok()).flatten())
                {
                    Some(id) => id,
                    None => {
                        return Err(vec!["id of an insert must be \"i-\" and 6 to 40 lowercase letters or digits".to_owned()]);
                    }
                }
            }
            None => {
                let seed = Json::Array(vec![
                    component
                        .as_ref()
                        .map_or(Json::Null, |c| Json::from(c.as_str())),
                    target_tree(&target),
                    state
                        .as_ref()
                        .map_or(Json::Null, |s| Json::from(s.as_str())),
                    index.map_or(Json::Null, |i| Json::from(u64::from(i))),
                    Json::from(date.as_str()),
                    Json::from(author.as_str()),
                ]);
                let text = format!(
                    "i-{}{}",
                    fnv(&to_string(&seed, JsonStyle::COMPACT)),
                    fnv(ctx.nonce)
                );
                RecordId::new(&text).map_err(|e| vec![e.to_string()])?
            }
        }
    } else {
        let want = record_id(&target, state.as_ref().map(StateId::as_str));
        if let Some(v) = obj.get("id") {
            if v.as_str() != Some(want.as_str()) {
                return Err(vec![format!("id must be {want} (target and state scope)")]);
            }
        }
        want
    };
    Ok(OverrideRecord {
        op: insert.then_some(RecordOp::Insert),
        component,
        index,
        target,
        screen,
        state,
        state_key,
        css,
        text,
        tokens,
        off_token,
        note,
        author,
        date,
        status,
        reason,
        source,
        id,
    })
}

fn target_tree(t: &OverrideTarget) -> Json {
    let mut m = ObjectMap::new();
    if let Some(id) = &t.id {
        m.insert("id".into(), Json::from(id.as_str()));
    }
    if let Some(i) = t.index {
        m.insert("index".into(), Json::from(u64::from(i)));
    }
    if let Some(p) = &t.path {
        m.insert("path".into(), Json::from(p.as_str()));
    }
    Json::Object(m)
}

/// Checks a record of a loaded file: it must be exactly what [`normalize_record`] makes of it.
/// Returns the errors; an empty list means the record is valid.
pub fn check_record(record: &OverrideRecord) -> Vec<String> {
    let tree = match crate::json::to_tree(record) {
        Ok(t) => t,
        Err(e) => return vec![e.to_string()],
    };
    let ctx = RecordContext {
        now: &record.date,
        nonce: "",
        components: None,
    };
    match normalize_record(&tree, &ctx) {
        Err(errors) => errors,
        Ok(normal) if normal != *record => vec!["record is not in its normal form".to_owned()],
        Ok(_) => Vec::new(),
    }
}

/// Checks a loaded `overrides.json` (`validateOverrides`): record count, each record, unique
/// IDs. Returns one message per problem (`records[i]: ...`).
pub fn check_file(doc: &OverridesFile) -> Vec<String> {
    let mut errors = Vec::new();
    if doc.records.len() > limits::RECORDS {
        errors.push(format!("overrides: more than {} records", limits::RECORDS));
    }
    let mut seen: HashSet<&str> = HashSet::new();
    for (i, rec) in doc.records.iter().take(limits::RECORDS).enumerate() {
        let problems = check_record(rec);
        if !problems.is_empty() {
            errors.push(format!("records[{i}]: {}", problems.join("; ")));
        } else if !seen.insert(rec.id.as_str()) {
            errors.push(format!("records[{i}]: duplicate id {}", rec.id));
        }
    }
    errors
}

/// Applies one write (`applyWrite`): remove by ID, then upsert (replace by ID in place, else
/// append). The records must be normalized already. Returns the count of changes, or
/// [`CoreError::LimitReached`] above [`limits::RECORDS`] records (nothing changed then).
pub fn apply_write(
    records: &mut Vec<OverrideRecord>,
    upsert: Vec<OverrideRecord>,
    remove: &[String],
) -> CoreResult<usize> {
    let mut list: Vec<OverrideRecord> = records.clone();
    let before = list.len();
    list.retain(|r| !remove.iter().any(|x| x == r.id.as_str()));
    let mut changed = before - list.len();
    for rec in upsert {
        match list.iter_mut().find(|x| x.id == rec.id) {
            Some(slot) => *slot = rec,
            None => list.push(rec),
        }
        changed += 1;
    }
    if list.len() > limits::RECORDS {
        return Err(CoreError::LimitReached(format!(
            "more than {} records",
            limits::RECORDS
        )));
    }
    *records = list;
    Ok(changed)
}

// ---------------------------------------------------------------------------------------------
// Style text

/// Suffix of a set rule when the page has inserted nodes: a clone of a template has the classes
/// of the page elements, so the rule skips the inserted nodes.
pub const NOT_INSERTED: &str = ":not([data-tux-inserted]):not([data-tux-inserted] *)";

/// Splits a selector list on the top-level commas (not inside `()`, `[]` or quotes).
pub fn split_selector_list(sel: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth: i32 = 0;
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    for c in sel.chars() {
        if let Some(q) = quote {
            cur.push(c);
            if c == q {
                quote = None;
            }
            continue;
        }
        match c {
            '"' | '\'' => {
                quote = Some(c);
                cur.push(c);
                continue;
            }
            '(' | '[' => depth += 1,
            ')' | ']' => depth -= 1,
            ',' if depth == 0 => {
                out.push(js_trim(&cur).to_owned());
                cur.clear();
                continue;
            }
            _ => {}
        }
        cur.push(c);
    }
    if !js_trim(&cur).is_empty() {
        out.push(js_trim(&cur).to_owned());
    }
    out
}

/// The CSS selector of a record (`selectorFor`), or `None` when the target cannot be named.
///
/// `selector_of(id)` gives the selector of an element ID from the ID maps (first map in map
/// order). `stage` is the stage selector. `inserts`: the list has an active insert record.
pub fn selector_for(
    rec: &OverrideRecord,
    selector_of: &dyn Fn(&str) -> Option<String>,
    stage: &str,
    inserts: bool,
) -> Option<String> {
    let t = &rec.target;
    let mut parts: Vec<String> = if rec.is_insert() {
        if !rec.id.as_str().starts_with("i-") {
            return None;
        }
        vec![format!("{stage} [data-tux-inserted=\"{}\"]", rec.id)]
    } else {
        let repeated = t.index.is_some_and(|i| i != 0)
            || t.id.as_ref().is_some_and(|id| id.as_str().contains("[*]"));
        let mut parts: Option<Vec<String>> = None;
        if let (Some(id), false) = (&t.id, repeated) {
            if let Some(sel) =
                selector_of(id.as_str()).filter(|s| !s.is_empty() && !forbidden_selector(s))
            {
                parts = Some(
                    split_selector_list(&sel)
                        .into_iter()
                        .map(|p| {
                            if p.starts_with(stage) {
                                p
                            } else {
                                format!("{stage} {p}")
                            }
                        })
                        .collect(),
                );
            }
        }
        if parts.is_none() {
            if let Some(p) = t.path.as_ref().filter(|p| !forbidden_selector(p)) {
                parts = Some(vec![p.clone()]);
            }
        }
        let parts = parts.filter(|p| !p.is_empty())?;
        if inserts {
            parts
                .into_iter()
                .map(|p| {
                    if p.contains("::") {
                        p
                    } else {
                        format!("{p}{NOT_INSERTED}")
                    }
                })
                .collect()
        } else {
            parts
        }
    };
    if let (Some(_), Some(key)) = (&rec.state, &rec.state_key) {
        let escaped: String = key
            .chars()
            .flat_map(|c| {
                if c == '"' || c == '\\' {
                    vec!['\\', c]
                } else {
                    vec![c]
                }
            })
            .collect();
        parts = parts
            .into_iter()
            .map(|p| format!("html[data-tux-key=\"{escaped}\"] {p}"))
            .collect();
    }
    Some(parts.join(", "))
}

/// The declarations of a record, each with `!important`, in the order of [`CssProperty::ALL`].
pub fn declarations(css: &OverrideCss) -> String {
    CssProperty::ALL
        .iter()
        .filter_map(|p| {
            css.get(p.as_str())
                .map(|v| format!("{}:{v} !important", p.as_str()))
        })
        .collect::<Vec<_>>()
        .join(";")
}

/// The text of `<style id="tux-overrides">` (`cssText`): one rule per valid active record with
/// CSS. Records that fail [`check_record`] are left out.
pub fn css_text(
    records: &[OverrideRecord],
    selector_of: &dyn Fn(&str) -> Option<String>,
    stage: &str,
) -> String {
    let list: Vec<&OverrideRecord> = records
        .iter()
        .filter(|r| r.is_active() && check_record(r).is_empty())
        .collect();
    let inserts = list.iter().any(|r| r.is_insert());
    let mut lines = Vec::new();
    for r in list {
        let d = declarations(&r.css);
        if d.is_empty() {
            continue;
        }
        if let Some(sel) = selector_for(r, selector_of, stage, inserts) {
            lines.push(format!("{sel}{{{d}}}"));
        }
    }
    lines.join("\n")
}

/// Name of the cascade layer of the override style (`OVERRIDE_LAYER` of the reference).
pub const OVERRIDE_LAYER: &str = "turboux-override";

/// The text of `<style id="tux-overrides">` (`styleText`): the rules of [`css_text`] in ONE
/// cascade layer. Every declaration is important, and an important declaration in a layer wins
/// over an important declaration of the page outside any layer, so an override wins over any
/// page rule whatever its specificity or order (inline important styles excepted). Empty when
/// there is no rule.
pub fn style_text(
    records: &[OverrideRecord],
    selector_of: &dyn Fn(&str) -> Option<String>,
    stage: &str,
) -> String {
    let rules = css_text(records, selector_of, stage);
    if rules.is_empty() {
        rules
    } else {
        format!("@layer {OVERRIDE_LAYER}{{\n{rules}\n}}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    fn ctx() -> RecordContext<'static> {
        RecordContext {
            now: "2026-12-04T00:00:00.000Z",
            nonce: "0.5",
            components: None,
        }
    }

    fn norm(text: &str) -> Result<OverrideRecord, Vec<String>> {
        normalize_record(&parse(text.as_bytes(), 1 << 20, "test").unwrap(), &ctx())
    }

    #[test]
    fn fnv_matches_the_reference() {
        // Values of the JavaScript function for the same input.
        assert_eq!(fnv(""), "811c9dc5");
        assert_eq!(fnv("a"), "e40c292c");
        assert_eq!(fnv("foobar"), "bf9cf968");
    }

    #[test]
    fn set_record_is_normalized() {
        let r = norm(r#"{"target":{"id":"shop.buy"},"css":{"backgroundColor":" #fff ","opacity":0.5},"screen":"shop","author":"Ana","extra":1}"#).unwrap();
        assert_eq!(
            r.css.get("background-color").map(String::as_str),
            Some("#fff")
        );
        assert_eq!(r.css.get("opacity").map(String::as_str), Some("0.5"));
        let e = norm(r#"{"target":{"id":"a"},"css":{"fontSize":24}}"#).unwrap_err();
        assert_eq!(
            e,
            vec![
                "css.fontSize value \"24\" has a wrong form".to_owned(),
                "a record needs css or text".to_owned()
            ]
        );
        assert_eq!(r.id, record_id(&r.target, None));
        assert_eq!(r.status, RecordStatus::Pending);
        assert_eq!(r.date, "2026-12-04T00:00:00.000Z");
        assert!(check_record(&r).is_empty());
    }

    #[test]
    fn errors_are_collected() {
        let e = norm(
            r#"{"target":{},"css":{"color":"url(x)","margin":"1px"},"status":"done","state":"s1"}"#,
        )
        .unwrap_err();
        let text = e.join("|");
        assert!(text.contains("target needs an id or a path"));
        assert!(text.contains("css.color has a forbidden text"));
        assert!(text.contains("css.margin is not an allowed property"));
        assert!(text.contains("status must be one of"));
        assert!(text.contains("a record scoped to a state needs stateKey"));
    }

    #[test]
    fn insert_record() {
        let set: HashSet<String> = ["button".to_owned()].into_iter().collect();
        let c = RecordContext {
            components: Some(&set),
            ..ctx()
        };
        let tree = parse(br#"{"op":"insert","component":"button","target":{"id":"shop.tabs"},"index":2,"text":{"label":"Buy"}}"#, 1 << 20, "t").unwrap();
        let r = normalize_record(&tree, &c).unwrap();
        assert!(r.id.as_str().starts_with("i-") && r.id.as_str().len() == 18);
        let bad = parse(
            br#"{"op":"insert","component":"nope","target":{"id":"a"},"html":"<b>"}"#,
            1 << 20,
            "t",
        )
        .unwrap();
        let e = normalize_record(&bad, &c).unwrap_err().join("|");
        assert!(e.contains("not in the component registry") && e.contains("cannot carry HTML"));
    }

    #[test]
    fn style_text_is_one_layer() {
        let r = norm(r##"{"target":{"path":"#a"},"css":{"color":"red"}}"##).unwrap();
        let none = |_: &str| None;
        assert_eq!(
            super::style_text(&[r], &none, "#S"),
            "@layer turboux-override{\n#a{color:red !important}\n}"
        );
        assert_eq!(super::style_text(&[], &none, "#S"), "");
    }

    #[test]
    fn style_text() {
        let r = norm(r#"{"target":{"id":"shop.buy"},"css":{"color":"red","translate":"1px 2px"},"state":"shop.main","stateKey":"sh\"op"}"#).unwrap();
        let sel = |id: &str| (id == "shop.buy").then(|| ".buy, #S .x".to_owned());
        let text = css_text(&[r], &sel, "#S");
        assert_eq!(
            text,
            "html[data-tux-key=\"sh\\\"op\"] #S .buy, html[data-tux-key=\"sh\\\"op\"] #S .x{translate:1px 2px !important;color:red !important}"
        );
    }
}
