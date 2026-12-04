//! Read views of the live API (`server/live.js` and `server/live-design.js`, read part).
//!
//! Every function here is synchronous and does file work: the router runs it on a blocking
//! thread. A view spreads the fields of its file and adds its own, as the reference does, so
//! the key order of an answer follows the file.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use turboux_core::json::{self, Json, ObjectMap};
use turboux_core::storage::EntryKind;
use turboux_core::validate::{
    is_safe_name, text_field, MAX_AUTHORED_FILE, MAX_INTAKE_REPORT, MAX_TOOL_FILE,
};

use crate::derive::canvas::{self, CanvasInput, SummaryScreen};
use crate::derive::feedback::{self, FeedbackFile};
use crate::derive::tracker::{self, ContractRef, TrackerInput};
use crate::derive::{scene, unreal};
use crate::error::{ApiError, ApiResult};
use crate::jobs::Jobs;
use crate::obj;
use crate::project::{FlowData, Project};
use crate::state::LiveState;
use crate::tree::{arr_at, num, obj_at, set, spread_with, str_at, truthy};

/// Optional routes of this server. A client reads the list instead of guessing from a 404.
/// `events` and `exports` are new in the Rust service.
pub const CAPABILITIES: [&str; 15] = [
    "pulse",
    "presence",
    "spec",
    "components",
    "concepts",
    "scene",
    "bindings",
    "tokens",
    "decisions",
    "intake",
    "unreal-index",
    "sync-conflicts",
    "source",
    "events",
    "exports",
];

/// Kinds of `GET /api/live/<id>/<kind>` that give a project file.
pub const FILE_KINDS: [&str; 8] = [
    "flow",
    "states",
    "ids",
    "provenance",
    "rules",
    "tracker",
    "feedback",
    "overrides",
];

fn capabilities() -> Json {
    Json::Array(CAPABILITIES.iter().map(|c| Json::from(*c)).collect())
}

/// `{ version: 1, revision: 0, records: [] }`.
pub fn empty_overrides() -> Json {
    obj! { "version" => 1u64, "revision" => 0u64, "records" => Vec::<Json>::new() }
}

/// The records of an overrides file (`records`, else the older `overrides`).
pub fn override_list(doc: &Json) -> Vec<Json> {
    match (doc.get("records"), doc.get("overrides")) {
        (Some(Json::Array(r)), _) | (_, Some(Json::Array(r))) => r.clone(),
        _ => Vec::new(),
    }
}

/// The service files of the summary revision, project-relative.
pub fn service_files(p: &Project) -> ApiResult<[(&'static str, String); 4]> {
    let m = p.manifest()?;
    Ok([
        ("feedback", "feedback/comments.json".to_owned()),
        ("provenance", m.provenance_file().to_owned()),
        ("tracker", "tracker/status.json".to_owned()),
        ("overrides", "overrides.json".to_owned()),
    ])
}

fn rev(p: &Project, rel: &str) -> ApiResult<u64> {
    Ok(p.read_service(rel)?.map_or(0, |d| json::revision_of(&d)))
}

/// Sum of the revisions of the four service files.
pub fn revision_sum(p: &Project) -> ApiResult<u64> {
    let mut sum = 0;
    for (_, rel) in service_files(p)? {
        sum += rev(p, &rel)?;
    }
    Ok(sum)
}

// ---------------------------------------------------------------------------------------------
// feedback

/// The feedback view (`feedbackView`): every file merged, with the comment ID and whether the
/// service file holds the comment.
pub fn feedback_view(p: &Project) -> ApiResult<Json> {
    let own = p.read_service("feedback/comments.json")?;
    let mut files = Vec::new();
    for e in p.list("feedback")? {
        if e.kind != EntryKind::File || !crate::tree::ends_with_exact(&e.name, ".json") {
            continue;
        }
        let rel = format!("feedback/{}", e.name);
        let doc = match p.read_bytes(&rel, MAX_AUTHORED_FILE) {
            Ok(Some(b)) => json::parse(&b, MAX_AUTHORED_FILE, &rel).ok(),
            _ => None,
        };
        files.push(FeedbackFile { file: e.name, doc });
    }
    let bad: Vec<String> = files
        .iter()
        .filter(|f| {
            f.doc
                .as_ref()
                .is_none_or(|d| !feedback::validate(d).is_empty())
        })
        .map(|f| f.file.clone())
        .collect();
    let own_keys: HashSet<String> = own
        .as_ref()
        .map(|o| arr_at(o, "comments"))
        .unwrap_or_default()
        .iter()
        .map(feedback::comment_key)
        .collect();
    let comments: Vec<Json> = feedback::merge(&files)
        .into_iter()
        .map(|c| {
            let key = feedback::comment_key(&c);
            let mut rest = c;
            if let Json::Object(m) = &mut rest {
                m.remove("when");
            }
            let editable = own_keys.contains(&key);
            let out = spread_with(&rest, "id", key);
            spread_with(&out, "editable", editable)
        })
        .collect();
    Ok(obj! {
        "format" => "turboux-feedback",
        "version" => 1u64,
        "project" => p.id.as_str(),
        "revision" => own.as_ref().map_or(0, json::revision_of),
        "comments" => comments,
        "skippedFiles" => bad,
    })
}

fn open_count(comments: &[Json]) -> usize {
    comments
        .iter()
        .filter(|c| str_at(c, "status") == Some("open"))
        .count()
}

// ---------------------------------------------------------------------------------------------
// projects, summary

/// One entry of `GET /api/live/projects`.
pub fn project_entry(p: &Project) -> ApiResult<Json> {
    let flow = p.flow()?;
    let fb = feedback_view(p)?;
    let ids: usize = p.id_maps()?.iter().map(|m| m.map.elements.len()).sum();
    Ok(obj! {
        "id" => p.id.as_str(),
        "title" => p.manifest()?.value.title.as_str(),
        "screens" => flow.flow.screens.len(),
        "states" => flow.states_tree.len(),
        "ids" => ids,
        "comments" => open_count(arr_at(&fb, "comments")),
        "revision" => revision_sum(p)?,
        "capabilities" => capabilities(),
    })
}

/// `GET /api/live/projects`.
pub fn projects(st: &LiveState) -> ApiResult<Json> {
    let mut out = Vec::new();
    for id in st.project_ids() {
        out.push(project_entry(&*st.project(&id)?)?);
    }
    Ok(Json::Array(out))
}

/// The last contracts (`loadContracts`), in folder order.
pub fn load_contracts(st: &LiveState, p: &Project) -> ApiResult<Vec<ContractRef>> {
    let mut out = Vec::new();
    for e in p.list("screens")? {
        let sc = e.name;
        let Some(latest) = p
            .read_service(&format!("screens/{sc}/latest.json"))
            .unwrap_or(None)
        else {
            continue;
        };
        let Some(revision) = tracker::latest_revision(&latest, 0) else {
            continue;
        };
        let rel = format!(
            "screens/{sc}/rev-{}/contract.json",
            crate::tree::text(&revision)
        );
        let facts = match p.stamp(&rel) {
            None => None,
            Some(stamp) => Some(LiveState::cached(
                &st.inner().contract_cache,
                format!("{}|{rel}", p.id),
                stamp,
                || {
                    #[derive(serde::Deserialize)]
                    struct Head {
                        screen: Option<Json>,
                        date: Option<Json>,
                    }
                    let bytes = p.read_bytes(&rel, MAX_TOOL_FILE)?.unwrap_or_default();
                    let head: Head = json::parse_typed(&bytes, MAX_TOOL_FILE, &rel)
                        .map_err(ApiError::from_file)?;
                    Ok((
                        head.screen.unwrap_or(Json::Null),
                        head.date.unwrap_or(Json::Null),
                    ))
                },
            )?),
        };
        let screen = facts
            .as_ref()
            .map(|f| &f.0)
            .filter(|s| truthy(Some(s)))
            .map_or_else(
                || sc.clone(),
                |s| {
                    s.as_str()
                        .map_or_else(|| crate::tree::text(s), str::to_owned)
                },
            );
        let date = match facts.as_ref().map(|f| &f.1) {
            Some(d) if truthy(Some(d)) => d.clone(),
            _ => latest
                .get("date")
                .filter(|d| truthy(Some(d)))
                .cloned()
                .unwrap_or(Json::Null),
        };
        out.push(ContractRef {
            screen,
            revision,
            date,
        });
    }
    Ok(out)
}

/// The parsed Unreal index of a project, or `None` (cached until the file changes).
pub fn unreal_index(st: &LiveState, p: &Project) -> ApiResult<Option<Arc<Json>>> {
    let rel = ".turboux/unreal-index.json";
    let Some(stamp) = p.stamp(rel) else {
        return Ok(None);
    };
    LiveState::cached(
        &st.inner().index_cache,
        p.id.as_str().to_owned(),
        stamp,
        || Ok(p.read_tree(rel, MAX_TOOL_FILE)?.unwrap_or(Json::Null)),
    )
    .map(Some)
}

fn tokens_file(p: &Project) -> ApiResult<Option<Json>> {
    p.read_tree("tokens/tokens.json", MAX_TOOL_FILE)
}

fn components_file(p: &Project) -> ApiResult<Option<Json>> {
    p.read_tree("components/components.json", MAX_TOOL_FILE)
}

fn decisions_rel(p: &Project) -> ApiResult<String> {
    Ok(format!("{}/decisions.json", p.manifest()?.rules_dir()))
}

/// `GET /tokens`.
pub fn tokens_view(p: &Project) -> ApiResult<Json> {
    Ok(match tokens_file(p)? {
        None => {
            obj! { "version" => 1u64, "revision" => 0u64, "groups" => obj! {}, "near" => Vec::<Json>::new(), "exists" => false }
        }
        Some(doc) => {
            let r = json::revision_of(&doc);
            spread_with(&spread_with(&doc, "revision", r), "exists", true)
        }
    })
}

/// `GET /components`: each component with the URL of its template (text route).
pub fn components_view(p: &Project) -> ApiResult<Json> {
    Ok(match components_file(p)? {
        None => {
            obj! { "version" => 1u64, "revision" => 0u64, "components" => Vec::<Json>::new(), "exists" => false }
        }
        Some(doc) => {
            let list: Vec<Json> = arr_at(&doc, "components")
                .iter()
                .map(|c| {
                    let id = str_at(c, "id").filter(|id| is_safe_name(id));
                    let url = match id {
                        Some(id) if truthy(c.get("template")) => {
                            Some(format!("/live/{}/template/{id}.html", p.id))
                        }
                        _ => None,
                    };
                    spread_with(c, "templateUrl", url)
                })
                .collect();
            let r = json::revision_of(&doc);
            let out = spread_with(&doc, "components", list);
            spread_with(&spread_with(&out, "revision", r), "exists", true)
        }
    })
}

/// `GET /decisions`.
pub fn decisions_view(p: &Project) -> ApiResult<Json> {
    Ok(match p.read_service(&decisions_rel(p)?)? {
        None => obj! { "version" => 1u64, "revision" => 0u64, "decisions" => obj! {} },
        Some(doc) => {
            let d = obj_at(&doc, "decisions").cloned().unwrap_or_default();
            let r = json::revision_of(&doc);
            spread_with(
                &spread_with(&doc, "decisions", Json::Object(d)),
                "revision",
                r,
            )
        }
    })
}

/// The ID maps as `MapIds` for the bindings resolution.
fn bindings_view_of(st: &LiveState, p: &Project, flow: &FlowData) -> ApiResult<Json> {
    let doc = p.read_tree("bindings/unreal.json", MAX_TOOL_FILE)?;
    let tracker_doc = p.read_service("tracker/status.json")?;
    let index = unreal_index(st, p)?;
    let maps = p.id_maps()?;
    let map_ids: Vec<unreal::MapIds<'_>> = maps
        .iter()
        .map(|m| unreal::MapIds {
            screen: m.screen.as_str(),
            ids: m.map.elements.iter().map(|e| e.id.as_str()).collect(),
        })
        .collect();
    let m = p.manifest()?;
    Ok(unreal::bindings_view(
        &m.tree,
        doc.as_ref(),
        tracker_doc.as_ref(),
        index.as_deref(),
        &flow.screen_ids(),
        &map_ids,
    ))
}

/// `GET /bindings`.
pub fn bindings_view(st: &LiveState, p: &Project) -> ApiResult<Json> {
    let flow = p.flow()?;
    bindings_view_of(st, p, &flow)
}

/// A screen of the flow from a request (400 when not valid or not in the flow).
pub fn flow_screen(p: &Project, value: &str, name: &str) -> ApiResult<String> {
    turboux_core::validate::safe_name(value, name)?;
    if !p.flow()?.has_screen(value) {
        return Err(ApiError::bad(format!("{name} is not in flow.json")));
    }
    Ok(value.to_owned())
}

/// The empty spec of a screen.
pub fn spec_empty(screen: &str) -> Json {
    obj! {
        "version" => 1u64,
        "screen" => screen,
        "data" => Vec::<Json>::new(),
        "intents" => Vec::<Json>::new(),
        "focus" => obj! { "onOpen" => Json::Null, "afterBack" => Json::Null, "note" => "" },
        "dependencies" => Vec::<Json>::new(),
        "reviewer" => Json::Null,
    }
}

/// `GET /spec/<screen>`.
pub fn spec_view(p: &Project, screen: &str) -> ApiResult<Json> {
    let screen = flow_screen(p, screen, "screen")?;
    Ok(
        match p.read_service(&format!("screens/{screen}/screen.json"))? {
            Some(doc) => {
                let r = json::revision_of(&doc);
                spread_with(&spread_with(&doc, "revision", r), "exists", true)
            }
            None => spread_with(
                &spread_with(&spec_empty(&screen), "revision", 0u64),
                "exists",
                false,
            ),
        },
    )
}

fn concept_out(p: &Project, doc: &Json) -> Json {
    let base = format!(
        "/live/{}/concept/{}/{}/",
        p.id,
        str_at(doc, "screen").unwrap_or(""),
        str_at(doc, "id").unwrap_or("")
    );
    let url = |k: &str| {
        doc.get(k).filter(|v| truthy(Some(v))).map(|v| {
            format!(
                "{base}{}",
                v.as_str()
                    .map_or_else(|| crate::tree::text(v), str::to_owned)
            )
        })
    };
    let r = json::revision_of(doc);
    let out = spread_with(doc, "revision", r);
    let out = spread_with(&out, "imageUrl", url("image"));
    spread_with(&out, "layersUrl", url("layers"))
}

/// `GET /concepts[/<screen>]`.
pub fn concepts_view(p: &Project, screen: Option<&str>) -> ApiResult<Json> {
    let screens = match screen {
        Some(s) => vec![flow_screen(p, s, "screen")?],
        None => p.sub_dirs("concepts"),
    };
    let mut out: Vec<Json> = Vec::new();
    for s in screens {
        if !is_safe_name(&s) {
            continue;
        }
        for c in p.sub_dirs(&format!("concepts/{s}")) {
            let Some(doc) = p.read_service(&format!("concepts/{s}/{c}/concept.json"))? else {
                continue;
            };
            if str_at(&doc, "id") == Some(c.as_str()) && str_at(&doc, "screen") == Some(s.as_str())
            {
                out.push(concept_out(p, &doc));
            }
        }
    }
    out.sort_by_cached_key(|c| {
        format!(
            "{}{}",
            str_at(c, "screen").unwrap_or(""),
            c.get("date")
                .filter(|d| truthy(Some(d)))
                .map_or_else(String::new, |d| d
                    .as_str()
                    .map_or_else(|| crate::tree::text(d), str::to_owned))
        )
    });
    let revision: u64 = out.iter().map(json::revision_of).sum();
    Ok(obj! { "revision" => revision, "concepts" => out })
}

fn is_item_name(s: &str) -> bool {
    turboux_core::ids::ItemName::is_valid(s)
}

fn intake_entry(p: &Project, name: &str) -> ApiResult<Option<Json>> {
    let Some(meta) = p.read_service(&format!("intake/{name}/intake.json"))? else {
        return Ok(None);
    };
    let reports: Vec<String> = ["report.json", "report.md", "spec.md"]
        .iter()
        .filter(|f| p.exists(&format!("intake/{name}/{f}")))
        .map(|f| format!("/live/{}/report/intake/{name}/{f}", p.id))
        .collect();
    let or_null = |k: &str| {
        meta.get(k)
            .filter(|v| truthy(Some(v)))
            .cloned()
            .unwrap_or(Json::Null)
    };
    Ok(Some(obj! {
        "name" => name,
        "revision" => json::revision_of(&meta),
        "author" => or_null("author"),
        "date" => or_null("date"),
        "bytes" => meta.get("bytes").filter(|v| truthy(Some(v))).cloned().unwrap_or(Json::from(0u64)),
        "sha256" => or_null("sha256"),
        "url" => format!("/live/{}/intake/{name}/", p.id),
        "reports" => reports,
        "checked" => p.exists(&format!("intake/{name}/report.json")),
    }))
}

/// `GET /intake`.
pub fn intake_list(p: &Project) -> ApiResult<Json> {
    let mut out = Vec::new();
    for n in p.sub_dirs("intake") {
        if !is_item_name(&n) {
            continue;
        }
        if let Some(e) = intake_entry(p, &n)? {
            out.push(e);
        }
    }
    let revision: u64 = out.iter().map(json::revision_of).sum();
    Ok(obj! { "revision" => revision, "intake" => out })
}

/// `GET /intake/<name>`.
pub fn intake_view(p: &Project, name: &str) -> ApiResult<Json> {
    if !is_item_name(name) {
        return Err(ApiError::bad(format!(
            "name must match {}",
            turboux_core::ids::ItemName::RULE
        )));
    }
    let Some(entry) = intake_entry(p, name)? else {
        return Err(ApiError::status(404, "Unknown intake page"));
    };
    let rel = format!("intake/{name}/report.json");
    let report = match p.stamp(&rel) {
        None => Json::Null,
        Some(st) if st.len > MAX_INTAKE_REPORT as u64 => {
            obj! { "note" => "report.json is larger than 1 MiB: open it from reports" }
        }
        Some(_) => p
            .read_tree(&rel, MAX_INTAKE_REPORT)
            .ok()
            .flatten()
            .unwrap_or(Json::Null),
    };
    Ok(spread_with(&entry, "report", report))
}

/// `GET /unreal-index?query=&kind=`.
pub fn unreal_search(
    st: &LiveState,
    p: &Project,
    query: Option<&str>,
    kind: &str,
) -> ApiResult<Json> {
    let q = text_field(query, "query", 120, false)?.unwrap_or_default();
    if !["all", "asset", "class"].contains(&kind) {
        return Err(ApiError::bad("kind must be all, asset or class"));
    }
    let index = unreal_index(st, p)?;
    Ok(unreal::search(index.as_deref(), &q, kind))
}

/// Screens visible in a state: `idScreens` of its golden geometry (cached per file stamp).
pub fn visible_in(st: &LiveState, p: &Project, state: &str) -> Vec<String> {
    let rel = format!("golden/{state}.geom.json");
    let Some(stamp) = p.stamp(&rel) else {
        return Vec::new();
    };
    let got = LiveState::cached(
        &st.inner().visible_cache,
        format!("{}|{rel}", p.id),
        stamp,
        || {
            #[derive(serde::Deserialize)]
            struct G {
                #[serde(rename = "idScreens")]
                id_screens: Option<Json>,
            }
            let bytes = p
                .read_bytes(&rel, MAX_TOOL_FILE)
                .ok()
                .flatten()
                .unwrap_or_default();
            // A broken file shows nothing, as in the reference.
            let g: Option<G> = json::parse_typed(&bytes, MAX_TOOL_FILE, &rel).ok();
            Ok(g.and_then(|g| g.id_screens)
                .as_ref()
                .and_then(Json::as_array)
                .map(|l| {
                    l.iter()
                        .filter_map(|x| x.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default())
        },
    );
    got.map(|v| (*v).clone()).unwrap_or_default()
}

struct Facts {
    per_screen: HashMap<String, Vec<(&'static str, Json)>>,
    counts: Vec<(&'static str, Json)>,
}

fn facts(st: &LiveState, p: &Project, flow: &FlowData, findings: &[Json]) -> ApiResult<Facts> {
    let b = bindings_view_of(st, p, flow)?;
    let concepts = concepts_view(p, None)?;
    let concepts = arr_at(&concepts, "concepts");
    let dec = decisions_view(p)?;
    let decisions = obj_at(&dec, "decisions").cloned().unwrap_or_default();
    let tok = tokens_file(p)?;
    let comp = components_file(p)?;
    let intake = intake_list(p)?;
    let mut key_screen: HashMap<&str, Option<&str>> = HashMap::new();
    for f in findings {
        if let Some(k) = str_at(f, "key").filter(|k| !k.is_empty()) {
            key_screen.insert(k, str_at(f, "screen").filter(|s| !s.is_empty()));
        }
    }
    let decision_screen = |k: &str| -> Option<String> {
        let parts: Vec<&str> = k.split('|').collect();
        if parts.len() == 2 && !key_screen.contains_key(k) {
            return parts.get(1).map(|s| (*s).to_owned());
        }
        key_screen.get(k).copied().flatten().map(str::to_owned)
    };
    let coverage = obj_at(&b, "coverage").cloned().unwrap_or_default();
    let concept_open = |c: &Json| {
        let s = c.get("status");
        !truthy(s) || str_at(c, "status") == Some("open")
    };
    let mut per_screen = HashMap::new();
    for s in &flow.flow.screens {
        let id = s.id.as_str();
        let cs: Vec<&Json> = concepts
            .iter()
            .filter(|c| str_at(c, "screen") == Some(id))
            .collect();
        let open = cs.iter().filter(|c| concept_open(c)).count();
        let dcount = decisions
            .keys()
            .filter(|k| decision_screen(k).as_deref() == Some(id))
            .count();
        per_screen.insert(
            id.to_owned(),
            vec![
                ("bindings", coverage.get(id).cloned().unwrap_or(Json::Null)),
                ("concepts", obj! { "open" => open, "total" => cs.len() }),
                (
                    "spec",
                    Json::Bool(p.exists(&format!("screens/{id}/screen.json"))),
                ),
                ("decisions", Json::from(dcount as u64)),
            ],
        );
    }
    let tokens = tok
        .as_ref()
        .and_then(|t| obj_at(t, "groups"))
        .map(|groups| {
            let mut g = ObjectMap::new();
            let mut total = 0u64;
            for (k, v) in groups.iter() {
                let n = v.as_array().map_or(0, Vec::len) as u64;
                total += n;
                g.insert(k.clone(), Json::from(n));
            }
            let near = tok
                .as_ref()
                .and_then(|t| t.get("near"))
                .and_then(Json::as_array)
                .map_or(0, Vec::len);
            obj! { "total" => total, "groups" => Json::Object(g), "near" => near }
        });
    let components = comp.as_ref().and_then(|c| c.get("components")).and_then(Json::as_array).map(|list| {
        obj! {
            "total" => list.len(),
            "mapped" => list.iter().filter(|c| str_at(c, "status") == Some("mapped")).count(),
            "candidate" => list.iter().filter(|c| str_at(c, "status") == Some("candidate")).count(),
        }
    });
    let missing: usize = coverage
        .values()
        .map(|c| arr_at(c, "missing").len())
        .sum::<usize>()
        + b.get("unassigned")
            .map_or(0, |u| arr_at(u, "missing").len());
    let index_present = b.get("index").and_then(|i| i.get("present")) == Some(&Json::Bool(true));
    let counts = vec![
        ("tokens", tokens.unwrap_or(Json::Null)),
        ("components", components.unwrap_or(Json::Null)),
        (
            "bindings",
            obj! {
                "index" => index_present,
                "screens" => obj_at(&b, "screens").map_or(0, ObjectMap::len),
                "elements" => obj_at(&b, "elements").map_or(0, ObjectMap::len),
                "missing" => missing,
            },
        ),
        ("decisions", Json::from(decisions.len() as u64)),
        (
            "concepts",
            obj! { "open" => concepts.iter().filter(|c| concept_open(c)).count(), "total" => concepts.len() },
        ),
        ("intake", Json::from(arr_at(&intake, "intake").len() as u64)),
    ];
    Ok(Facts { per_screen, counts })
}

fn source_view(m: &Json) -> Json {
    match m.get("source") {
        Some(s @ Json::Object(_)) => {
            let f = |k: &str| s.get(k).and_then(Json::as_str).map(str::to_owned);
            obj! { "path" => f("path"), "file" => f("file"), "sha256" => f("sha256"), "splitAt" => f("splitAt") }
        }
        _ => Json::Null,
    }
}

/// The summary and the summary screens (the canvas reads both).
#[allow(clippy::too_many_lines)]
pub fn summary_with_screens(st: &LiveState, p: &Project) -> ApiResult<(Json, Vec<SummaryScreen>)> {
    let m = p.manifest()?;
    let decisions = format!("{}/decisions.json", m.rules_dir());
    let files = [
        "project.json",
        "flow.json",
        m.states_file(),
        "tracker/status.json",
        m.provenance_file(),
        "golden/index.json",
        ".turboux/lint/findings.json",
        "overrides.json",
        "bindings/unreal.json",
        "tokens/tokens.json",
        "components/components.json",
        decisions.as_str(),
        ".turboux/unreal-index.json",
        ".turboux/report/tracker.json",
        ".turboux/jobs.json",
    ];
    let dirs = [
        ("feedback", 0),
        (m.ids_dir(), 0),
        ("screens", 2),
        ("concepts", 2),
        ("intake", 1),
    ];
    let sig = p.quick_signature(&files, &dirs);
    let id = p.id.as_str().to_owned();
    let hit = crate::state::lock(&st.inner().summary_cache)
        .get(&id)
        .filter(|(s, _)| *s == sig)
        .map(|(_, v)| v.clone());
    let value = match hit {
        Some(v) => v,
        None => {
            let v = Arc::new(build_summary(st, p)?);
            crate::state::lock(&st.inner().summary_cache).insert(id, (sig, v.clone()));
            v
        }
    };
    // The running job lives in memory, not in a file: it is set on every answer.
    let mut summary = value.0.clone();
    if let Some(Json::Object(jobs)) = summary.as_object_mut().and_then(|s| s.get_mut("jobs")) {
        jobs.insert("running".into(), st.jobs().running(p.id.as_str()));
    }
    Ok((summary, value.1.clone()))
}

/// The summary, computed from the files (no cache).
fn build_summary(st: &LiveState, p: &Project) -> ApiResult<(Json, Vec<SummaryScreen>)> {
    let flow = p.flow()?;
    let m = p.manifest()?;
    let status = p.read_service("tracker/status.json")?;
    let provenance = p.read_service(m.provenance_file())?;
    let golden_index = p.read_tree("golden/index.json", MAX_TOOL_FILE)?;
    let lint = p.read_tree(".turboux/lint/findings.json", MAX_TOOL_FILE)?;
    let ov = p
        .read_service("overrides.json")?
        .unwrap_or_else(empty_overrides);
    let fb = feedback_view(p)?;
    let comments = arr_at(&fb, "comments");
    let maps = p.id_maps()?;
    let state_keys: Vec<(String, String)> = golden_index
        .as_ref()
        .map(|g| arr_at(g, "states"))
        .unwrap_or_default()
        .iter()
        .filter_map(|s| {
            let key = s.get("stateKey").filter(|k| truthy(Some(k)))?;
            Some((
                str_at(s, "id")?.to_owned(),
                key.as_str()
                    .map_or_else(|| crate::tree::text(key), str::to_owned),
            ))
        })
        .collect();
    let contracts = load_contracts(st, p)?;
    let t = tracker::build(&TrackerInput {
        flow: &flow,
        status: status.as_ref(),
        maps: &maps,
        provenance: provenance.as_ref(),
        contracts: &contracts,
        lint: lint.as_ref(),
        comments,
        golden_index: golden_index.as_ref(),
        state_keys: &state_keys,
    });
    let flow_ids: HashSet<&str> = flow.flow.screens.iter().map(|s| s.id.as_str()).collect();
    let comment_screen: Vec<Option<String>> = comments
        .iter()
        .zip(&t.comment_screens)
        .map(|(c, guess)| match str_at(c, "screen") {
            Some(s) if !s.is_empty() && flow_ids.contains(s) => Some(s.to_owned()),
            _ => guess.clone(),
        })
        .collect();
    let overrides = override_list(&ov);
    let pending = |o: &Json| {
        let s = o.get("status");
        !truthy(s) || str_at(o, "status") == Some("pending")
    };
    let titles: HashMap<String, String> = flow
        .states_tree
        .iter()
        .map(|s| {
            let id = str_at(s, "id").unwrap_or("").to_owned();
            let title = s
                .get("title")
                .filter(|x| truthy(Some(x)))
                .and_then(Json::as_str)
                .map_or_else(|| id.clone(), str::to_owned);
            (id, title)
        })
        .collect();
    let findings: Vec<Json> = lint
        .as_ref()
        .map(|l| arr_at(l, "findings").to_vec())
        .unwrap_or_default();
    let facts = facts(st, p, &flow, &findings)?;
    let mut screens = Vec::with_capacity(t.screens.len());
    let mut canvas_screens = Vec::with_capacity(t.screens.len());
    for s in &t.screens {
        let mine: Vec<&Json> = comments
            .iter()
            .zip(&comment_screen)
            .filter(|(_, sc)| sc.as_deref() == Some(s.id.as_str()))
            .map(|(c, _)| c)
            .collect();
        let states: Vec<(String, String)> = flow
            .screen_states(&s.id)
            .iter()
            .map(|id| {
                (
                    id.clone(),
                    titles.get(id).cloned().unwrap_or_else(|| id.clone()),
                )
            })
            .collect();
        let mut row = obj! {
            "id" => s.id.as_str(),
            "title" => s.title.clone(),
            "group" => s.group.clone(),
            "pattern" => s.pattern.clone(),
            "states" => states.iter().map(|(id, title)| obj! { "id" => id.as_str(), "title" => title.as_str() }).collect::<Vec<_>>(),
            "defaultState" => s.default_state.clone(),
            "evidence" => s.evidence.clone(),
            "game" => s.game.clone(),
            "owner" => s.owner.clone(),
            "comments" => obj! { "open" => mine.iter().filter(|c| str_at(c, "status") == Some("open")).count(), "total" => mine.len() },
            "lint" => s.lint.clone(),
            "contract" => s.contract.as_ref().map(|c| obj! { "revision" => c.revision.clone(), "date" => c.date.clone() }),
            "overrides" => overrides.iter().filter(|o| str_at(o, "screen") == Some(s.id.as_str()) && pending(o)).count(),
            "issues" => obj! {
                "open" => s.issue_states.iter().filter(|x| *x != "fixed" && *x != "closed").count(),
                "total" => s.issue_states.len(),
            },
            "golden" => s.golden.clone(),
        };
        for (k, v) in facts.per_screen.get(&s.id).cloned().unwrap_or_default() {
            set(&mut row, k, v);
        }
        screens.push(row);
        canvas_screens.push(SummaryScreen {
            id: s.id.clone(),
            default_state: s.default_state.clone(),
            evidence: s.evidence.clone(),
            states,
        });
    }
    let tt = &t.totals;
    let mut counts = obj! {
        "screens" => tt.screens,
        "states" => tt.states,
        "statesMapped" => tt.states_mapped,
        "ids" => tt.ids,
        "contracts" => tt.contracts,
        "comments" => obj! { "open" => open_count(comments), "total" => comments.len() },
        "overrides" => obj! { "pending" => overrides.iter().filter(|o| pending(o)).count(), "total" => overrides.len() },
        "issues" => tt.issues.clone(),
        "evidence" => tt.evidence.clone(),
        "game" => tt.game.clone(),
        "provenanceRules" => tt.provenance_rules.clone(),
        "lint" => tt.lint.clone(),
    };
    for (k, v) in facts.counts {
        set(&mut counts, k, v);
    }
    let golden = golden_index.as_ref().map(|g| {
        let states = arr_at(g, "states");
        obj! {
            "date" => g.get("date").filter(|d| truthy(Some(d))).cloned().unwrap_or(Json::Null),
            "states" => states.len(),
            "ok" => states.iter().filter(|s| str_at(s, "status") == Some("ok")).count(),
        }
    });
    let lint_view = lint.as_ref().map(|l| {
        obj! {
            "date" => l.get("date").filter(|d| truthy(Some(d))).cloned().unwrap_or(Json::Null),
            "findings" => arr_at(l, "findings").len(),
        }
    });
    let review = tracked_review(st, p)?;
    let mut warnings: Vec<Json> = flow
        .check
        .warnings
        .iter()
        .chain(t.warnings.iter())
        .take(50)
        .map(|w| Json::from(w.as_str()))
        .collect();
    warnings.truncate(50);
    let mut revisions = ObjectMap::new();
    let mut total = 0;
    for (k, rel) in service_files(p)? {
        let r = if k == "feedback" {
            fb.get("revision").and_then(Json::as_u64).unwrap_or(0)
        } else {
            rev(p, &rel)?
        };
        total += r;
        revisions.insert(k.into(), Json::from(r));
    }
    let flow_tree = &flow.tree;
    let summary = obj! {
        "id" => p.id.as_str(),
        "title" => m.value.title.as_str(),
        "start" => flow_tree.get("start").filter(|s| truthy(Some(s))).cloned().unwrap_or(Json::Null),
        "groups" => flow_tree.get("groups").filter(|g| truthy(Some(g))).cloned().unwrap_or(Json::Array(Vec::new())),
        "source" => source_view(&m.tree),
        "capabilities" => capabilities(),
        "revision" => total,
        "revisions" => Json::Object(revisions),
        "counts" => counts,
        "golden" => golden,
        "lint" => lint_view,
        "jobs" => obj! { "running" => st.jobs().running(p.id.as_str()), "last" => Jobs::last(p) },
        "review" => review,
        "warnings" => warnings,
        "screens" => screens,
    };
    Ok((summary, canvas_screens))
}

/// `GET /summary`.
pub fn summary(st: &LiveState, p: &Project) -> ApiResult<Json> {
    summary_with_screens(st, p).map(|(s, _)| s)
}

fn tracked_review(st: &LiveState, p: &Project) -> ApiResult<Json> {
    let rel = ".turboux/report/tracker.json";
    let Some(stamp) = p.stamp(rel) else {
        return Ok(Json::Null);
    };
    let got = LiveState::cached(
        &st.inner().review_cache,
        format!("{}|{rel}", p.id),
        stamp,
        || {
            #[derive(serde::Deserialize)]
            struct T {
                review: Option<Json>,
            }
            let bytes = p.read_bytes(rel, MAX_TOOL_FILE)?.unwrap_or_default();
            let t: T =
                json::parse_typed(&bytes, MAX_TOOL_FILE, rel).map_err(ApiError::from_file)?;
            Ok(match t.review {
                Some(Json::Array(list)) => Json::Array(
                    list.iter()
                        .map(|r| {
                            let kind = r.get("kind").cloned().unwrap_or(Json::Null);
                            let prefix = if str_at(r, "kind") == Some("element") {
                                "element:"
                            } else {
                                "asset:"
                            };
                            let m = r.get("match").map_or_else(
                                || "undefined".to_owned(),
                                |v| {
                                    v.as_str()
                                        .map_or_else(|| crate::tree::text(v), str::to_owned)
                                },
                            );
                            obj! {
                                "key" => format!("{prefix}{m}"),
                                "kind" => kind,
                                "match" => r.get("match").cloned().unwrap_or(Json::Null),
                                "provenance" => r.get("provenance").cloned().unwrap_or(Json::Null),
                                "screens" => r.get("screens").cloned().unwrap_or(Json::Null),
                            }
                        })
                        .collect(),
                ),
                _ => Json::Null,
            })
        },
    )?;
    Ok((*got).clone())
}

/// States that have a golden picture.
pub fn thumbs(p: &Project) -> HashSet<String> {
    p.list("golden")
        .unwrap_or_default()
        .into_iter()
        .filter(|e| e.kind == EntryKind::File)
        .filter_map(|e| e.name.strip_suffix(".png").map(str::to_owned))
        .collect()
}

/// `GET /canvas[?strict]`.
pub fn canvas(st: &LiveState, p: &Project, strict: bool) -> ApiResult<Json> {
    let flow = p.flow()?;
    let m = p.manifest()?;
    let (_, sum) = summary_with_screens(st, p)?;
    let thumbs = thumbs(p);
    let doc = canvas::build(&CanvasInput {
        manifest: &m.tree,
        flow: &flow.tree,
        states: &flow.states_tree,
        summary: Some(&sum),
        live_field: !strict,
        thumbs: Some(&thumbs),
    })
    .map_err(ApiError::bad)?;
    let saved = match &st.inner().canvas_store {
        None => None,
        Some(store) => store
            .read(p.id.as_str())
            .map_err(|e| ApiError::status(500, e))?,
    };
    let ids: HashSet<String> = arr_at(&doc.doc, "screens")
        .iter()
        .filter_map(|s| str_at(s, "id").map(str::to_owned))
        .collect();
    let mut positions = ObjectMap::new();
    let saved_editor = saved
        .as_ref()
        .and_then(|s| s.data.get("editor"))
        .filter(|e| truthy(Some(e)));
    if let Some(pos) = saved_editor.and_then(|e| obj_at(e, "positions")) {
        for (k, v) in pos.iter() {
            if ids.contains(k.as_ref()) {
                positions.insert(k.clone(), v.clone());
            }
        }
    }
    if positions.is_empty() {
        for (id, x, y) in &doc.positions {
            if ids.contains(id) {
                positions.insert(
                    id.as_str().into(),
                    obj! { "x" => num(x.round()), "y" => num(y.round()) },
                );
            }
        }
    }
    let mut editor = match saved_editor {
        Some(Json::Object(e)) => Json::Object(e.clone()),
        _ => Json::Object(ObjectMap::new()),
    };
    set(&mut editor, "positions", Json::Object(positions));
    set(&mut editor, "space", "frames-v1");
    let baseline = match &saved {
        Some(s) => s.data.get("baseline").cloned().unwrap_or(Json::Null),
        None => doc.doc.clone(),
    };
    Ok(obj! {
        "working" => doc.doc,
        "baseline" => baseline,
        "editor" => editor,
        "revision" => saved.as_ref().map_or(0, |s| s.revision),
        "saved" => saved.is_some(),
        "warnings" => doc.warnings,
        "bytes" => doc.bytes,
    })
}

/// `GET /<kind>` for the project file kinds.
pub fn file_view(p: &Project, kind: &str) -> ApiResult<Json> {
    let m = p.manifest()?;
    match kind {
        "flow" => Ok(spread_with(&p.flow()?.tree, "revision", 0u64)),
        "states" => {
            let doc = p.read_tree(m.states_file(), MAX_AUTHORED_FILE)?;
            Ok(match doc {
                None => obj! { "states" => Vec::<Json>::new(), "revision" => 0u64 },
                Some(Json::Array(list)) => obj! { "states" => list, "revision" => 0u64 },
                Some(d) => {
                    let r = json::revision_of(&d);
                    spread_with(&d, "revision", r)
                }
            })
        }
        "ids" => Ok(
            obj! { "maps" => p.id_maps()?.iter().map(|r| r.tree.clone()).collect::<Vec<_>>(), "revision" => 0u64 },
        ),
        "rules" => {
            let dir = m.rules_dir().to_owned();
            let mut files = ObjectMap::new();
            for e in p.list(&dir)? {
                if e.kind != EntryKind::File {
                    continue;
                }
                if let Some(stem) = e.name.strip_suffix(".json") {
                    let doc = p
                        .read_tree(&format!("{dir}/{}", e.name), MAX_AUTHORED_FILE)?
                        .unwrap_or(Json::Null);
                    files.insert(stem.into(), doc);
                }
            }
            Ok(obj! { "files" => Json::Object(files), "revision" => 0u64 })
        }
        "feedback" => feedback_view(p),
        "overrides" => {
            let doc = p
                .read_service("overrides.json")?
                .unwrap_or_else(empty_overrides);
            let r = json::revision_of(&doc);
            Ok(spread_with(
                &spread_with(&doc, "records", override_list(&doc)),
                "revision",
                r,
            ))
        }
        "provenance" | "tracker" => {
            let rel = if kind == "provenance" {
                m.provenance_file().to_owned()
            } else {
                "tracker/status.json".to_owned()
            };
            Ok(if let Some(d) = p.read_service(&rel)? {
                let r = json::revision_of(&d);
                spread_with(&d, "revision", r)
            } else {
                obj! { "revision" => 0u64 }
            })
        }
        _ => Err(ApiError::NotFound),
    }
}

/// `GET /lint`: the last findings or `null`.
pub fn lint(p: &Project) -> ApiResult<Json> {
    Ok(p.read_tree(".turboux/lint/findings.json", MAX_TOOL_FILE)?
        .unwrap_or(Json::Null))
}

/// An answer of the contracts route.
#[derive(Debug)]
pub enum ContractAnswer {
    /// A JSON answer.
    Json(Json),
    /// The pack text (markdown).
    Text(String),
}

/// `GET /contracts[/<screen>[/<rev>]][?pack]`. `rev`: `None` for the latest.
pub fn contracts(
    p: &Project,
    screen: Option<&str>,
    rev: Option<u64>,
    pack: bool,
) -> ApiResult<ContractAnswer> {
    let Some(screen) = screen else {
        let mut list = Vec::new();
        for sc in p.sub_dirs("screens") {
            if !is_safe_name(&sc) {
                continue;
            }
            let mut revisions: Vec<u64> = p
                .sub_dirs(&format!("screens/{sc}"))
                .iter()
                .filter_map(|n| {
                    n.strip_prefix("rev-")
                        .filter(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()))
                        .and_then(|d| d.parse().ok())
                })
                .collect();
            revisions.sort_unstable();
            let latest = p.read_service(&format!("screens/{sc}/latest.json"))?;
            if !revisions.is_empty() || latest.is_some() {
                list.push(obj! {
                    "screen" => sc.as_str(),
                    "revisions" => revisions.iter().map(|r| Json::from(*r)).collect::<Vec<_>>(),
                    "latest" => latest.as_ref().map(|l| obj! {
                        "revision" => l.get("revision").cloned().unwrap_or(Json::Null),
                        "date" => l.get("date").filter(|d| truthy(Some(d))).cloned().unwrap_or(Json::Null),
                    }),
                });
            }
        }
        return Ok(ContractAnswer::Json(obj! { "contracts" => list }));
    };
    turboux_core::validate::safe_name(screen, "screen")?;
    let n = if let Some(n) = rev {
        n
    } else {
        let latest = p
            .read_service(&format!("screens/{screen}/latest.json"))?
            .ok_or_else(|| ApiError::status(404, "No contract for this screen"))?;
        match latest.get("revision").and_then(Json::as_f64) {
            Some(f) if f.fract() == 0.0 && (1.0..1e15).contains(&f) => {
                // The guard keeps the value in the exact integer range.
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let n = f as u64;
                n
            }
            _ => return Err(ApiError::bad("Bad revision")),
        }
    };
    if n < 1 {
        return Err(ApiError::bad("Bad revision"));
    }
    let dir = format!("screens/{screen}/rev-{n}");
    if pack {
        return match p.read_bytes(&format!("{dir}/pack.md"), MAX_AUTHORED_FILE)? {
            Some(b) => Ok(ContractAnswer::Text(
                String::from_utf8_lossy(&b).into_owned(),
            )),
            None => Err(ApiError::status(404, "No pack for this revision")),
        };
    }
    match p.read_tree(&format!("{dir}/contract.json"), MAX_TOOL_FILE)? {
        Some(doc) => Ok(ContractAnswer::Json(doc)),
        None => Err(ApiError::status(404, "No contract for this revision")),
    }
}

/// `GET /scene/<screen>[?rev=&state=]`: the scene document of a contract.
pub fn scene_view(
    p: &Project,
    screen: &str,
    rev: Option<u64>,
    state: Option<&str>,
) -> ApiResult<Json> {
    turboux_core::validate::safe_name(screen, "screen")?;
    let flow = p.flow()?;
    let flow_screen = flow
        .flow
        .screens
        .iter()
        .find(|s| s.id.as_str() == screen)
        .ok_or_else(|| ApiError::status(404, "screen is not in flow.json"))?;
    let contract = match contracts(p, Some(screen), rev, false) {
        Ok(ContractAnswer::Json(c)) => c,
        Ok(ContractAnswer::Text(_)) => return Err(ApiError::NotFound),
        Err(e) if e.http_status().as_u16() == 404 => {
            return Err(ApiError::status(404, format!("No contract for {screen}: freeze the screen first (Contracts panel or the freeze job)")));
        }
        Err(e) => return Err(e),
    };
    if let Some(s) = state {
        turboux_core::validate::safe_name(s, "state")?;
    }
    let mut tokens = ObjectMap::new();
    if let Some(groups) = tokens_file(p)?.as_ref().and_then(|t| obj_at(t, "groups")) {
        for list in groups.values() {
            for t in list.as_array().map_or(&[][..], Vec::as_slice) {
                if let Some(name) = str_at(t, "name") {
                    tokens.insert(name.into(), t.get("value").cloned().unwrap_or(Json::Null));
                }
            }
        }
    }
    let m = p.manifest()?;
    let (w, h) = m.design_size();
    let doc = scene::contract_to_scene(
        &contract,
        &scene::SceneOptions {
            project_id: p.id.as_str(),
            state: state.filter(|s| !s.is_empty()),
            tokens: &tokens,
            title: flow_screen.title.as_deref().filter(|t| !t.is_empty()),
            width: w,
            height: h,
            safe_area: 0.06,
        },
    )
    .map_err(|e| ApiError::status(404, e))?;
    let errs = scene::validate_scene(&doc);
    if !errs.is_empty() {
        let shown: Vec<&str> = errs.iter().take(5).map(String::as_str).collect();
        return Err(ApiError::status(
            500,
            format!("scene is not valid: {}", shown.join("; ")),
        ));
    }
    Ok(doc)
}

/// `GET /pulse`.
pub fn pulse(st: &LiveState, p: &Project) -> ApiResult<Json> {
    let revs = st.pulse().revisions(p)?;
    let run = st.jobs().running(p.id.as_str());
    let job = if run.is_null() {
        Json::Null
    } else {
        let pick = |k: &str| run.get(k).cloned().unwrap_or(Json::Null);
        obj! { "jobId" => pick("jobId"), "type" => pick("type"), "status" => pick("status"), "started" => pick("started"), "lines" => pick("lines") }
    };
    let last = st.jobs().latest(p.id.as_str()).map_or(Json::Null, |l| {
        let pick = |k: &str| l.get(k).cloned().unwrap_or(Json::Null);
        obj! { "jobId" => pick("jobId"), "type" => pick("type"), "status" => pick("status"), "finished" => pick("finished") }
    });
    Ok(obj! {
        "revision" => revs.total(),
        "revisions" => revs.tree(),
        "presence" => st.pulse().presence(p.id.as_str()),
        "job" => job,
        "lastJob" => last,
    })
}

/// `GET /jobs`: the running job and the last job per type.
pub fn jobs_overview(st: &LiveState, p: &Project) -> Json {
    obj! { "running" => st.jobs().running(p.id.as_str()), "last" => Jobs::last(p) }
}

/// `GET /exports`: the exporters and the link of their last result.
pub fn exports(p: &Project) -> Json {
    let last = Jobs::last(p);
    let list: Vec<Json> = crate::jobs::EXPORTERS
        .iter()
        .map(|e| {
            let r = last.get(e.job.as_str());
            let link = r
                .and_then(|r| r.get("result"))
                .and_then(|r| r.get(e.link))
                .cloned()
                .unwrap_or(Json::Null);
            obj! {
                "job" => e.job.as_str(),
                "title" => e.title,
                "status" => r.and_then(|r| r.get("status")).cloned().unwrap_or(Json::Null),
                "finished" => r.and_then(|r| r.get("finished")).cloned().unwrap_or(Json::Null),
                "url" => link,
            }
        })
        .collect();
    obj! { "exports" => list }
}
