//! MCP tools of the live service: `turboux_live_inspect`, `turboux_live_feedback`,
//! `turboux_live_update`, `turboux_live_job` (`registerTools` of `server/live.js`).
//!
//! The host registers them with `rmcp` in the style of its own tools: it adds
//! [`tool_definitions`] to its tool list and sends a call to [`call_tool`] first; `None` means
//! "not a live tool". The answers are bounded pages: an agent never gets a whole golden set or
//! the full lint list in one answer.

use std::collections::HashSet;
use std::sync::Arc;

use rmcp::model::{CallToolResult, ContentBlock, Tool, ToolAnnotations};
use serde_json::{json, Value};
use turboux_core::json::{Json, ObjectMap};

use crate::error::{ApiError, ApiResult};
use crate::http::blocking;
use crate::identity::{Role, User};
use crate::obj;
use crate::state::LiveState;
use crate::tree::{arr_at, obj_at, page, spread_with, str_at, truthy};
use crate::views::{self, ContractAnswer};
use crate::writes;

/// Longest answer text of a tool.
pub const MAX_RESULT: usize = 200_000;
/// The journal actor of the MCP writes.
pub const MCP_ACTOR: &str = "MCP client";

const KINDS: [&str; 18] = [
    "summary",
    "flow",
    "states",
    "ids",
    "provenance",
    "lint",
    "feedback",
    "tracker",
    "overrides",
    "contract",
    "pack",
    "tokens",
    "components",
    "bindings",
    "decisions",
    "spec",
    "concepts",
    "intake",
];
const TARGETS: [&str; 7] = [
    "tracker",
    "provenance",
    "overrides",
    "bindings",
    "decisions",
    "spec",
    "tokens",
];
const JOB_TYPES: [&str; 16] = [
    "lint",
    "golden",
    "freeze",
    "export",
    "flow",
    "tracker",
    "tokens",
    "components",
    "unreal-index",
    "sync",
    "publish-page",
    "kit",
    "intake-check",
    "concept-diff",
    "overrides-verify",
    "provenance-fill",
];

fn tool(
    name: &'static str,
    description: String,
    properties: &Value,
    required: &[&str],
    read_only: bool,
) -> Tool {
    let schema =
        json!({ "type": "object", "properties": properties.clone(), "required": required });
    let map = match schema {
        Value::Object(m) => m,
        _ => serde_json::Map::new(),
    };
    let mut t = Tool::new(name, description, Arc::new(map));
    t.annotations = Some(ToolAnnotations::from_raw(
        None,
        Some(read_only),
        Some(!read_only),
        Some(read_only),
        Some(false),
    ));
    if let Value::Object(out) =
        json!({ "type": "object", "properties": { "data": {} }, "required": ["data"] })
    {
        t.output_schema = Some(Arc::new(out));
    }
    t
}

/// The four tool definitions (names, descriptions and input schemas of the reference).
pub fn tool_definitions() -> Vec<Tool> {
    let pid = json!({ "type": "string", "maxLength": 80, "description": "Live project ID (turboux_live_inspect kind summary lists them with project \"*\")" });
    vec![
        tool(
            "turboux_live_inspect",
            "Read a live project folder: summary, flow, states, element IDs, provenance, lint findings, feedback comments, tracker status, override records, frozen contracts and packs, tokens, components, game bindings (resolved against the Unreal index), lint decisions, screen spec (screen required), concepts and intake pages. Bounded pages; filter by screen or state. Project \"*\" lists the live projects.".to_owned(),
            &json!({
                "project": { "type": "string", "maxLength": 80 },
                "kind": { "type": "string", "enum": KINDS, "default": "summary" },
                "screen": { "type": "string", "maxLength": 120 },
                "state": { "type": "string", "maxLength": 120 },
                "revision": { "type": "integer", "minimum": 1, "description": "Contract revision (default latest)" },
                "offset": { "type": "integer", "minimum": 0, "default": 0, "description": "Page offset (lines for pack)" },
                "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 25, "description": "Page size (pack: 10 lines per unit)" },
            }),
            &["project"],
            true,
        ),
        tool(
            "turboux_live_feedback",
            "Add, resolve or reopen a comment on an element of a live project. Comments are stored by the server and shared by all users.".to_owned(),
            &json!({
                "project": pid,
                "action": { "type": "string", "enum": ["add", "resolve", "reopen"] },
                "author": { "type": "string", "minLength": 1, "maxLength": 80 },
                "commentId": { "type": "string", "maxLength": 80 },
                "comment": { "type": "object", "properties": {
                    "elementId": { "type": "string", "maxLength": 200 }, "text": { "type": "string", "maxLength": 2000 },
                    "stateKey": { "type": "string", "maxLength": 200 }, "idSource": { "type": "string", "enum": ["map", "auto"] },
                    "screen": { "type": "string", "maxLength": 120 }, "state": { "type": "string", "maxLength": 120 },
                    "selector": { "type": "string", "maxLength": 500 } }, "required": ["elementId", "text"] },
            }),
            &["project", "action", "author"],
            false,
        ),
        tool(
            "turboux_live_update",
            "Revision-checked update of a live project file. tracker: data {screen, patch}; provenance: data {target: {match}|{selector} or targets: [...], provenance, note, reviewer}; overrides: data {upsert?: [record], remove?: [recordId], status?: [{id, status, note?}]}; bindings: data {screens?, elements?, assets?: {key: entry|null}}; decisions: data {set: {findingKey|\"rule|screen\": {decision, owner?, reason?}|null}}; spec: data {screen, spec: {data, intents, focus, dependencies, reviewer}}; tokens: data {from, to} (rename). Agents set provenance \"unknown\" with a note; only the UI owner sets the other values.".to_owned(),
            &json!({
                "project": pid,
                "target": { "type": "string", "enum": TARGETS },
                "expectedRevision": { "type": "integer", "minimum": 0 },
                "data": { "type": "object" },
            }),
            &["project", "target", "expectedRevision", "data"],
            false,
        ),
        tool(
            "turboux_live_job",
            format!("Start a background job of a live project ({}) or read its status and last log lines. args: freeze {{screen, note?}}, export {{lite?}}, golden {{only?}}, intake-check {{name}}, concept-diff {{screen, concept, propose?}}, overrides-verify {{records: [id], close?}}; the others take none. One job per project at a time.", JOB_TYPES.join(", ")),
            &json!({
                "project": pid,
                "action": { "type": "string", "enum": ["start", "status"] },
                "type": { "type": "string", "enum": JOB_TYPES },
                "args": { "type": "object" },
                "jobId": { "type": "string", "maxLength": 40 },
            }),
            &["project", "action"],
            false,
        ),
    ]
}

fn arg_str<'a>(a: &'a Json, k: &str, max: usize, required: bool) -> ApiResult<Option<&'a str>> {
    match a.get(k) {
        None | Some(Json::Null) if !required => Ok(None),
        Some(Json::String(s)) if turboux_core::json::js_len(s) <= max => Ok(Some(s)),
        _ => Err(ApiError::bad(format!(
            "{k}: expected a text of up to {max} characters"
        ))),
    }
}

fn arg_int(a: &Json, k: &str, min: u64, max: u64, default: Option<u64>) -> ApiResult<Option<u64>> {
    match a.get(k) {
        None | Some(Json::Null) => Ok(default),
        Some(v) => match v.as_u64() {
            Some(n) if (min..=max).contains(&n) => Ok(Some(n)),
            _ => Err(ApiError::bad(format!(
                "{k}: expected an integer from {min} to {max}"
            ))),
        },
    }
}

fn enum_arg<'a>(
    a: &'a Json,
    k: &str,
    allowed: &[&str],
    default: Option<&'a str>,
) -> ApiResult<Option<&'a str>> {
    match a.get(k) {
        None | Some(Json::Null) => Ok(default),
        Some(Json::String(s)) if allowed.contains(&s.as_ref()) => Ok(Some(s)),
        _ => Err(ApiError::bad(format!(
            "{k}: expected one of {}",
            allowed.join(", ")
        ))),
    }
}

fn to_usize(n: u64) -> usize {
    usize::try_from(n).unwrap_or(usize::MAX)
}

fn paged(base: Json, items: &[Json], off: usize, lim: usize) -> Json {
    let mut out = base;
    if let Json::Object(p) = page(items, off, lim) {
        for (k, v) in p.into_entries() {
            crate::tree::set(&mut out, &k, v);
        }
    }
    out
}

/// `inspect` of the reference (kinds of `turboux_live_inspect`).
#[allow(clippy::too_many_lines)]
fn inspect(st: &LiveState, a: &Json) -> ApiResult<Json> {
    let id = arg_str(a, "project", 80, true)?.unwrap_or_default();
    if id == "*" {
        return views::projects(st);
    }
    let kind = enum_arg(a, "kind", &KINDS, Some("summary"))?.unwrap_or("summary");
    let screen = arg_str(a, "screen", 120, false)?.filter(|s| !s.is_empty());
    let state = arg_str(a, "state", 120, false)?.filter(|s| !s.is_empty());
    let revision = arg_int(a, "revision", 1, 1_000_000, None)?;
    let off = to_usize(arg_int(a, "offset", 0, u64::MAX, Some(0))?.unwrap_or(0));
    let limit = arg_int(a, "limit", 1, 100, Some(25))?.unwrap_or(25);
    let lim = to_usize(limit.min(100));
    let p = st.project(id)?;
    let flow = p.flow()?;
    let state_ok = |s: Option<&str>| state.is_none_or(|x| s == Some(x));
    let screen_states: Option<HashSet<&str>> =
        screen.map(|s| flow.screen_states(s).iter().map(String::as_str).collect());
    let in_screen_states = |s: Option<&str>| {
        screen_states
            .as_ref()
            .is_some_and(|set| s.is_some_and(|x| set.contains(x)))
    };
    Ok(match kind {
        "summary" => {
            let s = views::summary(st, &p)?;
            let rows: Vec<Json> = arr_at(&s, "screens")
                .iter()
                .filter(|x| screen.is_none_or(|sc| str_at(x, "id") == Some(sc)))
                .cloned()
                .collect();
            let mut rest = s.clone();
            if let Json::Object(m) = &mut rest {
                m.remove("screens");
            }
            spread_with(&rest, "screens", page(&rows, off, lim))
        }
        "flow" => {
            let f = &flow.tree;
            let edges: Vec<Json> = arr_at(f, "edges")
                .iter()
                .filter(|e| {
                    screen
                        .is_none_or(|s| str_at(e, "from") == Some(s) || str_at(e, "to") == Some(s))
                })
                .cloned()
                .collect();
            let screens: Vec<Json> = arr_at(f, "screens")
                .iter()
                .filter(|x| screen.is_none_or(|s| str_at(x, "id") == Some(s)))
                .cloned()
                .collect();
            let mut out = ObjectMap::new();
            for k in ["start", "groups"] {
                if let Some(v) = f.get(k) {
                    out.insert(k.into(), v.clone());
                }
            }
            out.insert("screens".into(), page(&screens, off, lim));
            out.insert(
                "edges".into(),
                if screen.is_some() {
                    Json::Array(edges)
                } else {
                    Json::from(edges.len() as u64)
                },
            );
            Json::Object(out)
        }
        "states" => {
            let rows: Vec<Json> = flow
                .states_tree
                .iter()
                .filter(|s| {
                    (screen_states.is_none() || in_screen_states(str_at(s, "id")))
                        && state_ok(str_at(s, "id"))
                })
                .cloned()
                .collect();
            page(&rows, off, lim)
        }
        "ids" => {
            let maps = p.id_maps()?;
            let chosen: Vec<&Json> = maps
                .iter()
                .map(|m| &m.tree)
                .filter(|m| screen.is_none_or(|s| str_at(m, "screen") == Some(s)))
                .collect();
            if screen.is_some() {
                let list: Vec<Json> = chosen
                    .iter()
                    .map(|m| spread_with(m, "elements", page(arr_at(m, "elements"), off, lim)))
                    .collect();
                obj! { "maps" => list }
            } else {
                let rows: Vec<Json> = chosen
                    .iter()
                    .map(|m| {
                        let mut o = ObjectMap::new();
                        o.insert("file".into(), m.get("file").cloned().unwrap_or(Json::Null));
                        for k in ["screen", "when"] {
                            if let Some(v) = m.get(k) {
                                o.insert(k.into(), v.clone());
                            }
                        }
                        o.insert(
                            "elements".into(),
                            Json::from(arr_at(m, "elements").len() as u64),
                        );
                        Json::Object(o)
                    })
                    .collect();
                page(&rows, off, lim)
            }
        }
        "provenance" => {
            let doc = views::file_view(&p, "provenance")?;
            let mut rows: Vec<Json> = Vec::new();
            for (k, kind) in [("assets", "asset"), ("elements", "element")] {
                for r in arr_at(&doc, k) {
                    let mut o = ObjectMap::new();
                    o.insert("kind".into(), Json::from(kind));
                    if let Json::Object(m) = r {
                        for (a, b) in m.iter() {
                            o.insert(a.clone(), b.clone());
                        }
                    }
                    rows.push(Json::Object(o));
                }
            }
            paged(
                obj! { "revision" => doc.get("revision").cloned(), "values" => doc.get("values").cloned() },
                &rows,
                off,
                lim,
            )
        }
        "lint" => {
            let doc = views::lint(&p)?;
            if doc.is_null() {
                return Ok(
                    obj! { "findings" => Json::Null, "note" => "No lint result yet: start a lint job." },
                );
            }
            let f: Vec<Json> = arr_at(&doc, "findings")
                .iter()
                .filter(|x| {
                    (screen_states.is_none()
                        || str_at(x, "screen") == screen
                        || in_screen_states(str_at(x, "state")))
                        && state_ok(str_at(x, "state"))
                })
                .cloned()
                .collect();
            let summary: Vec<Json> = arr_at(&doc, "summary")
                .iter()
                .map(|s| obj! { "id" => s.get("id").cloned(), "counts" => s.get("counts").cloned(), "configured" => s.get("configured").cloned() })
                .collect();
            paged(
                obj! { "date" => doc.get("date").cloned(), "summary" => summary },
                &f,
                off,
                lim,
            )
        }
        "feedback" => {
            let fb = views::feedback_view(&p)?;
            let list: Vec<Json> = arr_at(&fb, "comments")
                .iter()
                .filter(|c| {
                    (screen.is_none()
                        || str_at(c, "screen") == screen
                        || in_screen_states(str_at(c, "state")))
                        && state_ok(str_at(c, "state"))
                })
                .cloned()
                .collect();
            paged(
                obj! { "revision" => fb.get("revision").cloned() },
                &list,
                off,
                lim,
            )
        }
        "tracker" => {
            let doc = views::file_view(&p, "tracker")?;
            let rows: Vec<Json> = obj_at(&doc, "screens")
                .map(|m| {
                    m.iter()
                        .filter(|(k, _)| screen.is_none_or(|s| k.as_ref() == s))
                        .map(|(k, v)| {
                            let mut o = ObjectMap::new();
                            o.insert("screen".into(), Json::from(k.as_ref()));
                            if let Json::Object(m) = v {
                                for (a, b) in m.iter() {
                                    o.insert(a.clone(), b.clone());
                                }
                            }
                            Json::Object(o)
                        })
                        .collect()
                })
                .unwrap_or_default();
            paged(
                obj! { "revision" => doc.get("revision").cloned() },
                &rows,
                off,
                lim,
            )
        }
        "overrides" => {
            let doc = views::file_view(&p, "overrides")?;
            let rows: Vec<Json> = arr_at(&doc, "records")
                .iter()
                .filter(|o| screen.is_none_or(|s| str_at(o, "screen") == Some(s)))
                .cloned()
                .collect();
            paged(
                obj! { "revision" => doc.get("revision").cloned() },
                &rows,
                off,
                lim,
            )
        }
        "contract" => match screen {
            None => match views::contracts(&p, None, None, false)? {
                ContractAnswer::Json(v) => v,
                ContractAnswer::Text(_) => Json::Null,
            },
            Some(s) => match views::contracts(&p, Some(s), revision, false)? {
                ContractAnswer::Json(c) => {
                    let elements = arr_at(&c, "elements").to_vec();
                    let mut rest = c.clone();
                    if let Json::Object(m) = &mut rest {
                        m.remove("elements");
                    }
                    spread_with(&rest, "elements", page(&elements, off, lim))
                }
                ContractAnswer::Text(_) => Json::Null,
            },
        },
        "pack" => {
            let s = screen.ok_or_else(|| ApiError::bad("screen is required for kind pack"))?;
            let text = match views::contracts(&p, Some(s), revision, true)? {
                ContractAnswer::Text(t) => t,
                ContractAnswer::Json(_) => String::new(),
            };
            let lines: Vec<&str> = text.split('\n').collect();
            let n = to_usize((limit * 10).min(1000));
            let end = off.saturating_add(n);
            obj! {
                "text" => lines.iter().skip(off).take(n).copied().collect::<Vec<_>>().join("\n"),
                "total_lines" => lines.len(),
                "next_offset" => if end < lines.len() { Some(end) } else { None },
            }
        }
        "tokens" => {
            let doc = views::tokens_view(&p)?;
            let mut rows = Vec::new();
            if let Some(groups) = obj_at(&doc, "groups") {
                for (g, items) in groups.iter() {
                    for t in items.as_array().map_or(&[][..], Vec::as_slice) {
                        let mut o = ObjectMap::new();
                        o.insert("group".into(), Json::from(g.as_ref()));
                        if let Json::Object(m) = t {
                            for (a, b) in m.iter() {
                                o.insert(a.clone(), b.clone());
                            }
                        }
                        if let Some(Json::Array(files)) = t.get("files") {
                            o.insert(
                                "files".into(),
                                Json::Array(files.iter().take(5).cloned().collect()),
                            );
                        }
                        rows.push(Json::Object(o));
                    }
                }
            }
            let near = doc.get("near").and_then(Json::as_array).map_or(0, Vec::len);
            paged(
                obj! { "revision" => doc.get("revision").cloned(), "exists" => doc.get("exists").cloned(), "near" => near },
                &rows,
                off,
                lim,
            )
        }
        "components" => {
            let doc = views::components_view(&p)?;
            let rows: Vec<Json> = arr_at(&doc, "components")
                .iter()
                .filter(|c| {
                    screen.is_none_or(|s| truthy(c.get("instances").and_then(|i| i.get(s))))
                })
                .cloned()
                .collect();
            paged(
                obj! { "revision" => doc.get("revision").cloned(), "exists" => doc.get("exists").cloned() },
                &rows,
                off,
                lim,
            )
        }
        "bindings" => {
            let doc = views::bindings_view(st, &p)?;
            let resolved = doc.get("resolved");
            let res_part = |part: &str, k: &str| {
                resolved
                    .and_then(|r| r.get(part))
                    .and_then(|r| r.get(k))
                    .cloned()
            };
            let elements: Vec<Json> = obj_at(&doc, "elements")
                .map(|m| {
                    m.iter()
                        .map(|(k, v)| {
                            let mut o = ObjectMap::new();
                            o.insert("id".into(), Json::from(k.as_ref()));
                            if let Json::Object(e) = v {
                                for (a, b) in e.iter() {
                                    o.insert(a.clone(), b.clone());
                                }
                            }
                            o.insert(
                                "resolved".into(),
                                res_part("elements", k)
                                    .filter(|x| truthy(Some(x)))
                                    .unwrap_or_else(|| obj! {}),
                            );
                            Json::Object(o)
                        })
                        .collect()
                })
                .unwrap_or_default();
            let screen_ids: Option<HashSet<String>> = match screen {
                None => None,
                Some(s) => Some(
                    p.id_maps()?
                        .iter()
                        .filter(|m| str_at(&m.tree, "screen") == Some(s))
                        .flat_map(|m| m.map.elements.iter().map(|e| e.id.as_str().to_owned()))
                        .collect(),
                ),
            };
            let coverage = match screen {
                Some(s) => obj! { s => doc.get("coverage").and_then(|c| c.get(s)).cloned() },
                None => doc.get("coverage").cloned().unwrap_or(Json::Null),
            };
            let mut screens = ObjectMap::new();
            if let Some(m) = obj_at(&doc, "screens") {
                for (k, v) in m.iter() {
                    if screen.is_none_or(|s| k.as_ref() == s) {
                        screens.insert(
                            k.clone(),
                            obj! { "binding" => v.clone(), "resolved" => res_part("screens", k) },
                        );
                    }
                }
            }
            let native = match screen {
                Some(s) => {
                    obj! { s => resolved.and_then(|r| r.get("native")).and_then(|n| n.get(s)).filter(|x| truthy(Some(x))).cloned().unwrap_or(Json::Array(Vec::new())) }
                }
                None => resolved
                    .and_then(|r| r.get("native"))
                    .cloned()
                    .unwrap_or(Json::Null),
            };
            let chosen: Vec<Json> = elements
                .into_iter()
                .filter(|e| {
                    screen_ids
                        .as_ref()
                        .is_none_or(|ids| str_at(e, "id").is_some_and(|i| ids.contains(i)))
                })
                .collect();
            obj! {
                "revision" => doc.get("revision").cloned(),
                "index" => doc.get("index").cloned(),
                "coverage" => coverage,
                "screens" => Json::Object(screens),
                "native" => native,
                "elements" => page(&chosen, off, lim),
            }
        }
        "decisions" => {
            let doc = views::decisions_view(&p)?;
            let rows: Vec<Json> = obj_at(&doc, "decisions")
                .map(|m| {
                    m.iter()
                        .filter(|(k, _)| screen.is_none_or(|s| k.split('|').any(|x| x == s)))
                        .map(|(k, v)| {
                            let mut o = ObjectMap::new();
                            o.insert("key".into(), Json::from(k.as_ref()));
                            if let Json::Object(e) = v {
                                for (a, b) in e.iter() {
                                    o.insert(a.clone(), b.clone());
                                }
                            }
                            Json::Object(o)
                        })
                        .collect()
                })
                .unwrap_or_default();
            paged(
                obj! { "revision" => doc.get("revision").cloned() },
                &rows,
                off,
                lim,
            )
        }
        "spec" => {
            let s = screen.ok_or_else(|| ApiError::bad("screen is required for kind spec"))?;
            views::spec_view(&p, s)?
        }
        "concepts" => {
            let doc = views::concepts_view(&p, screen)?;
            paged(
                obj! { "revision" => doc.get("revision").cloned() },
                arr_at(&doc, "concepts"),
                off,
                lim,
            )
        }
        "intake" => {
            let doc = views::intake_list(&p)?;
            paged(
                obj! { "revision" => doc.get("revision").cloned() },
                arr_at(&doc, "intake"),
                off,
                lim,
            )
        }
        _ => return Err(ApiError::bad("unknown kind")),
    })
}

fn feedback_tool(st: &LiveState, user: &User, a: &Json) -> ApiResult<Json> {
    let id = arg_str(a, "project", 80, true)?.unwrap_or_default();
    let action = enum_arg(a, "action", &["add", "resolve", "reopen"], None)?
        .ok_or_else(|| ApiError::bad("action is required"))?;
    let author = arg_str(a, "author", 80, true)?.unwrap_or_default();
    let p = st.project(id)?;
    let mut body = obj! { "action" => action, "author" => author };
    if let Some(c) = arg_str(a, "commentId", 80, false)? {
        crate::tree::set(&mut body, "commentId", c);
    }
    if let Some(Json::Object(c)) = a.get("comment") {
        // The schema keeps the known keys of a comment only, as the reference schema does.
        let mut keep = ObjectMap::new();
        for k in [
            "elementId",
            "text",
            "stateKey",
            "idSource",
            "screen",
            "state",
            "selector",
        ] {
            if let Some(v) = c.get(k) {
                keep.insert(k.into(), v.clone());
            }
        }
        crate::tree::set(&mut body, "comment", Json::Object(keep));
    }
    writes::feedback(st, &p, user, &body)
}

fn update_tool(st: &LiveState, user: &User, a: &Json) -> ApiResult<Json> {
    let id = arg_str(a, "project", 80, true)?.unwrap_or_default();
    let target = enum_arg(a, "target", &TARGETS, None)?
        .ok_or_else(|| ApiError::bad("target is required"))?;
    let expected = arg_int(a, "expectedRevision", 0, 999_999_999, None)?
        .ok_or_else(|| ApiError::bad("expectedRevision is required"))?;
    let Some(Json::Object(data)) = a.get("data") else {
        return Err(ApiError::bad("data must be an object"));
    };
    let p = st.project(id)?;
    let body = spread_with(&Json::Object(data.clone()), "expectedRevision", expected);
    user.require(Role::Editor)?;
    match target {
        "tracker" => writes::tracker(st, &p, user, &body, MCP_ACTOR),
        "provenance" => writes::provenance(st, &p, user, &body),
        "overrides" => writes::overrides(st, &p, user, &body, MCP_ACTOR),
        "bindings" => writes::bindings(st, &p, user, &body, MCP_ACTOR),
        "decisions" => writes::decisions(st, &p, user, &body, MCP_ACTOR),
        "tokens" => writes::tokens(st, &p, user, &body, MCP_ACTOR),
        "spec" => {
            let screen = str_at(&body, "screen").unwrap_or("").to_owned();
            writes::spec(st, &p, user, &screen, &body, MCP_ACTOR)
        }
        _ => Err(ApiError::bad("unknown target")),
    }
}

fn job_tool(st: &LiveState, user: &User, a: &Json) -> ApiResult<Json> {
    let id = arg_str(a, "project", 80, true)?.unwrap_or_default();
    let action = enum_arg(a, "action", &["start", "status"], None)?
        .ok_or_else(|| ApiError::bad("action is required"))?;
    let p = st.project(id)?;
    if action == "start" {
        let kind = enum_arg(a, "type", &JOB_TYPES, None)?
            .ok_or_else(|| ApiError::bad("type is required to start a job"))?;
        let args = match a.get("args") {
            None | Some(Json::Null) => Json::Object(ObjectMap::new()),
            Some(v @ Json::Object(_)) => v.clone(),
            Some(_) => return Err(ApiError::bad("args must be an object")),
        };
        return writes::start_job(
            st,
            p,
            user,
            &obj! { "type" => kind, "args" => args },
            MCP_ACTOR,
        );
    }
    match arg_str(a, "jobId", 40, false)? {
        None => Ok(views::jobs_overview(st, &p)),
        Some(job) => {
            let j = st
                .jobs()
                .get(id, job)
                .ok_or_else(|| ApiError::status(404, "Unknown job"))?;
            let log: Vec<Json> = arr_at(&j, "log")
                .iter()
                .rev()
                .take(60)
                .rev()
                .cloned()
                .collect();
            Ok(spread_with(&j, "log", log))
        }
    }
}

/// Runs a live tool for a user. Returns `None` when `name` is not a live tool. An error of the
/// tool is an error result (`isError: true`) with the message, as the reference answers.
pub async fn call_tool(
    st: &LiveState,
    user: &User,
    name: &str,
    args: Value,
) -> Option<CallToolResult> {
    if !tool_definitions().iter().any(|t| t.name == name) {
        return None;
    }
    let args: Json = match serde_json::from_value(args) {
        Ok(Json::Null) => Json::Object(ObjectMap::new()),
        Ok(v) => v,
        Err(e) => {
            return Some(CallToolResult::error(vec![ContentBlock::text(format!(
                "arguments: {e}"
            ))]))
        }
    };
    let st2 = st.clone();
    let user = user.clone();
    let name = name.to_owned();
    let result = blocking(move || {
        user.require(Role::Viewer)?;
        match name.as_str() {
            "turboux_live_inspect" => inspect(&st2, &args),
            "turboux_live_feedback" => {
                user.require(Role::Commenter)?;
                feedback_tool(&st2, &user, &args)
            }
            "turboux_live_update" => update_tool(&st2, &user, &args),
            "turboux_live_job" => job_tool(&st2, &user, &args),
            _ => Err(ApiError::NotFound),
        }
    })
    .await;
    Some(match result {
        Ok(value) => {
            let text = crate::tree::text(&value);
            if text.len() > MAX_RESULT {
                CallToolResult::error(vec![ContentBlock::text(
                    "Result too large: use offset and limit, or a screen filter",
                )])
            } else {
                match serde_json::to_value(&value) {
                    Ok(v) => CallToolResult::structured(json!({ "data": v })),
                    Err(e) => CallToolResult::error(vec![ContentBlock::text(e.to_string())]),
                }
            }
        }
        Err(e) => CallToolResult::error(vec![ContentBlock::text(e.client_message())]),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn four_tools_with_object_schemas() {
        let tools = tool_definitions();
        assert_eq!(tools.len(), 4);
        for t in &tools {
            assert_eq!(t.input_schema.get("type"), Some(&json!("object")));
        }
    }
}
