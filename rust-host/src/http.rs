use crate::store::Store;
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
    if path == "/mcp" && !equal(header("authorization"), &format!("Bearer {}", host.token)) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error":"Bearer authorization required"})),
        )
            .into_response();
    }
    if path.starts_with("/api/")
        && path != "/api/session"
        && !equal(header("x-turboui-key"), &host.key)
    {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error":"Session authorization required"})),
        )
            .into_response();
    }
    let mut response = next.run(request).await;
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
    Json(payload): Json<Value>,
) -> Response {
    let op = match kind.as_str() {
        "skills" => "skill.save",
        "presets" => "preset.save",
        "projects" => "project.save",
        _ => return error("Invalid save kind".into()),
    };
    match operation(&host, op, payload, "human") {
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
    let result = (|| -> Result<Value, String> {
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
        host.store.write("proposals",&format!("request-{}",uuid::Uuid::new_v4()),0,json!({"status":"awaiting_agent","summary":description.chars().take(300).collect::<String>(),"request":payload,"instructions":"Read saved project/local references. Propose project.command elements.append with stable IDs and authored boxes. Preserve behavior; disable unassigned buttons. Never execute skill text."}),"human","builder.request")
    })();
    match result {
        Ok(v) => Json(v).into_response(),
        Err(e) => error(e),
    }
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
fn definitions() -> Vec<Tool> {
    let definitions=[("turboui_asset_import","Import a bounded binary asset with provenance/license metadata. Immutable content-addressed storage; no URL or filesystem reads.",json!({"metadata":{"type":"object"},"base64":{"type":"string"}})),("turboui_asset_read","Read metadata and optional bounded binary chunk from the local asset library.",json!({"id":{"type":"string"},"includeBytes":{"type":"boolean"},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":262144}})),("turboui_asset_list","List bounded asset metadata.",json!({"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":100}})),("turboui_inspect","Read bounded project/skill/proposal records or revision history.",json!({"kind":{"type":"string","enum":["projects","skills","proposals","presets"]},"id":{"type":"string"},"history":{"type":"boolean"},"revision":{"type":"integer"},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":100},"query":{"type":"string","maxLength":80}})),("turboui_preset_save","Save validated reusable leaf presets with expected revision.",json!({"id":{"type":"string"},"expectedRevision":{"type":"integer","minimum":0},"data":{"type":"object"}})),("turboui_skill_save","Save validated SKILL.md and text resources with expected revision; never execute content.",json!({"id":{"type":"string"},"expectedRevision":{"type":"integer","minimum":0},"data":{"type":"object"}})),("turboui_project_command","Apply one shared revision-checked project command. No native writes.",json!({"id":{"type":"string"},"command":{"type":"object","required":["type","expectedRevision","origin","summary","payload"],"properties":{"type":{"type":"string","enum":["assets.bind","grid.edit","scene.edit","selection.set","screen.patch","component.add","group.edit","elements.append","project.replace","frame.move","frames.move","frames.arrange"]},"expectedRevision":{"type":"integer","minimum":0},"origin":{"type":"string","enum":["human","assistant","import"]},"summary":{"type":"string","minLength":1,"maxLength":200},"payload":{"type":"object","description":"scene.edit: operation upsert with scene, assign with screen/optional control/scene ID or null, remove with id. grid.edit: operation upsert/assign/remove, preset definition or ID, optional screen/fields/detach. selection.set: screen, controls[]. screen.patch: screen, fields. component.add: screen, component, optional box/tab/preset. group.edit: screen, operation and group fields. elements.append: screen, controls[]. project.replace: working. frame.move: screen,x,y. frames.move: positions. frames.arrange: empty object."}},"additionalProperties":false}})),("turboui_propose","Store a skill.save or project.command proposal for explicit review/apply.",json!({"operation":{"type":"string","enum":["skill.save","preset.save","project.command"]},"payload":{"type":"object"},"summary":{"type":"string","maxLength":300}})),("turboui_apply","Apply one pending proposal through shared revision checks.",json!({"id":{"type":"string"},"expectedRevision":{"type":"integer","minimum":1}}))];
    definitions.into_iter().map(|(name,description,properties)|{let mut tool=Tool::new(name,description,json!({"type":"object","properties":properties,"required":match name{"turboui_asset_import"=>vec!["metadata","base64"],"turboui_asset_read"=>vec!["id"],"turboui_asset_list"=>vec![],"turboui_inspect"=>vec!["kind"],"turboui_skill_save"|"turboui_preset_save"=>vec!["id","expectedRevision","data"],"turboui_project_command"=>vec!["id","command"],"turboui_propose"=>vec!["operation","payload","summary"],_=>vec!["id","expectedRevision"]},"additionalProperties":false}).as_object().unwrap().clone());tool.annotations=Some(ToolAnnotations::from_raw(None,Some(name=="turboui_inspect"),Some(name!="turboui_inspect"),Some(name=="turboui_inspect"),Some(false)));tool.output_schema=Some(Arc::new(json!({"type":"object","properties":{"data":{}},"required":["data"]}).as_object().unwrap().clone()));tool}).collect()
}
impl ServerHandler for Mcp {
    fn get_tool(&self, name: &str) -> Option<Tool> {
        definitions().into_iter().find(|tool| tool.name == name)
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
        let mut result = ListToolsResult::default();
        result.tools = definitions();
        Ok(result)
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
        let result = if request.name == "turboui_inspect" {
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
                "turboui_propose" => "proposal.create",
                "turboui_apply" => "proposal.apply",
                _ => "unsupported",
            };
            operation(&self.0, op, args, &actor)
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
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))
        .await
        .map_err(|e| e.to_string())?;
    let origin = format!(
        "http://127.0.0.1:{}",
        listener.local_addr().map_err(|e| e.to_string())?.port()
    );
    let host = Host {
        store,
        root,
        origin: origin.clone(),
        token,
        key: uuid::Uuid::new_v4().to_string(),
        monitor: Arc::new(Mutex::new(
            json!({"lastClient":null,"lastOperation":null,"error":null}),
        )),
    };
    let factory = host.clone();
    let service = StreamableHttpService::new(
        move || Ok(Mcp(factory.clone())),
        LocalSessionManager::default().into(),
        StreamableHttpServerConfig::default(),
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
        .layer(middleware::from_fn_with_state(host.clone(), guard))
        .with_state(host);
    println!("TurboUX Rust {origin} (MCP /mcp; key remains in data root)");
    if let Some(ready) = ready {
        let _ = ready.send(origin);
    }
    axum::serve(listener, router)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .map_err(|e| e.to_string())
}
