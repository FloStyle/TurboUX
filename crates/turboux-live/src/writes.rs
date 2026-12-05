//! Write routes (`server/live.js` and `server/live-design.js`, write part).
//!
//! Every write goes through [`mutate`]: the project write lock, the revision check (409, no
//! write), the change on the JSON tree, an atomic write in the layout of the reference, one
//! journal line, the pulse cache update, one event, and one audit line with the user. The
//! bodies are checked by the validators of `turboux-core`. A file name never comes from a
//! request: names are built here from checked IDs.

use std::collections::HashSet;
use std::path::PathBuf;

use turboux_core::ids::{ItemName, Revision};
use turboux_core::json::{self, Json, JsonStyle, ObjectMap};
use turboux_core::model::records::OverrideRecord;
use turboux_core::model::service::{
    BindingsBody, ConceptBody, DecisionsBody, FeedbackAction, FeedbackBody, JobStartBody,
    OverridesBody, PresenceBody, ProvenanceBody, SpecBody, TokenRenameBody, TrackerBody,
};
use turboux_core::storage::{Change, ProjectPath, ProjectStore, UpdateRequest};
use turboux_core::validate::{self, bodies, jobs::JobContext, now_iso, MAX_SERVICE_FILE};
use turboux_core::CoreError;

use crate::error::{ApiError, ApiResult};
use crate::events::Event;
use crate::identity::User;
use crate::obj;
use crate::project::Project;
use crate::state::LiveState;
use crate::tree::{arr_at, set, spread_with, str_at, truthy};
use crate::views;

/// Entries of one part of a bindings patch (`None`: remove).
type BindingPart = (&'static str, Vec<(String, Option<Json>)>);

/// Facts of one write.
#[derive(Debug)]
pub struct WriteSpec<'a> {
    /// Pulse kind of the file.
    pub kind: &'static str,
    /// Project-relative file.
    pub rel: String,
    /// Expected revision; `None` skips the check.
    pub expected: Option<u64>,
    /// Journal actor.
    pub actor: &'a str,
    /// Journal operation.
    pub op: &'a str,
}

/// What a change gives back: the summary, and the side files.
#[derive(Debug, Default)]
pub struct Side {
    /// Binary files to write before the document.
    pub blobs: Vec<(ProjectPath, Vec<u8>)>,
    /// Files to remove.
    pub remove: Vec<ProjectPath>,
    /// Staged files to move.
    pub moves: Vec<(PathBuf, ProjectPath)>,
}

/// The revision-checked write (`mutate` of the reference). `change` edits the tree (or the
/// empty document when the file is missing) and returns the journal summary and side files.
pub fn mutate(
    st: &LiveState,
    p: &Project,
    user: &User,
    spec: &WriteSpec<'_>,
    empty: &dyn Fn() -> Json,
    change: &mut dyn FnMut(&mut Json) -> ApiResult<(String, Side)>,
) -> ApiResult<(u64, String)> {
    let path = ProjectPath::new(&spec.rel)?;
    let expected = spec.expected.map(Revision::new).transpose()?;
    let request = UpdateRequest {
        expected,
        actor: spec.actor,
        op: spec.op,
        style: JsonStyle::SERVICE,
        max_bytes: MAX_SERVICE_FILE,
    };
    let mut failure: Option<ApiError> = None;
    let outcome = p
        .store
        .update(&path, &request, &mut |current: Option<Json>| {
            let mut doc = current.unwrap_or_else(empty);
            match change(&mut doc) {
                Ok((summary, side)) => {
                    let mut c = Change::doc(doc, summary);
                    c.blobs = side.blobs;
                    c.remove = side.remove;
                    c.moves = side.moves;
                    Ok(c)
                }
                Err(e) => {
                    failure = Some(e);
                    Err(CoreError::LimitReached("change refused".to_owned()))
                }
            }
        });
    let outcome = match outcome {
        Ok(o) => o,
        Err(CoreError::TooLarge { what, .. }) if what.ends_with("after the change") => {
            return Err(ApiError::bad("The file would exceed 4 MiB"));
        }
        Err(e) => return Err(failure.take().unwrap_or_else(|| ApiError::from(e))),
    };
    let revision = outcome.revision.get();
    st.pulse().touch(p, spec.kind, &spec.rel, revision);
    let revisions = st.pulse().revisions(p).ok();
    st.hub().publish(
        p.id.as_str(),
        Event {
            name: "revision",
            data: obj! {
                "kind" => spec.kind,
                "revision" => revisions.as_ref().map(crate::pulse::Revisions::total),
                "revisions" => revisions.map(|r| r.tree()),
                "op" => spec.op,
                "actor" => spec.actor,
            },
        },
    );
    audit(st, p, user, spec, &outcome.summary);
    Ok((revision, outcome.summary))
}

/// Appends one line to `.turboux/audit.jsonl`: the journal facts and the user (id and name).
/// The journal keeps the four keys of the reference; the audit file adds who was signed in.
fn audit(st: &LiveState, p: &Project, user: &User, spec: &WriteSpec<'_>, summary: &str) {
    let line = obj! {
        "date" => now_iso(),
        "user" => obj! { "id" => user.id.as_str(), "name" => user.name.as_str() },
        "actor" => spec.actor,
        "op" => spec.op,
        "file" => spec.rel.as_str(),
        "summary" => summary,
    };
    let mut text = json::to_string(&line, JsonStyle::JOURNAL);
    text.push('\n');
    let Ok(rel) = ProjectPath::new(".turboux/audit.jsonl") else {
        return;
    };
    let Ok(path) = p.store.resolve(&rel) else {
        return;
    };
    let _guard = crate::state::lock(&st.inner().audit);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(&path)
    {
        use std::io::Write;
        let _ = f.write_all(text.as_bytes());
    }
}

/// Reads a typed body from a tree. A shape error is a 400 with the serde message.
pub fn typed<T: serde::de::DeserializeOwned>(body: &Json, what: &str) -> ApiResult<T> {
    json::from_tree::<T>(body, what).map_err(|e| ApiError::bad(e.to_string()))
}

fn expected_of(body: &Json) -> ApiResult<Option<u64>> {
    match body.get("expectedRevision") {
        None => Ok(None),
        Some(v) => match v.as_f64() {
            Some(f) if f.fract() == 0.0 && (0.0..9e15).contains(&f) => {
                // The guard keeps the value in the exact integer range.
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let n = f as u64;
                Ok(Some(n))
            }
            _ => Err(ApiError::bad("expectedRevision (integer) is required")),
        },
    }
}

fn required_expected(body: &Json) -> ApiResult<u64> {
    expected_of(body)?.ok_or_else(|| ApiError::bad("expectedRevision (integer) is required"))
}

fn tree_of<T: serde::Serialize>(v: &T) -> ApiResult<Json> {
    json::to_tree(v).map_err(ApiError::from)
}

fn object_mut(doc: &mut Json, key: &str) -> ObjectMap {
    match doc.get(key) {
        Some(Json::Object(m)) => m.clone(),
        _ => ObjectMap::new(),
    }
}

fn array_mut(doc: &Json, key: &str) -> Vec<Json> {
    doc.get(key)
        .and_then(Json::as_array)
        .cloned()
        .unwrap_or_default()
}

fn short(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

// ---------------------------------------------------------------------------------------------
// feedback

/// `POST /feedback`.
#[allow(clippy::too_many_lines)]
pub fn feedback(st: &LiveState, p: &Project, user: &User, body: &Json) -> ApiResult<Json> {
    let b: FeedbackBody = typed(body, "request body")?;
    let author = bodies::author(&b.author)?;
    let pid = p.id.as_str().to_owned();
    let empty = || {
        obj! {
            "format" => "turboux-feedback", "version" => 1u64, "project" => pid.as_str(), "author" => "turboux-service",
            "exportedAt" => now_iso(), "comments" => Vec::<Json>::new(),
        }
    };
    let next_n = |doc: &Json| -> u64 {
        arr_at(doc, "comments")
            .iter()
            .filter_map(|c| c.get("n").and_then(Json::as_u64))
            .max()
            .unwrap_or(0)
            + 1
    };
    if b.action == FeedbackAction::Add {
        let c = b
            .comment
            .as_ref()
            .ok_or_else(|| ApiError::bad("comment must be an object"))?;
        let checked = bodies::new_comment(c)?;
        let uid = format!("c-{}", uuid::Uuid::new_v4());
        let element = checked.element_id.clone();
        let mut checked = Some(checked);
        let spec = WriteSpec {
            kind: "feedback",
            rel: "feedback/comments.json".to_owned(),
            expected: None,
            actor: &author,
            op: "feedback.add",
        };
        let (revision, summary) = mutate(st, p, user, &spec, &empty, &mut |doc| {
            let mut comments = array_mut(doc, "comments");
            if comments.len() >= validate::MAX_COMMENTS {
                return Err(ApiError::bad("Comment limit reached (5000)"));
            }
            let now = now_iso();
            let n = next_n(doc);
            let Some(c) = checked.take() else {
                return Err(ApiError::bad("comment already written"));
            };
            let record = bodies::build_comment(c, n, &now, &author, &uid);
            comments.push(tree_of(&record)?);
            set(doc, "comments", comments);
            set(doc, "exportedAt", now);
            Ok((format!("add {uid} on {element}"), Side::default()))
        })?;
        return Ok(
            obj! { "revision" => revision, "summary" => summary, "commentId" => uid.as_str() },
        );
    }
    let comment_id =
        validate::text_field(b.comment_id.as_deref(), "commentId", 80, true)?.unwrap_or_default();
    let merged = views::feedback_view(p)?;
    let target = arr_at(&merged, "comments")
        .iter()
        .find(|c| str_at(c, "id") == Some(comment_id.as_str()))
        .cloned()
        .ok_or_else(|| ApiError::status(404, "Unknown comment"))?;
    let action = b.action;
    let op = format!("feedback.{}", action.as_str());
    let spec = WriteSpec {
        kind: "feedback",
        rel: "feedback/comments.json".to_owned(),
        expected: b.expected_revision.map(Revision::get),
        actor: &author,
        op: &op,
    };
    let (revision, summary) = mutate(st, p, user, &spec, &empty, &mut |doc| {
        let mut comments = array_mut(doc, "comments");
        let i = comments
            .iter()
            .position(|c| crate::derive::feedback::comment_key(c) == comment_id);
        let now = now_iso();
        if action == FeedbackAction::Delete {
            let Some(i) = i else {
                return Err(ApiError::bad("This comment comes from an imported feedback file; resolve it instead of deleting it"));
            };
            comments.remove(i);
        } else {
            let status = if action == FeedbackAction::Resolve {
                "done"
            } else {
                "open"
            };
            let at = if let Some(i) = i {
                if let Some(c) = comments.get_mut(i) {
                    set(c, "status", status);
                }
                i
            } else {
                // The imported comment is copied with its identity fields: the newest file wins the merge.
                let mut copy = target.clone();
                if let Json::Object(m) = &mut copy {
                    for k in ["id", "editable", "file"] {
                        m.remove(k);
                    }
                }
                let n = next_n(doc);
                set(&mut copy, "n", n);
                set(&mut copy, "status", status);
                comments.push(copy);
                comments.len() - 1
            };
            if let Some(c) = comments.get_mut(at) {
                set(c, "updatedAt", now.as_str());
                set(c, "updatedBy", author.as_str());
            }
        }
        set(doc, "comments", comments);
        set(doc, "exportedAt", now);
        Ok((format!("{} {comment_id}", action.as_str()), Side::default()))
    })?;
    Ok(obj! { "revision" => revision, "summary" => summary })
}

// ---------------------------------------------------------------------------------------------
// provenance, tracker

/// `POST /provenance`: one target or a bulk list (one revision, one journal line).
pub fn provenance(st: &LiveState, p: &Project, user: &User, body: &Json) -> ApiResult<Json> {
    let b: ProvenanceBody = typed(body, "request body")?;
    let m = p.manifest()?;
    let rel = m.provenance_file().to_owned();
    let current = p.read_service(&rel)?;
    let file_values: Vec<turboux_core::model::records::ProvenanceValue> = current
        .as_ref()
        .map(|c| arr_at(c, "values"))
        .unwrap_or_default()
        .iter()
        .filter_map(|v| {
            v.as_str()
                .and_then(turboux_core::model::records::ProvenanceValue::from_text)
        })
        .collect();
    let allowed = if file_values.is_empty() {
        turboux_core::model::records::ProvenanceValue::ALL.to_vec()
    } else {
        file_values
    };
    let checked = bodies::provenance(&b, &allowed)?;
    let op = if checked.targets.len() > 1 {
        "provenance.bulk"
    } else {
        "provenance.set"
    };
    let reviewer = checked.reviewer.clone();
    let value = checked.provenance.as_str();
    let spec = WriteSpec {
        kind: "provenance",
        rel,
        expected: Some(b.expected_revision.get()),
        actor: &reviewer,
        op,
    };
    let empty = || {
        obj! {
            "version" => 1u64,
            "values" => crate::derive::tracker::PROVENANCE.iter().map(|v| Json::from(*v)).collect::<Vec<_>>(),
            "assets" => Vec::<Json>::new(),
            "elements" => Vec::<Json>::new(),
        }
    };
    let (revision, summary) = mutate(st, p, user, &spec, &empty, &mut |doc| {
        let now = now_iso();
        let mut lines = Vec::new();
        for t in &checked.targets {
            let (kind, field, v) = match t {
                bodies::CheckedTarget::Asset(v) => ("assets", "match", v),
                bodies::CheckedTarget::Element(v) => ("elements", "selector", v),
            };
            let mut list = array_mut(doc, kind);
            let pos = list
                .iter()
                .position(|r| str_at(r, field) == Some(v.as_str()));
            let i = if let Some(i) = pos {
                i
            } else {
                if list.len() >= validate::MAX_PROVENANCE_RECORDS {
                    return Err(ApiError::bad("Provenance record limit reached"));
                }
                list.push(obj! { field => v.as_str() });
                list.len() - 1
            };
            let Some(rec) = list.get_mut(i) else { continue };
            let before = rec
                .get("provenance")
                .filter(|x| truthy(Some(x)))
                .map_or_else(
                    || "none".to_owned(),
                    |x| {
                        x.as_str()
                            .map_or_else(|| crate::tree::text(x), str::to_owned)
                    },
                );
            set(rec, "provenance", value);
            set(rec, "note", checked.note.as_str());
            set(rec, "reviewer", checked.reviewer.as_str());
            set(rec, "reviewedAt", now.as_str());
            lines.push(format!("{field} {v}: {before} -> {value}"));
            set(doc, kind, list);
        }
        let summary = if lines.len() > 1 {
            short(
                &format!("{} targets -> {value}: {}", lines.len(), lines.join("; ")),
                1000,
            )
        } else {
            lines.first().cloned().unwrap_or_default()
        };
        Ok((summary, Side::default()))
    })?;
    Ok(obj! { "revision" => revision, "summary" => summary })
}

/// `POST /tracker`: a patch of one screen.
pub fn tracker(
    st: &LiveState,
    p: &Project,
    user: &User,
    body: &Json,
    actor: &str,
) -> ApiResult<Json> {
    let b: TrackerBody = typed(body, "request body")?;
    let screen = views::flow_screen(p, b.screen.as_str(), "screen")?;
    let patch = bodies::tracker_patch(&b.patch)?;
    let mut patch_tree = tree_of(&patch)?;
    if let Some(raw) = body.get("patch") {
        json::reorder_like(&mut patch_tree, raw);
    }
    let keys: Vec<String> = patch_tree
        .as_object()
        .map(|m| m.keys().map(ToString::to_string).collect())
        .unwrap_or_default();
    let spec = WriteSpec {
        kind: "tracker",
        rel: "tracker/status.json".to_owned(),
        expected: Some(b.expected_revision.get()),
        actor,
        op: "tracker.patch",
    };
    let empty = || obj! { "version" => 1u64, "screens" => obj! {} };
    let (revision, summary) = mutate(st, p, user, &spec, &empty, &mut |doc| {
        let mut screens = object_mut(doc, "screens");
        let mut row = match screens.get(screen.as_str()) {
            Some(Json::Object(m)) => Json::Object(m.clone()),
            _ => Json::Object(ObjectMap::new()),
        };
        if let Json::Object(pm) = &patch_tree {
            for (k, v) in pm.iter() {
                set(&mut row, k, v.clone());
            }
        }
        screens.insert(screen.as_str().into(), row);
        set(doc, "screens", Json::Object(screens));
        Ok((format!("{screen}: {}", keys.join(", ")), Side::default()))
    })?;
    Ok(obj! { "revision" => revision, "summary" => summary })
}

// ---------------------------------------------------------------------------------------------
// overrides

fn component_ids(p: &Project) -> ApiResult<HashSet<String>> {
    let doc = p.read_tree("components/components.json", validate::MAX_TOOL_FILE)?;
    let list = match &doc {
        Some(Json::Array(l)) => l.clone(),
        Some(d) => arr_at(d, "components").to_vec(),
        None => Vec::new(),
    };
    Ok(list
        .iter()
        .filter_map(|c| match c {
            Json::String(s) => Some(s.to_string()),
            other => str_at(other, "id").map(str::to_owned),
        })
        .collect())
}

/// `POST /overrides`: upsert, remove and status changes, through the record validator.
#[allow(clippy::too_many_lines)]
pub fn overrides(
    st: &LiveState,
    p: &Project,
    user: &User,
    body: &Json,
    actor: &str,
) -> ApiResult<Json> {
    let b: OverridesBody = typed(body, "request body")?;
    bodies::overrides_body(&b)?;
    let upsert = b.upsert.clone().unwrap_or_default();
    let remove = b.remove.clone().unwrap_or_default();
    let changes = b.status.clone().unwrap_or_default();
    let has_insert = upsert.iter().any(|u| str_at(u, "op") == Some("insert"));
    let components = if has_insert {
        Some(component_ids(p)?)
    } else {
        None
    };
    let now = now_iso();
    let mut records0: Vec<OverrideRecord> = Vec::with_capacity(upsert.len());
    let mut bad = Vec::new();
    for (i, u) in upsert.iter().enumerate() {
        let nonce = uuid::Uuid::new_v4().simple().to_string();
        let ctx = validate::overrides::RecordContext {
            now: &now,
            nonce: &nonce,
            components: components.as_ref(),
        };
        match validate::overrides::normalize_record(u, &ctx) {
            Ok(r) => records0.push(r),
            Err(errs) => bad.push(format!("upsert[{i}]: {}", errs.join("; "))),
        }
    }
    if !bad.is_empty() {
        return Err(ApiError::bad(short(&bad.join("; "), 1000)));
    }
    let ids: Vec<String> = records0.iter().map(|r| r.id.as_str().to_owned()).collect();
    let spec = WriteSpec {
        kind: "overrides",
        rel: "overrides.json".to_owned(),
        expected: Some(b.expected_revision.get()),
        actor,
        op: "overrides.update",
    };
    let empty = views::empty_overrides;
    let (revision, summary) = mutate(st, p, user, &spec, &empty, &mut |doc| {
        let records = views::override_list(doc);
        let known: HashSet<&str> = records.iter().filter_map(|r| str_at(r, "id")).collect();
        let missing: Vec<&str> = remove
            .iter()
            .map(String::as_str)
            .chain(changes.iter().map(|c| c.id.as_str()))
            .filter(|x| !known.contains(x))
            .collect();
        if !missing.is_empty() {
            return Err(ApiError::status(
                404,
                short(
                    &format!("Unknown override record: {}", missing.join(", ")),
                    300 + 30,
                ),
            ));
        }
        let mut status_records = Vec::with_capacity(changes.len());
        for c in &changes {
            let Some(found) = records
                .iter()
                .find(|r| str_at(r, "id") == Some(c.id.as_str()))
            else {
                continue;
            };
            let mut rec = spread_with(found, "status", c.status.as_str());
            let note = validate::text_field(c.note.as_deref(), "note", validate::MAX_TEXT, false)?;
            match note {
                Some(n) => set(&mut rec, "reason", n),
                None if c.status.as_str() == "pending" => {
                    if let Json::Object(m) = &mut rec {
                        m.remove("reason");
                    }
                }
                None => {}
            }
            let ctx = validate::overrides::RecordContext {
                now: &now,
                nonce: "",
                components: None,
            };
            match validate::overrides::normalize_record(&rec, &ctx) {
                Ok(r) => status_records.push(r),
                Err(errs) => return Err(ApiError::bad(short(&errs.join("; "), 1000))),
            }
        }
        let mut list: Vec<OverrideRecord> = Vec::with_capacity(records.len());
        for r in &records {
            list.push(json::from_tree(r, "overrides.json").map_err(ApiError::from_file)?);
        }
        let mut upserts = records0.clone();
        upserts.extend(status_records);
        validate::overrides::apply_write(&mut list, upserts, &remove)
            .map_err(|e| ApiError::bad(e.to_string()))?;
        let version = doc.get("version").cloned().unwrap_or(Json::from(1u64));
        if let Json::Object(m) = doc {
            m.retain(|k, _| k.as_ref() == "format" || k.as_ref() == "version");
        }
        set(doc, "version", version);
        let mut out = Vec::with_capacity(list.len());
        for r in &list {
            out.push(tree_of(r)?);
        }
        set(doc, "records", out);
        let mut parts = vec![
            format!(
                "upsert {}",
                if ids.is_empty() {
                    "-".to_owned()
                } else {
                    ids.join(", ")
                }
            ),
            format!(
                "remove {}",
                if remove.is_empty() {
                    "-".to_owned()
                } else {
                    remove.join(", ")
                }
            ),
        ];
        if !changes.is_empty() {
            let shown: Vec<String> = changes
                .iter()
                .map(|c| {
                    let note = c
                        .note
                        .as_deref()
                        .map(turboux_core::json::js_trim)
                        .filter(|n| !n.is_empty());
                    format!(
                        "{}={}{}",
                        c.id,
                        c.status.as_str(),
                        note.map_or_else(String::new, |n| format!(" ({})", short(n, 80)))
                    )
                })
                .collect();
            parts.push(format!("status {}", shown.join(", ")));
        }
        Ok((short(&parts.join("; "), 1500), Side::default()))
    })?;
    Ok(obj! { "revision" => revision, "summary" => summary, "ids" => ids })
}

// ---------------------------------------------------------------------------------------------
// jobs

/// The facts of a project that the job argument check needs.
fn job_context_sets(
    p: &Project,
) -> ApiResult<(
    HashSet<String>,
    HashSet<String>,
    HashSet<String>,
    HashSet<String>,
    bool,
    bool,
)> {
    let flow = p.flow()?;
    let screens: HashSet<String> = flow.screen_ids().into_iter().map(str::to_owned).collect();
    let doc = p
        .read_service("overrides.json")?
        .unwrap_or_else(views::empty_overrides);
    let override_ids: HashSet<String> = views::override_list(&doc)
        .iter()
        .filter_map(|r| str_at(r, "id").map(str::to_owned))
        .collect();
    let intake: HashSet<String> = p
        .sub_dirs("intake")
        .into_iter()
        .filter(|n| p.exists(&format!("intake/{n}/page.html")))
        .collect();
    let mut concepts = HashSet::new();
    for s in p.sub_dirs("concepts") {
        for c in p.sub_dirs(&format!("concepts/{s}")) {
            if p.exists(&format!("concepts/{s}/{c}/concept.json")) {
                concepts.insert(format!("{s}/{c}"));
            }
        }
    }
    let m = p.manifest()?;
    let game = m
        .tree
        .get("game")
        .and_then(|g| str_at(g, "root"))
        .is_some_and(|r| !r.is_empty());
    let source = m
        .tree
        .get("source")
        .and_then(|s| str_at(s, "path"))
        .is_some_and(|s| {
            let lower = s.to_ascii_lowercase();
            std::path::Path::new(s).is_absolute() && crate::tree::is_html_name(&lower)
        });
    Ok((screens, override_ids, intake, concepts, game, source))
}

/// `POST /jobs`: starts one background job. Reply `{ jobId, status }`.
pub fn start_job(
    st: &LiveState,
    p: std::sync::Arc<Project>,
    user: &User,
    body: &Json,
    actor: &str,
) -> ApiResult<Json> {
    let b: JobStartBody = typed(body, "request body")?;
    let needs_owner = matches!(
        b.kind,
        turboux_core::model::service::JobType::Sync
            | turboux_core::model::service::JobType::PublishPage
    );
    user.require(if needs_owner {
        crate::identity::Role::Owner
    } else {
        crate::identity::Role::Editor
    })?;
    let pp = p.clone();
    let kind = b.kind;
    let args = b.args.clone();
    let check = move || {
        let (screens, override_ids, intake, concepts, game, source) = job_context_sets(&pp)?;
        let ctx = JobContext {
            screens: Some(&screens),
            override_ids: Some(&override_ids),
            intake_pages: Some(&intake),
            concepts: Some(&concepts),
            has_game_root: game,
            has_source_path: source,
        };
        validate::jobs::job_args(kind, &args, &ctx).map_err(ApiError::from)
    };
    let view = st.jobs().start(p, kind, b.args, check, actor.to_owned())?;
    Ok(
        obj! { "jobId" => view.get("jobId").cloned().unwrap_or(Json::Null), "status" => view.get("status").cloned().unwrap_or(Json::Null) },
    )
}

// ---------------------------------------------------------------------------------------------
// design data

/// `POST /tokens`: rename a token.
pub fn tokens(
    st: &LiveState,
    p: &Project,
    user: &User,
    body: &Json,
    actor: &str,
) -> ApiResult<Json> {
    let b: TokenRenameBody = typed(body, "request body")?;
    let (from, to) = bodies::token_rename(&b)?;
    if !p.exists("tokens/tokens.json") {
        return Err(ApiError::status(
            404,
            "No token registry yet: run the tokens job first",
        ));
    }
    let spec = WriteSpec {
        kind: "tokens",
        rel: "tokens/tokens.json".to_owned(),
        expected: Some(b.expected_revision.get()),
        actor,
        op: "tokens.rename",
    };
    let empty = || obj! { "version" => 1u64, "groups" => obj! {}, "near" => Vec::<Json>::new() };
    let (revision, summary) = mutate(st, p, user, &spec, &empty, &mut |doc| {
        let mut groups = object_mut(doc, "groups");
        let mut hit: Option<(String, usize)> = None;
        for (g, items) in groups.iter() {
            for (i, t) in items
                .as_array()
                .map_or(&[][..], Vec::as_slice)
                .iter()
                .enumerate()
            {
                if str_at(t, "name") == Some(to.as_str()) && from != to {
                    return Err(ApiError::status(
                        409,
                        format!("token {to} already exists in group {g}"),
                    ));
                }
                if str_at(t, "name") == Some(from.as_str()) {
                    hit = Some((g.to_string(), i));
                }
            }
        }
        let Some((g, i)) = hit else {
            return Err(ApiError::status(404, format!("Unknown token {from}")));
        };
        if let Some(Json::Array(items)) = groups.get_mut(g.as_str()) {
            if let Some(t) = items.get_mut(i) {
                set(t, "name", to.as_str());
            }
        }
        set(doc, "groups", Json::Object(groups));
        if let Some(Json::Array(near)) = doc.as_object_mut().and_then(|m| m.get_mut("near")) {
            for n in near.iter_mut() {
                for k in ["a", "b"] {
                    if str_at(n, k) == Some(from.as_str()) {
                        set(n, k, to.as_str());
                    }
                }
            }
        }
        Ok((format!("{g}: {from} -> {to}"), Side::default()))
    })?;
    Ok(obj! { "revision" => revision, "summary" => summary })
}

/// `POST /bindings`: patch semantics; `null` removes an entry.
pub fn bindings(
    st: &LiveState,
    p: &Project,
    user: &User,
    body: &Json,
    actor: &str,
) -> ApiResult<Json> {
    let b: BindingsBody = typed(body, "request body")?;
    let flow = p.flow()?;
    let patch = bodies::bindings(&b, &|id| flow.has_screen(id))?;
    let parts: Vec<BindingPart> = vec![
        (
            "screens",
            patch
                .screens
                .iter()
                .map(|(k, v)| Ok((k.as_str().to_owned(), v.as_ref().map(tree_of).transpose()?)))
                .collect::<ApiResult<_>>()?,
        ),
        (
            "elements",
            patch
                .elements
                .iter()
                .map(|(k, v)| Ok((k.as_str().to_owned(), v.as_ref().map(tree_of).transpose()?)))
                .collect::<ApiResult<_>>()?,
        ),
        (
            "assets",
            patch
                .assets
                .iter()
                .map(|(k, v)| Ok((k.clone(), v.as_ref().map(tree_of).transpose()?)))
                .collect::<ApiResult<_>>()?,
        ),
    ];
    let spec = WriteSpec {
        kind: "bindings",
        rel: "bindings/unreal.json".to_owned(),
        expected: Some(b.expected_revision.get()),
        actor,
        op: "bindings.update",
    };
    let empty = || {
        obj! { "format" => "turboux-bindings", "version" => 1u64, "adapter" => "unreal", "screens" => obj! {}, "elements" => obj! {}, "assets" => obj! {} }
    };
    let (revision, summary) = mutate(st, p, user, &spec, &empty, &mut |doc| {
        let mut changed = Vec::new();
        let mut total = 0;
        for (part, entries) in &parts {
            let mut map = object_mut(doc, part);
            for (k, v) in entries {
                match v {
                    None => {
                        map.remove(k);
                        changed.push(format!("{part}.{k} removed"));
                    }
                    Some(v) => {
                        map.insert(k.as_str().into(), v.clone());
                        changed.push(format!("{part}.{k}"));
                    }
                }
            }
            total += map.len();
            set(doc, part, Json::Object(map));
        }
        if total > validate::MAX_BINDINGS {
            return Err(ApiError::bad("Binding limit reached (20000)"));
        }
        Ok((short(&changed.join(", "), 1000), Side::default()))
    })?;
    Ok(obj! { "revision" => revision, "summary" => summary })
}

/// `POST /decisions`: set or remove lint decisions.
pub fn decisions(
    st: &LiveState,
    p: &Project,
    user: &User,
    body: &Json,
    actor: &str,
) -> ApiResult<Json> {
    let b: DecisionsBody = typed(body, "request body")?;
    let set_map = bodies::decisions(&b, actor, &now_iso())?;
    let entries: Vec<(String, Option<Json>, String)> = set_map
        .iter()
        .map(|(k, v)| {
            Ok((
                k.clone(),
                v.as_ref().map(tree_of).transpose()?,
                v.as_ref()
                    .map_or_else(|| "removed".to_owned(), |d| d.decision.as_str().to_owned()),
            ))
        })
        .collect::<ApiResult<_>>()?;
    let rel = format!("{}/decisions.json", p.manifest()?.rules_dir());
    let spec = WriteSpec {
        kind: "decisions",
        rel,
        expected: Some(b.expected_revision.get()),
        actor,
        op: "decisions.set",
    };
    let empty = || obj! { "version" => 1u64, "decisions" => obj! {} };
    let (revision, summary) = mutate(st, p, user, &spec, &empty, &mut |doc| {
        let mut map = object_mut(doc, "decisions");
        for (k, v, _) in &entries {
            match v {
                None => {
                    map.remove(k);
                }
                Some(v) => {
                    map.insert(k.as_str().into(), v.clone());
                }
            }
        }
        if map.len() > validate::MAX_DECISIONS {
            return Err(ApiError::bad("Decision limit reached (10000)"));
        }
        set(doc, "decisions", Json::Object(map));
        let text: Vec<String> = entries
            .iter()
            .map(|(k, _, d)| format!("{k}: {d}"))
            .collect();
        Ok((short(&text.join(", "), 1000), Side::default()))
    })?;
    Ok(obj! { "revision" => revision, "summary" => summary })
}

/// `POST /spec/<screen>`: the authored screen spec.
pub fn spec(
    st: &LiveState,
    p: &Project,
    user: &User,
    screen: &str,
    body: &Json,
    actor: &str,
) -> ApiResult<Json> {
    let screen = views::flow_screen(p, screen, "screen")?;
    let b: SpecBody = typed(body, "request body")?;
    let flow = p.flow()?;
    let own: HashSet<&str> = flow
        .screen_states(&screen)
        .iter()
        .map(String::as_str)
        .collect();
    let all: HashSet<&str> = flow.states.states.iter().map(|s| s.id.as_str()).collect();
    let state_ok = |s: &str| {
        own.contains(s) || (all.contains(s) && views::visible_in(st, p, s).contains(&screen))
    };
    let checked = bodies::spec(&b.spec, &state_ok, &screen)?;
    let data = tree_of(&checked.data)?;
    let intents = tree_of(&checked.intents)?;
    let focus = tree_of(&checked.focus)?;
    let summary_text = format!(
        "{screen}: {} data, {} intents",
        checked.data.len(),
        checked.intents.len()
    );
    let spec = WriteSpec {
        kind: "spec",
        rel: format!("screens/{screen}/screen.json"),
        expected: Some(b.expected_revision.get()),
        actor,
        op: "spec.save",
    };
    let empty = || views::spec_empty(&screen);
    let (revision, summary) = mutate(st, p, user, &spec, &empty, &mut |doc| {
        if let Json::Object(m) = doc {
            m.retain(|k, _| k.as_ref() == "version" || k.as_ref() == "screen");
        }
        set(doc, "version", 1u64);
        set(doc, "screen", screen.as_str());
        set(doc, "data", data.clone());
        set(doc, "intents", intents.clone());
        set(doc, "focus", focus.clone());
        set(doc, "dependencies", checked.dependencies.clone());
        set(doc, "reviewer", checked.reviewer.clone());
        Ok((summary_text.clone(), Side::default()))
    })?;
    Ok(obj! { "revision" => revision, "summary" => summary })
}

/// `POST /concepts`: the JSON part of a concept and its optional layers.
pub fn concepts(
    st: &LiveState,
    p: &Project,
    user: &User,
    body: &Json,
    actor: &str,
) -> ApiResult<Json> {
    let b: ConceptBody = typed(body, "request body")?;
    let flow = p.flow()?;
    let title = bodies::concept(&b, &|id| flow.has_screen(id), &|s| {
        flow.screen_states(s).to_vec()
    })?;
    let screen = b.screen.as_str().to_owned();
    let is_new = b.id.is_none();
    let cid = match &b.id {
        Some(id) => id.clone(),
        None => bodies::new_concept_id(&uuid::Uuid::new_v4().simple().to_string())?,
    };
    let expected = if is_new {
        Some(b.expected_revision.map_or(0, Revision::get))
    } else {
        Some(required_expected(body)?)
    };
    let layers_given = body.get("layers").is_some();
    let layers_tree = body.get("layers").cloned().unwrap_or(Json::Null);
    let dir = format!("concepts/{screen}/{}", cid.as_str());
    let layers_path = ProjectPath::new(&format!("{dir}/layers.json"))?;
    let author = if is_new {
        Some(
            validate::text_field(b.author.as_deref(), "author", 80, false)?
                .unwrap_or_else(|| actor.to_owned()),
        )
    } else {
        None
    };
    let state_given = body.get("state").is_some();
    let state = b.state.clone().flatten().map(|s| s.as_str().to_owned());
    let status = b.status.map(|s| s.as_str().to_owned());
    let cid_text = cid.as_str().to_owned();
    let spec = WriteSpec {
        kind: "concepts",
        rel: format!("{dir}/concept.json"),
        expected,
        actor,
        op: "concept.save",
    };
    let empty = || {
        obj! {
            "version" => 1u64, "id" => cid_text.as_str(), "screen" => screen.as_str(), "state" => Json::Null, "title" => "",
            "author" => actor, "date" => now_iso(), "image" => Json::Null, "layers" => Json::Null, "provenance" => "authored", "status" => "open",
        }
    };
    let (revision, summary) = mutate(st, p, user, &spec, &empty, &mut |doc| {
        if let Some(t) = &title {
            set(doc, "title", t.as_str());
        }
        if state_given {
            set(doc, "state", state.clone());
        }
        if let Some(s) = &status {
            set(doc, "status", s.as_str());
        }
        if let Some(a) = &author {
            set(doc, "author", a.as_str());
        }
        let mut side = Side::default();
        if layers_given {
            if layers_tree.is_null() {
                set(doc, "layers", Json::Null);
                side.remove.push(layers_path.clone());
            } else {
                set(doc, "layers", "layers.json");
                side.blobs.push((
                    layers_path.clone(),
                    crate::tree::text(&layers_tree).into_bytes(),
                ));
            }
        }
        let suffix = format!(
            "{}{}",
            if is_new { " created" } else { "" },
            status
                .as_ref()
                .map_or_else(String::new, |s| format!(" {s}"))
        );
        Ok((format!("{screen}/{cid_text}{suffix}"), side))
    })?;
    Ok(
        obj! { "revision" => revision, "summary" => summary, "id" => cid.as_str(), "screen" => b.screen.as_str() },
    )
}

/// `POST /presence`: `{ name, screen, state }`, kept in memory for 30 s.
pub fn presence(st: &LiveState, p: &Project, body: &Json) -> ApiResult<Json> {
    let b: PresenceBody = typed(body, "request body")?;
    let name = bodies::presence(&b)?;
    let list = st.pulse().set_presence(
        p.id.as_str(),
        name,
        b.screen.map(|s| s.as_str().to_owned()),
        b.state.map(|s| s.as_str().to_owned()),
    )?;
    st.hub().publish(
        p.id.as_str(),
        Event {
            name: "presence",
            data: obj! { "presence" => list.clone() },
        },
    );
    Ok(obj! { "presence" => list })
}

// ---------------------------------------------------------------------------------------------
// uploads

/// A staged upload: a temporary file inside the project work folder, its size, its first
/// bytes and its sha256.
#[derive(Debug)]
pub struct Staged {
    /// The temporary file (removed when the value drops, unless moved).
    pub path: PathBuf,
    /// Size in bytes.
    pub len: u64,
    /// First bytes (magic number check).
    pub head: Vec<u8>,
    /// sha256 in hex.
    pub sha256: String,
}

impl Drop for Staged {
    fn drop(&mut self) {
        // A moved file is gone already; a refused upload leaves nothing behind.
        let _ = std::fs::remove_file(&self.path);
    }
}

/// `PUT /concepts/<screen>/<concept>/image`: a PNG or JPEG picture.
pub fn concept_image(
    st: &LiveState,
    p: &Project,
    user: &User,
    screen: &str,
    cid: &str,
    staged: &Staged,
    content_type: Option<&str>,
    expected: Option<u64>,
    actor: &str,
) -> ApiResult<Json> {
    let screen = views::flow_screen(p, screen, "screen")?;
    let cid = ItemName::new(cid)
        .map_err(|_| ApiError::bad(format!("concept must match {}", ItemName::RULE)))?;
    let kind = bodies::image_upload(&staged.head, content_type)?;
    let dir = format!("concepts/{screen}/{}", cid.as_str());
    if !p.exists(&format!("{dir}/concept.json")) {
        return Err(ApiError::status(
            404,
            "Unknown concept: POST /concepts first",
        ));
    }
    let name = kind.file_name();
    let other = if name == "image.png" {
        "image.jpg"
    } else {
        "image.png"
    };
    let target = ProjectPath::new(&format!("{dir}/{name}"))?;
    let gone = ProjectPath::new(&format!("{dir}/{other}"))?;
    let len = staged.len;
    let spec = WriteSpec {
        kind: "concepts",
        rel: format!("{dir}/concept.json"),
        expected,
        actor,
        op: "concept.image",
    };
    let empty = || Json::Null;
    let (revision, summary) = mutate(st, p, user, &spec, &empty, &mut |doc| {
        if doc.is_null() {
            return Err(ApiError::status(404, "Unknown concept"));
        }
        set(doc, "image", name);
        let side = Side {
            blobs: Vec::new(),
            remove: vec![gone.clone()],
            moves: vec![(staged.path.clone(), target.clone())],
        };
        Ok((
            format!("{screen}/{}: {name} {len} bytes", cid.as_str()),
            side,
        ))
    })?;
    Ok(obj! { "revision" => revision, "summary" => summary })
}

/// `PUT /intake/<name>/page`: an untrusted HTML page, stored as bytes.
pub fn intake_page(
    st: &LiveState,
    p: &Project,
    user: &User,
    name: &str,
    staged: &Staged,
    expected: Option<u64>,
    actor: &str,
) -> ApiResult<Json> {
    let name = ItemName::new(name)
        .map_err(|_| ApiError::bad(format!("name must match {}", ItemName::RULE)))?;
    if staged.len == 0 {
        return Err(ApiError::bad("The page is empty"));
    }
    let dir = format!("intake/{}", name.as_str());
    let target = ProjectPath::new(&format!("{dir}/page.html"))?;
    let (len, sha) = (staged.len, staged.sha256.clone());
    let n = name.as_str().to_owned();
    let spec = WriteSpec {
        kind: "intake",
        rel: format!("{dir}/intake.json"),
        expected,
        actor,
        op: "intake.upload",
    };
    let empty = || obj! { "version" => 1u64, "name" => n.as_str() };
    let (revision, summary) = mutate(st, p, user, &spec, &empty, &mut |doc| {
        set(doc, "name", n.as_str());
        set(doc, "author", actor);
        set(doc, "date", now_iso());
        set(doc, "bytes", len);
        set(doc, "sha256", sha.as_str());
        let side = Side {
            blobs: Vec::new(),
            remove: Vec::new(),
            moves: vec![(staged.path.clone(), target.clone())],
        };
        Ok((
            format!("{n}: {len} bytes, sha256 {}", short(&sha, 12)),
            side,
        ))
    })?;
    Ok(obj! { "revision" => revision, "summary" => summary })
}
