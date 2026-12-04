use crate::store::Store;
use base64::{engine::general_purpose::STANDARD, Engine};
use axum::{
    extract::{Path, Query, Request, State},
    http::{header, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use rmcp::{
    model::*,
    service::RequestContext,
    transport::streamable_http_server::{
        session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
    },
    ErrorData, RoleServer, ServerHandler,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Instant,
};
#[derive(Clone)]
pub struct Host {
    pub store: Arc<Store>,
    root: PathBuf,
    origin: String,
    token: String,
    key: String,
    monitor: Arc<Mutex<Value>>,
    ui: Arc<Mutex<crate::ui_session::UiSessions>>,
    /// The live service (`turboux-live`): its router, jobs and MCP tools.
    pub live: turboux_live::LiveState,
}
/// Start options of the host beyond the folders and the port.
#[derive(Clone, Debug, Default)]
pub struct ServeOptions {
    /// Host name or address that clients use (`--host`); `None`: 127.0.0.1.
    pub host: Option<String>,
    /// Projects, demo and worker of the live service.
    pub live: crate::live::LiveOptions,
}
/// True for the paths of the live router: it checks the session key through its identity
/// provider, and it sets its own response headers (ranges and caching of the static files).
fn live_path(path: &str) -> bool {
    path == "/api/live" || path.starts_with("/api/live/") || path == "/live" || path.starts_with("/live/")
}
fn error(message: String) -> Response {
    let status = if message.contains("conflict") || message.contains("Stale revision") {
        StatusCode::CONFLICT
    } else {
        StatusCode::BAD_REQUEST
    };
    (status, Json(json!({"error":message}))).into_response()
}
fn equal(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |diff, (x, y)| diff | (x ^ y))
            == 0
}
async fn guard(State(host): State<Host>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
    };
    if header("host") != host.origin.trim_start_matches("http://")
        || (!header("origin").is_empty() && header("origin") != host.origin)
        || header("sec-fetch-site") == "cross-site"
    {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"Host/origin rejected"})),
        )
            .into_response();
    }
    let path = request.uri().path();
    let live = live_path(path);
    if path == "/mcp" && !equal(header("authorization"), &format!("Bearer {}", host.token)) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error":"Bearer authorization required"})),
        )
            .into_response();
    }
    if path.starts_with("/api/")
        && path != "/api/session"
        && !live
        && !equal(header("x-turboui-key"), &host.key)
    {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error":"Session authorization required"})),
        )
            .into_response();
    }
    let mut response = next.run(request).await;
    if live {
        return response;
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
        .headers_mut()
        .insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    response
}
async fn session(State(host): State<Host>) -> Json<Value> {
    Json(json!({"key":host.key}))
}
fn redact_monitor(value: &mut Value, secrets: &[&str]) {
    match value {
        Value::String(text) => {
            for secret in secrets.iter().filter(|secret| !secret.is_empty()) {
                *text = text.replace(secret, "[redacted]");
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|item| redact_monitor(item, secrets)),
        Value::Object(items) => items.values_mut().for_each(|item| redact_monitor(item, secrets)),
        _ => {}
    }
}
async fn monitor(State(host): State<Host>) -> Json<Value> {
    let mut state = host.monitor.lock().unwrap().clone();
    state["endpoint"] = json!(format!("{}/mcp", host.origin));
    state["transport"] = json!("Rust MCP Streamable HTTP");
    let list = host
        .store
        .page("proposals", 0, 100, "")
        .unwrap_or(json!({"items":[]}));
    let pending = list["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| {
            host.store
                .read("proposals", item["id"].as_str().unwrap_or(""), None)
                .ok()
                .flatten()
                .is_some_and(|v| v["data"]["status"] == "pending")
        })
        .count();
    state["pending"] = json!(pending);
    redact_monitor(&mut state, &[&host.key, &host.token]);
    Json(state)
}
async fn list(State(host): State<Host>, Path(kind): Path<String>) -> Response {
    match host.store.page(&kind, 0, 100, "") {
        Ok(page) => Json(page["items"].clone()).into_response(),
        Err(e) => error(e),
    }
}
async fn read(
    State(host): State<Host>,
    Path((kind, id)): Path<(String, String)>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if query.contains_key("history") {
        return match host.store.history(&kind, &id) {
            Ok(value) => Json(json!(value)).into_response(),
            Err(e) => error(e),
        };
    }
    if query.contains_key("head") {
        return match host.store.read(&kind,&id,None){Ok(Some(record))=>Json(json!({"id":record["id"],"revision":record["revision"],"updated":record["updated"]})).into_response(),Ok(None)=>Json(Value::Null).into_response(),Err(e)=>error(e)};
    }
    let revision = match query.get("revision") {
        Some(v) => match v.parse() {
            Ok(n) => Some(n),
            Err(_) => return error("Invalid revision".into()),
        },
        None => None,
    };
    match host.store.read(&kind, &id, revision) {
        Ok(value) => Json(json!(value)).into_response(),
        Err(e) => error(e),
    }
}
fn log_call(
    state: &mut Value,
    name: &str,
    actor: &str,
    elapsed: u128,
    error: Option<&String>,
    revision: Value,
) {
    let entry = json!({"operation":name,"client":actor,"elapsedMs":elapsed,"error":error,"revision":revision});
    if !state["calls"].is_array() {
        state["calls"] = json!([])
    }
    let calls = state["calls"].as_array_mut().unwrap();
    calls.push(entry);
    if calls.len() > 32 {
        calls.remove(0);
    }
}
fn operation(host: &Host, name: &str, payload: Value, actor: &str) -> Result<Value, String> {
    let start = Instant::now();
    let result = (|| {
        let id = payload["id"].as_str().unwrap_or("");
        match name {
            "asset.import" => host.store.asset_import(&payload),
            "asset.read" => host.store.asset_read(
                id,
                payload["includeBytes"] == true,
                payload["offset"].as_u64().unwrap_or(0) as usize,
                payload["limit"].as_u64().unwrap_or(262144) as usize,
            ),
            "asset.list" => host.store.asset_list(
                payload["offset"].as_u64().unwrap_or(0) as usize,
                payload["limit"].as_u64().unwrap_or(50) as usize,
            ),
            "preset.save" => host.store.save_preset(
                id,
                payload["expectedRevision"]
                    .as_u64()
                    .ok_or("Expected revision required")?,
                payload["data"].clone(),
                actor,
            ),
            "skill.save" => host.store.save_skill(
                id,
                payload["expectedRevision"]
                    .as_u64()
                    .ok_or("Expected revision required")?,
                payload["data"].clone(),
                actor,
            ),
            "project.save" => host.store.save_project(
                id,
                payload["expectedRevision"]
                    .as_u64()
                    .ok_or("Expected revision required")?,
                payload["data"].clone(),
                actor,
            ),
            "project.command" => host
                .store
                .command_project(id, payload["command"].clone(), actor),
            "proposal.create" => host.store.propose(payload, actor),
            "proposal.review" => host.store.review_proposal(
                id,
                payload["expectedRevision"]
                    .as_u64()
                    .ok_or("Expected proposal revision required")?,
                payload["decision"].as_str().unwrap_or(""),
                payload["payload"].clone(),
                actor,
            ),
            "proposal.apply" => host.store.apply_proposal(
                id,
                payload["expectedRevision"]
                    .as_u64()
                    .ok_or("Expected proposal revision required")?,
                actor,
            ),
            _ => Err("Unsupported operation".into()),
        }
    })();
    let mut state = host.monitor.lock().unwrap();
    state["lastOperation"] = json!(name);
    state["lastClient"] = json!(actor);
    state["elapsedMs"] = json!(start.elapsed().as_millis());
    state["error"] = json!(result.as_ref().err());
    state["resultRevision"] = result
        .as_ref()
        .map(|v| v["revision"].clone())
        .unwrap_or(Value::Null);
    let revision = state["resultRevision"].clone();
    log_call(
        &mut state,
        name,
        actor,
        start.elapsed().as_millis(),
        result.as_ref().err(),
        revision,
    );
    result
}
async fn save(
    State(host): State<Host>,
    Path(kind): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<Value>,
) -> Response {
    let op = match kind.as_str() {
        "skills" => "skill.save",
        "presets" => "preset.save",
        "projects" => "project.save",
        _ => return error("Invalid save kind".into()),
    };
    // The browser bridge can only lower its authority, never claim human review.
    let actor=if headers.get("X-TurboUX-Origin").and_then(|v|v.to_str().ok())==Some("assistant"){"MCP session"}else{"human"};
    match operation(&host, op, payload, actor) {
        Ok(value) => Json(value).into_response(),
        Err(e) => error(e),
    }
}
async fn command(State(host): State<Host>, Json(payload): Json<Value>) -> Response {
    match operation(&host, "project.command", payload, "human") {
        Ok(v) => Json(v).into_response(),
        Err(e) => error(e),
    }
}
async fn binary_asset(
    State(host): State<Host>,
    Path(action): Path<String>,
    Json(payload): Json<Value>,
) -> Response {
    match operation(&host, &format!("asset.{action}"), payload, "human") {
        Ok(v) => Json(v).into_response(),
        Err(e) => error(e),
    }
}
async fn bundle_export(State(host): State<Host>, Json(project): Json<Value>) -> Response {
    match tokio::task::spawn_blocking(move || host.store.bundle_export(&project)).await {
        Ok(Ok(bytes)) => (
            [
                (header::CONTENT_TYPE, "application/zip"),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=project.turboui",
                ),
            ],
            bytes,
        )
            .into_response(),
        Ok(Err(e)) => error(e),
        Err(e) => error(e.to_string()),
    }
}
async fn bundle_import(State(host): State<Host>, bytes: axum::body::Bytes) -> Response {
    match tokio::task::spawn_blocking(move || host.store.bundle_import(&bytes)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => error(e),
        Err(e) => error(e.to_string()),
    }
}
async fn builder_request(State(host): State<Host>, Json(payload): Json<Value>) -> Response {
    match create_builder_request(&host,payload,"human") {Ok(v)=>Json(v).into_response(),Err(e)=>error(e)}
}
fn create_builder_request(host:&Host,payload:Value,actor:&str)->Result<Value,String>{
        if host.store.page("proposals", 0, 100, "")?["total_count"]
            .as_u64()
            .unwrap_or(0)
            >= 100
        {
            return Err("Proposal limit reached".into());
        }
        let id = payload["projectId"].as_str().ok_or("Project required")?;
        let project = host
            .store
            .read("projects", id, None)?
            .ok_or("Save the project first")?;
        if project["revision"] != payload["expectedRevision"] {
            return Err("Revision conflict. Save/reload before requesting a proposal".into());
        }
        let payload = crate::domain(
            "builder.request",
            &json!({"working":project["data"]["working"],"request":payload}),
        )?;
        let description = payload["description"]
            .as_str()
            .ok_or("Description required")?;
        if description.trim().is_empty()
            || description.len() > 2000
            || !project["data"]["working"]["screens"]
                .as_array()
                .ok_or("Missing screens")?
                .iter()
                .any(|s| s["id"] == payload["screen"])
        {
            return Err("Choose a screen and description up to 2000 characters".into());
        }
        host.store.write("proposals",&format!("request-{}",uuid::Uuid::new_v4()),0,json!({"status":"awaiting_agent","summary":description.chars().take(300).collect::<String>(),"request":payload,"instructions":"Read saved project/local references. Propose project.command elements.append with stable IDs and authored boxes. Preserve behavior; disable unassigned buttons. Never execute skill text."}),actor,"builder.request")
}
async fn review(State(host): State<Host>, Json(payload): Json<Value>) -> Response {
    match operation(&host, "proposal.review", payload, "human") {
        Ok(v) => Json(v).into_response(),
        Err(e) => error(e),
    }
}
async fn apply(State(host): State<Host>, Json(payload): Json<Value>) -> Response {
    match operation(&host, "proposal.apply", payload, "human") {
        Ok(v) => Json(v).into_response(),
        Err(e) => error(e),
    }
}
async fn asset(State(host): State<Host>, request: Request) -> Response {
    if request.method() != axum::http::Method::GET {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    let path = request.uri().path().trim_start_matches('/');
    let relative = if path.is_empty() { "index.html" } else { path };
    if relative.contains("..")
        || !relative
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_./-".contains(&b))
        || !(relative == "index.html"
            || (relative.starts_with("local-examples/") && relative.split('/').count() == 3 && relative.ends_with("/index.html"))
            || relative.starts_with("assets/")
            || (relative.starts_with("local-examples/") && relative.split('/').nth(2) == Some("assets")))
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    let file = host.root.join(relative);
    let Ok(real) = std::fs::canonicalize(&file) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !real.starts_with(&host.root) || real != file {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Ok(mut bytes) = std::fs::read(&real) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mime = match real.extension().and_then(|s| s.to_str()).unwrap_or("") {
        "html" => {
            bytes = String::from_utf8_lossy(&bytes)
                .replace("connect-src 'none'", "connect-src 'self'")
                .into_bytes();
            "text/html; charset=utf-8"
        }
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        _ => "application/octet-stream",
    };
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CONTENT_SECURITY_POLICY, "frame-ancestors 'none'"),
        ],
        bytes,
    )
        .into_response()
}
#[derive(Clone)]
struct Mcp(Host);
fn command_catalog() -> Value { serde_json::from_str(include_str!("command-catalog.json")).expect("packaged command catalog") }
async fn tool_catalog()->Json<Value>{Json(json!(all_tools()))}
/// Every MCP tool of the host: its own tools, then the four tools of the live service.
fn all_tools() -> Vec<Tool> {
    let mut tools = definitions();
    tools.extend(turboux_live::mcp::tool_definitions());
    tools
}
/// The MCP client acts with every role of the local session, as the key holder does.
fn mcp_user() -> turboux_live::User {
    use turboux_live::Role;
    turboux_live::User { id: "mcp".into(), name: turboux_live::mcp::MCP_ACTOR.into(), roles: vec![Role::Viewer, Role::Commenter, Role::Editor, Role::Owner] }
}
fn session_catalog()->Value{serde_json::from_str(include_str!("session-catalog.json")).expect("packaged session catalog")}
async fn ui_sync(State(host):State<Host>,Json(payload):Json<Value>)->Response{match host.ui.lock().unwrap().sync(&payload){Ok(v)=>Json(v).into_response(),Err(e)=>error(e)}}
fn definitions() -> Vec<Tool> {
    let session_names:Vec<Value>=session_catalog().as_array().unwrap().iter().map(|c|c["name"].clone()).collect();
    let command_names: Vec<Value> = command_catalog().as_array().unwrap().iter().map(|c|c["name"].clone()).collect();
    let definitions=[("turboux_session_inspect","Discover connected browser sessions, their separate view revision, named UI action schemas, and queued action results. No project mutation.",json!({"session":{"type":"string"},"request":{"type":"string"}})),("turboux_session_command","Queue one named live UI action at the inspected session revision. No arbitrary selectors or scripts. Inspect the returned request for applied/refused status; queued is not completion. Closing a tab requires an explicit save/discard/cancel decision.",json!({"session":{"type":"string"},"expectedRevision":{"type":"integer","minimum":0},"command":{"type":"object","required":["type","payload"],"properties":{"type":{"type":"string","enum":session_names},"payload":{"type":"object"}},"additionalProperties":false}})),("turboux_builder_request","Save a local element request for an external agent. Same saved-project revision and context validation as Factory / Build with agent; no generation is started.",json!({"projectId":{"type":"string"},"screen":{"type":"string"},"expectedRevision":{"type":"integer","minimum":0},"description":{"type":"string","minLength":1,"maxLength":2000},"referenceScreens":{"type":"array","items":{"type":"string"}},"componentIds":{"type":"array","items":{"type":"string"}}})),("turboux_proposal_review","Reject or revise an existing proposal with revision protection. Same review operation as the element proposal dialog; apply separately.",json!({"id":{"type":"string"},"expectedRevision":{"type":"integer","minimum":1},"decision":{"type":"string","enum":["reject","revise"]},"payload":{"type":"object"}})),("turboux_bundle_export","Export a verified portable project archive in bounded base64 chunks. Uses the same dependency checks as Export / Portable project.",json!({"project":{"type":"object"},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":262144}})),("turboux_bundle_import","Verify and import a portable archive into shared asset storage; returns an unsaved project. Call project_save separately to persist it.",json!({"base64":{"type":"string","maxLength":89478488}})),("turboui_project_save","Create/import or save a validated project snapshot with baseline and revision protection. Human approval claims cannot be forged.",json!({"id":{"type":"string"},"expectedRevision":{"type":"integer","minimum":0},"data":{"type":"object"}})),("turboux_command_catalog","Discover project commands by UI path or name, including payload schemas and read-only semantics.",json!({"query":{"type":"string","maxLength":100}})),("turboui_asset_import","Import a bounded binary asset with provenance/license metadata. Immutable content-addressed storage; no URL or filesystem reads.",json!({"metadata":{"type":"object"},"base64":{"type":"string"}})),("turboui_asset_read","Read metadata and optional bounded binary chunk from the local asset library.",json!({"id":{"type":"string"},"includeBytes":{"type":"boolean"},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":262144}})),("turboui_asset_list","List bounded asset metadata.",json!({"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":100}})),("turboui_inspect","Read bounded project/skill/proposal records or revision history.",json!({"kind":{"type":"string","enum":["projects","skills","proposals","presets"]},"id":{"type":"string"},"history":{"type":"boolean"},"revision":{"type":"integer"},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":100},"query":{"type":"string","maxLength":80}})),("turboui_preset_save","Save validated reusable leaf presets with expected revision.",json!({"id":{"type":"string"},"expectedRevision":{"type":"integer","minimum":0},"data":{"type":"object"}})),("turboui_skill_save","Save validated SKILL.md and text resources with expected revision; never execute content.",json!({"id":{"type":"string"},"expectedRevision":{"type":"integer","minimum":0},"data":{"type":"object"}})),("turboui_project_command","Apply one shared revision-checked project command. Discover payloads using turboux_command_catalog. MCP origin is assistant; no native writes.",json!({"id":{"type":"string"},"command":{"type":"object","required":["type","expectedRevision","origin","summary","payload"],"properties":{"type":{"type":"string","enum":command_names},"expectedRevision":{"type":"integer","minimum":0},"origin":{"type":"string","enum":["human","assistant","import"]},"summary":{"type":"string","minLength":1,"maxLength":200},"payload":{"type":"object","description":"scene.edit: operation upsert with scene, assign with screen/optional control/scene ID or null, remove with id. grid.edit: operation upsert/assign/remove, preset definition or ID, optional screen/fields/detach. selection.set: screen, controls[]. screen.patch: screen, fields. component.add: screen, component, optional box/tab/preset. group.edit: screen, operation and group fields. elements.append: screen, controls[]. project.replace: working. frame.move: screen,x,y. frames.move: positions. frames.arrange: empty object."}},"additionalProperties":false}})),("turboui_propose","Store a skill.save or project.command proposal for explicit review/apply.",json!({"operation":{"type":"string","enum":["skill.save","preset.save","project.command"]},"payload":{"type":"object"},"summary":{"type":"string","maxLength":300}})),("turboui_apply","Apply one pending proposal through shared revision checks.",json!({"id":{"type":"string"},"expectedRevision":{"type":"integer","minimum":1}}))];
    definitions.into_iter().map(|(name,description,properties)|{let mut tool=Tool::new(name,description,json!({"type":"object","properties":properties,"required":match name{"turboux_session_inspect"=>vec![],"turboux_session_command"=>vec!["session","expectedRevision","command"],"turboux_builder_request"=>vec!["projectId","screen","expectedRevision","description"],"turboux_proposal_review"=>vec!["id","expectedRevision","decision"],"turboux_bundle_export"=>vec!["project"],"turboux_bundle_import"=>vec!["base64"],"turboui_asset_import"=>vec!["metadata","base64"],"turboui_asset_read"=>vec!["id"],"turboui_asset_list"|"turboux_command_catalog"=>vec![],"turboui_inspect"=>vec!["kind"],"turboui_skill_save"|"turboui_preset_save"|"turboui_project_save"=>vec!["id","expectedRevision","data"],"turboui_project_command"=>vec!["id","command"],"turboui_propose"=>vec!["operation","payload","summary"],_=>vec!["id","expectedRevision"]},"additionalProperties":false}).as_object().unwrap().clone());tool.annotations=Some(ToolAnnotations::from_raw(None,Some(matches!(name,"turboui_inspect"|"turboux_command_catalog"|"turboux_session_inspect")),Some(!matches!(name,"turboui_inspect"|"turboux_command_catalog"|"turboux_session_inspect")),Some(matches!(name,"turboui_inspect"|"turboux_command_catalog"|"turboux_session_inspect")),Some(false)));tool.output_schema=Some(Arc::new(json!({"type":"object","properties":{"data":{}},"required":["data"]}).as_object().unwrap().clone()));tool}).collect()
}
impl ServerHandler for Mcp {
    fn get_tool(&self, name: &str) -> Option<Tool> {
        all_tools().into_iter().find(|tool| tool.name == name)
    }
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("turboui-rust-mcp", "0.1.0"))
    }
    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult {
            tools: all_tools(),
            ..ListToolsResult::default()
        })
    }
    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let actor = context
            .peer
            .peer_info()
            .map(|info| info.client_info.name.clone())
            .unwrap_or_else(|| "MCP client".into());
        let started = Instant::now();
        let args = Value::Object(request.arguments.unwrap_or_default());
        if let Some(reply) = turboux_live::mcp::call_tool(&self.0.live, &mcp_user(), &request.name, args.clone()).await {
            let mut monitor = self.0.monitor.lock().unwrap();
            monitor["lastClient"] = json!(actor);
            monitor["lastOperation"] = json!(request.name);
            monitor["elapsedMs"] = json!(started.elapsed().as_millis());
            monitor["error"] = Value::Null;
            return Ok(reply.into());
        }
        let result = if request.name == "turboux_session_inspect" {
            self.0.ui.lock().unwrap().inspect(&args,session_catalog())
        } else if request.name == "turboux_session_command" {
            self.0.ui.lock().unwrap().queue(&args,&session_catalog())
        } else if request.name == "turboux_command_catalog" {
            let query=args["query"].as_str().unwrap_or("").to_lowercase();
            if query.len()>100 { Err("Catalog query exceeds 100 characters".into()) } else {
                Ok(json!(command_catalog().as_array().unwrap().iter().filter(|c|format!("{} {} {}",c["name"],c["ui"],c["description"]).to_lowercase().contains(&query)).cloned().collect::<Vec<Value>>()))
            }
        } else if request.name == "turboux_builder_request" {
            create_builder_request(&self.0,args,"MCP client")
        } else if request.name == "turboux_bundle_export" {
            let offset=args["offset"].as_u64().unwrap_or(0) as usize;
            let limit=args["limit"].as_u64().unwrap_or(262144) as usize;
            if limit==0 || limit>262144 {Err("Chunk limit must be 1–262144 bytes".into())} else {
                self.0.store.bundle_export(&args["project"]).and_then(|bytes|{
                    if offset>bytes.len(){return Err("Offset exceeds archive size".into());}
                    let end=(offset+limit).min(bytes.len());Ok(json!({"base64":STANDARD.encode(&bytes[offset..end]),"offset":offset,"totalBytes":bytes.len(),"nextOffset":if end<bytes.len(){Some(end)}else{None}}))
                })
            }
        } else if request.name == "turboux_bundle_import" {
            let encoded=args["base64"].as_str().unwrap_or("");
            if encoded.len()>64*1024*1024*4/3+4 {Err("Bundle exceeds 64 MiB".into())}else{
                STANDARD.decode(encoded).map_err(|_|"Invalid base64".to_string()).and_then(|bytes|self.0.store.bundle_import(&bytes))
            }
        } else if request.name == "turboui_inspect" {
            let kind = args["kind"].as_str().unwrap_or("");
            if let Some(id) = args["id"].as_str() {
                if args["history"] == true {
                    self.0.store.history(kind, id).map(|v| json!(v))
                } else {
                    self.0
                        .store
                        .read(kind, id, args["revision"].as_u64())
                        .map(|v| json!(v))
                }
            } else {
                self.0.store.page(
                    kind,
                    args["offset"].as_u64().unwrap_or(0) as usize,
                    args["limit"].as_u64().unwrap_or(25) as usize,
                    args["query"].as_str().unwrap_or(""),
                )
            }
        } else {
            let op = match request.name.as_ref() {
                "turboui_asset_import" => "asset.import",
                "turboui_asset_read" => "asset.read",
                "turboui_asset_list" => "asset.list",
                "turboui_skill_save" => "skill.save",
                "turboui_preset_save" => "preset.save",
                "turboui_project_command" => "project.command",
                "turboui_project_save" => "project.save",
                "turboui_propose" => "proposal.create",
                "turboux_proposal_review" => "proposal.review",
                "turboui_apply" => "proposal.apply",
                _ => "unsupported",
            };
            operation(&self.0, op, args, "MCP client")
        };
        {
            let mut monitor = self.0.monitor.lock().unwrap();
            monitor["lastClient"] = json!(actor);
            monitor["lastOperation"] = json!(request.name);
            monitor["elapsedMs"] = json!(started.elapsed().as_millis());
            monitor["error"] = json!(result.as_ref().err());
            if request.name.as_ref() == "turboui_inspect" {
                let revision = result
                    .as_ref()
                    .map(|v| v["revision"].clone())
                    .unwrap_or(Value::Null);
                log_call(
                    &mut monitor,
                    "turboui_inspect",
                    &actor,
                    started.elapsed().as_millis(),
                    result.as_ref().err(),
                    revision,
                );
            }
        }
        Ok(match result {
            Ok(value) => CallToolResult::structured(json!({"data":value})),
            Err(e) => CallToolResult::error(vec![ContentBlock::text(e)]),
        }
        .into())
    }
}
pub async fn serve(root: PathBuf, data_root: PathBuf, port: u16) -> Result<(), String> {
    serve_ready(root, data_root, port, None).await
}
pub async fn serve_ready(
    root: PathBuf,
    data_root: PathBuf,
    port: u16,
    ready: Option<std::sync::mpsc::Sender<String>>,
) -> Result<(), String> {
    serve_with(root, data_root, port, ServeOptions::default(), ready).await
}
/// The bind address of a host name: a loopback name binds the loopback address. A wildcard
/// address cannot pass the Host check, so it is refused.
async fn bind_address(host: Option<&str>, port: u16) -> Result<std::net::SocketAddr, String> {
    let Some(host) = host else {
        return Ok((std::net::Ipv4Addr::LOCALHOST, port).into());
    };
    if ["0.0.0.0", "::", "", "[::]"].contains(&host) {
        return Err("--host needs the name or address that clients use; a wildcard address cannot pass the Host check".into());
    }
    let name = if host == "localhost" { "127.0.0.1" } else { host.trim_start_matches('[').trim_end_matches(']') };
    tokio::net::lookup_host((name, port))
        .await
        .map_err(|e| format!("{host}: {e}"))?
        .next()
        .ok_or_else(|| format!("{host}: no address"))
}
/// Serves the host: the application files, its API and MCP tools, and the live service.
/// Stops on Ctrl+C: the live jobs and event streams stop first (at most 5 s), then requests
/// in flight finish.
pub async fn serve_with(
    root: PathBuf,
    data_root: PathBuf,
    port: u16,
    options: ServeOptions,
    ready: Option<std::sync::mpsc::Sender<String>>,
) -> Result<(), String> {
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let store = Arc::new(Store::open(&data_root)?);
    if store.read("skills", "turboui-workflow", None)?.is_none() {
        let source = root.join("skills/turboui-workflow");
        if source.exists() {
            let mut resources = serde_json::Map::new();
            for entry in std::fs::read_dir(source.join("references")).map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                if entry.file_type().map_err(|e| e.to_string())?.is_file() {
                    resources.insert(
                        format!("references/{}", entry.file_name().to_string_lossy()),
                        json!(std::fs::read_to_string(entry.path()).map_err(|e| e.to_string())?),
                    );
                }
            }
            let markdown = std::fs::read_to_string(source.join("SKILL.md"))
                .map_err(|e| e.to_string())?
                .replace("\r\n", "\n");
            store.save_skill("turboui-workflow",0,json!({"id":"turboui-workflow","title":"TurboUI workflow","description":"Author and review reusable game-menu workflows.","license":"Project-authored, private use; no third-party skill license inferred.","provenance":"Authored TurboUI foundation workflow; editable local seed.","markdown":markdown,"resources":resources}),"seed")?;
        }
    }
    let key_path = data_root.join("access.key");
    let token = if key_path.exists() {
        if std::fs::symlink_metadata(&key_path)
            .map_err(|e| e.to_string())?
            .file_type()
            .is_symlink()
        {
            return Err("Key symlink refused".into());
        }
        std::fs::read_to_string(&key_path).map_err(|e| e.to_string())?
    } else {
        let value = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        std::fs::write(&key_path, &value).map_err(|e| e.to_string())?;
        value
    };
    let address = bind_address(options.host.as_deref(), port).await?;
    let listener = tokio::net::TcpListener::bind(address)
        .await
        .map_err(|e| e.to_string())?;
    let bound = listener.local_addr().map_err(|e| e.to_string())?.port();
    let host_text = match options.host.as_deref() {
        None => "127.0.0.1".to_owned(),
        Some(h) if h.contains(':') && !h.starts_with('[') => format!("[{h}]"),
        Some(h) => h.to_owned(),
    };
    let origin = format!("http://{host_text}:{bound}");
    let key = uuid::Uuid::new_v4().to_string();
    let live = crate::live::build(&root, &data_root, store.clone(), &key, &options.live)?;
    let host = Host {
        live: live.clone(),
        store,
        root,
        origin: origin.clone(),
        token,
        key,
        monitor: Arc::new(Mutex::new(
            json!({"lastClient":null,"lastOperation":null,"error":null}),
        )),
        ui: Arc::new(Mutex::new(crate::ui_session::UiSessions::default())),
    };
    let factory = host.clone();
    let mut mcp_config = StreamableHttpServerConfig::default();
    // The MCP transport checks the Host header itself: it must accept the origin of the host.
    mcp_config.allowed_hosts = vec![format!("{host_text}:{bound}"), host_text.clone()];
    let service = StreamableHttpService::new(
        move || Ok(Mcp(factory.clone())),
        LocalSessionManager::default().into(),
        mcp_config,
    );
    let router = Router::new()
        .nest_service("/mcp", service)
        .route(
            "/api/binary/{action}",
            post(binary_asset).layer(axum::extract::DefaultBodyLimit::max(24 * 1024 * 1024)),
        )
        .route("/api/bundle/export", post(bundle_export))
        .route(
            "/api/bundle/import",
            post(bundle_import).layer(axum::extract::DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route("/api/session", get(session))
        .route("/api/monitor", get(monitor))
        .route("/api/tool-catalog", get(tool_catalog))
        .route("/api/ui/sync", post(ui_sync).layer(axum::extract::DefaultBodyLimit::max(32*1024*1024)))
        .route("/api/{kind}", get(list))
        .route("/api/{kind}/{id}", get(read))
        .route("/api/{kind}/save", post(save))
        .route("/api/projects/command", post(command))
        .route("/api/proposals/apply", post(apply))
        .route("/api/proposals/review", post(review))
        .route("/api/builder/request", post(builder_request))
        .fallback(asset)
        .layer(tower_http::limit::RequestBodyLimitLayer::new(
            64 * 1024 * 1024,
        ))
        .with_state(host.clone())
        // The live routes have their own body limits per route; the asset fallback stays last.
        .merge(turboux_live::router(live.clone()))
        .layer(middleware::from_fn_with_state(host, guard));
    let projects = live.project_ids();
    if !projects.is_empty() {
        println!("Live projects: {}", projects.join(", "));
    }
    println!("TurboUX Rust {origin} (MCP /mcp; key remains in data root)");
    if let Some(ready) = ready {
        let _ = ready.send(origin);
    }
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            let _ = tokio::signal::ctrl_c().await;
            // Event streams end and jobs stop first, so the graceful stop does not wait for them.
            live.shutdown(std::time::Duration::from_secs(5)).await;
        })
        .await
        .map_err(|e| e.to_string())
}
