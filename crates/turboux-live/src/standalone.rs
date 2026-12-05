//! The standalone server of the `turboux-live` binary: the live router with the minimal host
//! around it, so the service runs alone for tests and for the acceptance against the
//! reference suites.
//!
//! The host part is small on purpose and follows `rust-host` (bind, Host and Origin checks,
//! the session key, the MCP endpoint with a bearer token, the application files). It adds a
//! minimal project store ([`MiniStore`]) for the saved canvas positions, which the canvas route
//! reads. The real host keeps its own store and mounts [`crate::router`] (see the report of the
//! branch for the exact change).

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
};
use rmcp::service::RequestContext;
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use rmcp::{ErrorData, RoleServer, ServerHandler};
use serde_json::json;
use turboux_core::json::{self, Json};

use crate::error::{json_response, ApiError, ApiResult};
use crate::identity::{IdentityProvider, LocalKey, Role, User};
use crate::jobs::{ToolRunner, WorkerProcess};
use crate::oidc::config::{AuthMode, OidcConfig};
use crate::oidc::{self, Oidc};
use crate::security::{constant_time_eq, HostPolicy};
use crate::state::{CanvasStore, LiveConfig, LiveState, SavedProject};
use crate::{obj, tree};

/// Command line of the binary.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Args {
    /// Project folders (`--project`, repeatable), absolute.
    pub projects: Vec<PathBuf>,
    /// Port (`--port`, default 4431; 0 picks a free port).
    pub port: u16,
    /// Host name or address (`--host`, default `127.0.0.1`).
    pub host: String,
    /// Folder of the application files (`--app-root`).
    pub app_root: Option<PathBuf>,
    /// Worker command line (`--worker "node tux/bin/tux.mjs"`).
    pub worker: Option<String>,
    /// Data folder: the MCP token file and the saved canvas projects (`--data-root`).
    pub data_root: Option<PathBuf>,
    /// MCP bearer token (`--token`; default: read or made in the data folder).
    pub token: Option<String>,
    /// Stop when the standard input closes (`--stop-on-stdin-eof`): a parent process stops the
    /// server cleanly by closing the pipe.
    pub stop_on_stdin_eof: bool,
    /// Print the parsed arguments as JSON and exit (`--dry-run`).
    pub dry_run: bool,
    /// Accepted for the command line of the reference (`--no-demo`): this binary never adds a
    /// demo project.
    pub no_demo: bool,
    /// Options given on the command line, for `--dry-run`.
    pub given: Vec<&'static str>,
    /// Authentication mode (`--auth local|oidc`; default: `TURBOUX_AUTH`, else `local`).
    pub auth: Option<String>,
    /// External origin of a hosted service (`--public-url`; default: `TURBOUX_PUBLIC_URL`).
    pub public_url: Option<String>,
    /// Proxy hops trusted for `X-Forwarded-For` (`--trust-proxy`; default:
    /// `TURBOUX_TRUST_PROXY`, else 0).
    pub trust_proxy: Option<String>,
}

/// Default port of the binary (the port range of this service is 4431 to 4439).
pub const DEFAULT_PORT: u16 = 4431;

/// Parses the command line (`--flag value` or `--flag=value`). Fails with a plain message.
pub fn parse_args(argv: &[String], cwd: &Path) -> Result<Args, String> {
    let mut a = Args {
        port: DEFAULT_PORT,
        host: "127.0.0.1".to_owned(),
        ..Args::default()
    };
    let abs = |v: &str| {
        let p = PathBuf::from(v);
        if p.is_absolute() {
            p
        } else {
            cwd.join(p)
        }
    };
    let mut i = 0;
    while let Some(arg) = argv.get(i) {
        i += 1;
        match arg.as_str() {
            "--stop-on-stdin-eof" => {
                a.stop_on_stdin_eof = true;
                continue;
            }
            "--dry-run" => {
                a.dry_run = true;
                continue;
            }
            "--no-demo" => {
                a.no_demo = true;
                a.given.push("noDemo");
                continue;
            }
            _ => {}
        }
        let (flag, inline) = match arg.split_once('=') {
            Some((f, v)) => (f, Some(v.to_owned())),
            None => (arg.as_str(), None),
        };
        let value = if let Some(v) = inline {
            v
        } else {
            let v = argv
                .get(i)
                .cloned()
                .ok_or_else(|| format!("{flag} needs a value"))?;
            i += 1;
            v
        };
        match flag {
            "--project" => {
                a.projects.push(abs(&value));
                a.given.push("projects");
            }
            "--port" => {
                a.port = value.parse().map_err(|_| "--port must be 0..65535".to_owned())?;
                a.given.push("port");
            }
            "--host" => {
                a.host = value;
                a.given.push("host");
            }
            "--app-root" => a.app_root = Some(abs(&value)),
            "--worker" => a.worker = Some(value),
            "--data-root" => a.data_root = Some(abs(&value)),
            "--token" => a.token = Some(value),
            "--auth" => a.auth = Some(value),
            "--public-url" => a.public_url = Some(value),
            "--trust-proxy" => a.trust_proxy = Some(value),
            other => {
                return Err(format!(
                    "Unknown argument {other} (use --project, --port, --host, --app-root, --worker, --data-root, --token, --auth, --public-url, --trust-proxy, --stop-on-stdin-eof)"
                ))
            }
        }
    }
    Ok(a)
}

/// The options given on the command line as JSON (for `--dry-run`), in the shape of
/// `parseCli` of the reference: `{ projects?, port?, host?, noDemo? }`.
pub fn args_json(a: &Args) -> serde_json::Value {
    let mut m = serde_json::Map::new();
    if a.given.contains(&"projects") {
        m.insert(
            "projects".into(),
            json!(a
                .projects
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect::<Vec<_>>()),
        );
    }
    if a.given.contains(&"port") {
        m.insert("port".into(), json!(a.port));
    }
    if a.given.contains(&"host") {
        m.insert("host".into(), json!(a.host));
    }
    if a.no_demo {
        m.insert("noDemo".into(), json!(true));
    }
    serde_json::Value::Object(m)
}

/// The saved canvas projects of the standalone server: one JSON file per project in
/// `<data>/projects/`, with a revision. Bounded records (2 MiB).
#[derive(Debug)]
pub struct MiniStore {
    dir: PathBuf,
    lock: Mutex<()>,
}

/// Largest saved record.
pub const MAX_RECORD: usize = 2 * 1024 * 1024;

impl MiniStore {
    /// A store in `<data>/projects/`.
    pub fn new(data: &Path) -> Self {
        MiniStore {
            dir: data.join("projects"),
            lock: Mutex::new(()),
        }
    }

    fn file(&self, id: &str) -> Result<PathBuf, String> {
        turboux_core::ids::ProjectId::new(id).map_err(|e| e.to_string())?;
        Ok(self.dir.join(format!("{id}.json")))
    }

    fn read_record(&self, id: &str) -> Result<Option<Json>, String> {
        let file = self.file(id)?;
        match std::fs::read(&file) {
            Ok(b) => json::parse(&b, MAX_RECORD + 1024, "project record")
                .map(Some)
                .map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    /// Saves a record with a revision check (409 on a stale revision).
    pub fn save(&self, id: &str, expected: u64, data: Json, actor: &str) -> ApiResult<Json> {
        let _g = crate::state::lock(&self.lock);
        let current = self.read_record(id).map_err(|e| ApiError::status(400, e))?;
        let rev = current
            .as_ref()
            .and_then(|r| r.get("revision"))
            .and_then(Json::as_u64)
            .unwrap_or(0);
        if rev != expected {
            return Err(ApiError::status(409, format!("Revision conflict: the project is at revision {rev}, the request expected {expected}. Reload and try again.")));
        }
        if !matches!(data, Json::Object(_)) {
            return Err(ApiError::bad("data must be an object"));
        }
        let record = obj! { "id" => id, "revision" => rev + 1, "updated" => turboux_core::validate::now_iso(), "actor" => actor, "data" => data };
        let text = tree::text(&record);
        if text.len() > MAX_RECORD {
            return Err(ApiError::status(413, "The project record exceeds 2 MiB"));
        }
        std::fs::create_dir_all(&self.dir).map_err(|e| ApiError::status(500, e.to_string()))?;
        let file = self.file(id).map_err(ApiError::bad)?;
        let temp = file.with_extension(format!("tmp-{}", uuid::Uuid::new_v4().simple()));
        std::fs::write(&temp, text.as_bytes()).map_err(|e| ApiError::status(500, e.to_string()))?;
        std::fs::rename(&temp, &file).map_err(|e| {
            let _ = std::fs::remove_file(&temp);
            ApiError::status(500, e.to_string())
        })?;
        Ok(record)
    }

    /// A record, or `null`.
    pub fn read(&self, id: &str) -> ApiResult<Json> {
        Ok(self
            .read_record(id)
            .map_err(ApiError::bad)?
            .unwrap_or(Json::Null))
    }

    /// Summaries of the saved records.
    pub fn list(&self) -> Json {
        let mut out = Vec::new();
        let mut names: Vec<String> = std::fs::read_dir(&self.dir)
            .map(|r| {
                r.filter_map(|e| e.ok()?.file_name().into_string().ok())
                    .collect()
            })
            .unwrap_or_default();
        names.sort();
        for n in names.iter().take(500) {
            let Some(id) = n.strip_suffix(".json") else {
                continue;
            };
            if let Ok(Some(r)) = self.read_record(id) {
                out.push(obj! { "id" => id, "revision" => r.get("revision").cloned(), "updated" => r.get("updated").cloned() });
            }
        }
        Json::Array(out)
    }
}

impl CanvasStore for MiniStore {
    fn read(&self, project: &str) -> Result<Option<SavedProject>, String> {
        Ok(self.read_record(project)?.map(|r| SavedProject {
            revision: r.get("revision").and_then(Json::as_u64).unwrap_or(0),
            data: r.get("data").cloned().unwrap_or(Json::Null),
        }))
    }
}

/// State of the host part.
#[derive(Clone)]
struct Host {
    live: LiveState,
    store: Arc<MiniStore>,
    key: Arc<LocalKey>,
    identity: Arc<dyn IdentityProvider>,
    oidc: Option<Arc<Oidc>>,
    token: Arc<String>,
    policy: Arc<HostPolicy>,
    app_root: Option<Arc<PathBuf>>,
    origin: Arc<String>,
}

async fn guard(State(h): State<Host>, request: Request, next: Next) -> Response {
    // Probes of a container platform reach the pod address, not the public host name. These
    // two routes give no data.
    let probe =
        h.oidc.is_some() && [oidc::HEALTH_PATH, oidc::READY_PATH].contains(&request.uri().path());
    if !probe && !h.policy.allows(request.headers()) {
        return json_response(
            StatusCode::FORBIDDEN,
            &obj! { "error" => "Host/origin rejected", "code" => "forbidden" },
        );
    }
    // A hosted service has no MCP endpoint (and no MCP token): the gate answers there.
    let mcp = request.uri().path() == "/mcp" || request.uri().path().starts_with("/mcp/");
    if h.oidc.is_none() && mcp {
        let auth = request
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        let want = format!("Bearer {}", h.token);
        if !constant_time_eq(auth.as_bytes(), want.as_bytes()) {
            return json_response(
                StatusCode::UNAUTHORIZED,
                &obj! { "error" => "Bearer authorization required", "code" => "unauthorized" },
            );
        }
    }
    next.run(request).await
}

async fn session(State(h): State<Host>) -> Response {
    json_response(StatusCode::OK, &obj! { "key" => h.key.key() })
}

fn session_user(h: &Host, request: &Request) -> Option<User> {
    crate::identity::request_user(h.identity.as_ref(), request.headers(), request.extensions())
}

async fn projects_save(State(h): State<Host>, request: Request) -> Response {
    let Some(user) = session_user(&h, &request) else {
        return ApiError::Unauthorized.into_response();
    };
    if let Err(e) = user.require(Role::Editor) {
        return e.into_response();
    }
    // A hosted session names the actor; the local application keeps the reference text.
    let actor = if h.identity.trusts_client_names() {
        "human".to_owned()
    } else {
        user.name.clone()
    };
    let bytes = match crate::security::read_body(request.into_body(), None, MAX_RECORD).await {
        Ok(b) => b,
        Err(e) => return e.into_response(),
    };
    let store = h.store.clone();
    let r = crate::http::blocking(move || {
        let body = crate::http::parse_object(&bytes, MAX_RECORD)?;
        let id = tree::str_at(&body, "id").unwrap_or("").to_owned();
        let expected = body
            .get("expectedRevision")
            .and_then(Json::as_u64)
            .ok_or_else(|| ApiError::bad("Expected revision required"))?;
        store.save(
            &id,
            expected,
            body.get("data").cloned().unwrap_or(Json::Null),
            &actor,
        )
    })
    .await;
    match r {
        Ok(v) => json_response(StatusCode::OK, &v),
        Err(e) => e.into_response(),
    }
}

async fn projects_read(State(h): State<Host>, request: Request) -> Response {
    if session_user(&h, &request).is_none() {
        return ApiError::Unauthorized.into_response();
    }
    let path = request.uri().path().to_owned();
    let store = h.store.clone();
    let r = crate::http::blocking(move || match path.strip_prefix("/api/projects/") {
        Some(id) if !id.is_empty() => store.read(id),
        _ => Ok(store.list()),
    })
    .await;
    match r {
        Ok(v) => json_response(StatusCode::OK, &v),
        Err(e) => e.into_response(),
    }
}

/// Application files: `index.html`, `assets/**`, `local-examples/<name>/index.html` and its
/// assets, the rule of the host. Links out of the root are refused.
async fn app_file(State(h): State<Host>, request: Request) -> Response {
    if request.uri().path().starts_with("/api/") {
        // An unknown API route still needs the key first, as in the reference.
        return if session_user(&h, &request).is_some() {
            ApiError::NotFound
        } else {
            ApiError::Unauthorized
        }
        .into_response();
    }
    let Some(root) = h.app_root.clone() else {
        return ApiError::NotFound.into_response();
    };
    if request.method() != Method::GET && request.method() != Method::HEAD {
        return ApiError::status(405, "Method not allowed").into_response();
    }
    let path = request.uri().path().trim_start_matches('/').to_owned();
    let rel = if path.is_empty() {
        "index.html".to_owned()
    } else {
        path
    };
    let ok_chars = rel
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"_./-".contains(&b));
    let parts: Vec<&str> = rel.split('/').collect();
    let allowed = rel == "index.html"
        || (rel.starts_with("assets/") && parts.len() > 1)
        || (rel.starts_with("local-examples/") && parts.len() == 3 && rel.ends_with("/index.html"))
        || (rel.starts_with("local-examples/") && parts.get(2) == Some(&"assets"));
    if !ok_chars
        || !allowed
        || parts
            .iter()
            .any(|p| p.is_empty() || *p == "." || *p == "..")
    {
        return ApiError::NotFound.into_response();
    }
    let file = root.join(&rel);
    let Ok(real) = std::fs::canonicalize(&file) else {
        return ApiError::NotFound.into_response();
    };
    let Ok(real_root) = std::fs::canonicalize(root.as_path()) else {
        return ApiError::NotFound.into_response();
    };
    if !real.starts_with(&real_root) || !real.is_file() {
        return ApiError::NotFound.into_response();
    }
    let Ok(mut bytes) = tokio::fs::read(&real).await else {
        return ApiError::NotFound.into_response();
    };
    let ct = crate::statics::mime(&rel);
    if crate::tree::ends_with_exact(&rel, ".html") {
        // The application page talks to its own server only.
        bytes = String::from_utf8_lossy(&bytes)
            .replace("connect-src 'none'", "connect-src 'self'")
            .into_bytes();
    }
    let mut res = (StatusCode::OK, Body::from(bytes)).into_response();
    let hd = res.headers_mut();
    hd.insert(header::CONTENT_TYPE, HeaderValue::from_static(ct));
    hd.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    hd.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    hd.insert(
        "content-security-policy",
        HeaderValue::from_static("frame-ancestors 'none'"),
    );
    res
}

#[derive(Clone)]
struct Mcp(Host);

fn mini_inspect_tool() -> Tool {
    let schema = json!({ "type": "object", "properties": {
        "kind": { "type": "string", "enum": ["projects"] }, "id": { "type": "string", "maxLength": 80 },
    }, "required": ["kind"] });
    let map = match schema {
        serde_json::Value::Object(m) => m,
        _ => serde_json::Map::new(),
    };
    let mut t = Tool::new(
        "turboui_inspect",
        "Read the saved canvas projects of this server (standalone live server: projects only).",
        Arc::new(map),
    );
    t.annotations = Some(rmcp::model::ToolAnnotations::from_raw(
        None,
        Some(true),
        Some(false),
        Some(true),
        Some(false),
    ));
    t
}

fn all_tools() -> Vec<Tool> {
    let mut t = crate::mcp::tool_definitions();
    t.push(mini_inspect_tool());
    t
}

impl ServerHandler for Mcp {
    fn get_tool(&self, name: &str) -> Option<Tool> {
        all_tools().into_iter().find(|t| t.name == name)
    }
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("turboux-live", "0.1.0"))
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
        _: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let user = User {
            id: "mcp".to_owned(),
            name: crate::mcp::MCP_ACTOR.to_owned(),
            roles: vec![Role::Viewer, Role::Commenter, Role::Editor, Role::Owner],
        };
        let args = serde_json::Value::Object(request.arguments.unwrap_or_default());
        if let Some(r) =
            crate::mcp::call_tool(&self.0.live, &user, &request.name, args.clone()).await
        {
            return Ok(r.into());
        }
        if request.name == "turboui_inspect" {
            let store = self.0.store.clone();
            let id = args.get("id").and_then(|v| v.as_str()).map(str::to_owned);
            let r = crate::http::blocking(move || match id {
                Some(id) => store.read(&id),
                None => Ok(store.list()),
            })
            .await;
            return Ok(match r.and_then(|v| {
                serde_json::to_value(&v).map_err(|e| ApiError::status(500, e.to_string()))
            }) {
                Ok(v) => CallToolResult::structured(json!({ "data": v })),
                Err(e) => CallToolResult::error(vec![ContentBlock::text(e.client_message())]),
            }
            .into());
        }
        Ok(CallToolResult::error(vec![ContentBlock::text("Unknown tool")]).into())
    }
}

/// A running standalone server.
pub struct Running {
    /// `http://host:port`.
    pub origin: String,
    /// The session key of `/api/session`.
    pub key: String,
    /// The MCP bearer token.
    pub token: String,
    /// The live state (tests read its caches).
    pub live: LiveState,
    /// The hosted sign-in, in `oidc` mode.
    pub oidc: Option<Arc<Oidc>>,
    stop: tokio::sync::watch::Sender<bool>,
    task: tokio::task::JoinHandle<Result<(), String>>,
}

impl Running {
    /// Stops the server: event streams and jobs stop, requests in flight finish, then the
    /// listener closes.
    pub async fn stop(self) -> Result<(), String> {
        let _ = self.stop.send(true);
        self.task.await.map_err(|e| e.to_string())?
    }
}

fn token_of(args: &Args, data: &Path) -> Result<String, String> {
    if let Some(t) = &args.token {
        return Ok(t.clone());
    }
    let file = data.join("access.key");
    match std::fs::symlink_metadata(&file) {
        Ok(m) if m.file_type().is_symlink() => Err("Key symlink refused".to_owned()),
        Ok(_) => std::fs::read_to_string(&file)
            .map(|s| s.trim().to_owned())
            .map_err(|e| e.to_string()),
        Err(_) => {
            std::fs::create_dir_all(data).map_err(|e| e.to_string())?;
            let t = format!(
                "{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            );
            std::fs::write(&file, &t).map_err(|e| e.to_string())?;
            Ok(t)
        }
    }
}

/// How a server authenticates requests.
#[derive(Debug)]
pub enum AuthSetup {
    /// The local session key (`TURBOUX_AUTH=local`).
    Local,
    /// Hosted sign-in with this configuration (`TURBOUX_AUTH=oidc`).
    Oidc(Box<OidcConfig>),
}

/// The authentication of the arguments and the environment: `--auth` (else `TURBOUX_AUTH`),
/// and in `oidc` mode the `TURBOUX_*` variables, with `--public-url` and `--trust-proxy` in
/// place of their variables. Fails with a message that names the variable.
pub fn auth_from(args: &Args, env: &dyn Fn(&str) -> Option<String>) -> Result<AuthSetup, String> {
    let mode = args
        .auth
        .clone()
        .or_else(|| env("TURBOUX_AUTH"))
        .unwrap_or_default();
    match AuthMode::parse(&mode).map_err(|e| e.0)? {
        AuthMode::Local => Ok(AuthSetup::Local),
        AuthMode::Oidc => {
            let get = |k: &str| match k {
                "TURBOUX_PUBLIC_URL" => args.public_url.clone().or_else(|| env(k)),
                "TURBOUX_TRUST_PROXY" => args.trust_proxy.clone().or_else(|| env(k)),
                _ => env(k),
            };
            OidcConfig::from_vars(&get)
                .map(|c| AuthSetup::Oidc(Box::new(c)))
                .map_err(|e| e.0)
        }
    }
}

/// Starts the server on the arguments and the environment. Fails with a plain message (bad
/// host, project, port, configuration).
pub async fn start(args: &Args) -> Result<Running, String> {
    let auth = auth_from(args, &|k| std::env::var(k).ok())?;
    start_with(args, auth, None).await
}

/// Starts the server with an explicit authentication, on `listener` when given (a test binds
/// port 0 first, so the public URL can name the port), else on `--host` and `--port`.
pub async fn start_with(
    args: &Args,
    auth: AuthSetup,
    listener: Option<tokio::net::TcpListener>,
) -> Result<Running, String> {
    let hosted = matches!(auth, AuthSetup::Oidc(_));
    // A hosted service sits behind a TLS proxy and checks the Host of its public URL, so it
    // may bind any address. The local application keeps a named host.
    if !hosted && ["0.0.0.0", "::", "", "[::]"].contains(&args.host.as_str()) {
        return Err("--host needs the name or address that clients use; a wildcard address cannot pass the Host check".to_owned());
    }
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
    let data = args
        .data_root
        .clone()
        .unwrap_or_else(|| cwd.join(".runtime-live"));
    let key = Arc::new(LocalKey::generate());
    let oidc = match auth {
        AuthSetup::Local => None,
        AuthSetup::Oidc(cfg) => {
            let store = oidc::session::FileStore::open(
                &data,
                cfg.max_sessions,
                cfg.session_idle.as_secs(),
                cfg.session_absolute.as_secs(),
            )
            .map_err(|e| e.to_string())?;
            let audit = oidc::audit::Audit::open(&data)?;
            Some(Oidc::new(*cfg, Arc::new(store), Arc::new(audit))?)
        }
    };
    // The MCP token is a local-application secret: a hosted service has no MCP endpoint.
    let token = if hosted {
        String::new()
    } else {
        token_of(args, &data)?
    };
    let identity: Arc<dyn IdentityProvider> = match &oidc {
        Some(o) => o.clone(),
        None => key.clone(),
    };
    let store = Arc::new(MiniStore::new(&data));
    let tool_root = args.app_root.clone();
    // Lint, tokens and provenance fill run in process; the other commands go to the worker.
    let worker: Option<Arc<dyn ToolRunner>> = match &args.worker {
        None => None,
        Some(line) => Some(Arc::new(WorkerProcess::from_command_line(
            line,
            tool_root.clone().unwrap_or_else(|| cwd.clone()),
        )?)),
    };
    let runner: Option<Arc<dyn ToolRunner>> = Some(Arc::new(crate::jobs::ToolSet::new(
        crate::jobs::in_process_tools(),
        worker,
    )));

    let live = LiveState::new(LiveConfig {
        projects: args.projects.clone(),
        identity: identity.clone(),
        runner,
        canvas_store: Some(store.clone() as Arc<dyn CanvasStore>),
        tool_root,
        limits: crate::Limits::default(),
    })?;
    let listener = if let Some(l) = listener {
        l
    } else {
        let bind_host = if args.host == "localhost" {
            "127.0.0.1"
        } else {
            args.host.trim_start_matches('[').trim_end_matches(']')
        };
        let addrs: Vec<SocketAddr> = tokio::net::lookup_host((bind_host, args.port))
            .await
            .map_err(|e| format!("{}: {e}", args.host))?
            .collect();
        let addr = addrs
            .first()
            .copied()
            .ok_or_else(|| format!("{}: no address", args.host))?;
        tokio::net::TcpListener::bind(addr)
            .await
            .map_err(|e| e.to_string())?
    };
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let host_text = if args.host.contains(':') && !args.host.starts_with('[') {
        format!("[{}]", args.host)
    } else {
        args.host.clone()
    };
    let origin = match &oidc {
        Some(o) => o.config().public_url.origin.clone(),
        None => format!("http://{host_text}:{port}"),
    };
    let host = Host {
        live: live.clone(),
        store,
        key: key.clone(),
        identity,
        oidc: oidc.clone(),
        token: Arc::new(token.clone()),
        policy: Arc::new(HostPolicy::for_origin(&origin)),
        app_root: args.app_root.clone().map(Arc::new),
        origin: Arc::new(origin.clone()),
    };
    let mut app = Router::new()
        .route("/api/projects/save", post(projects_save))
        .route("/api/projects", get(projects_read))
        .route("/api/projects/{id}", get(projects_read));
    if oidc.is_none() {
        let factory = host.clone();
        let mut mcp_config = StreamableHttpServerConfig::default();
        mcp_config.allowed_hosts = vec![format!("{host_text}:{port}"), host_text.clone()];
        let mcp = StreamableHttpService::new(
            move || Ok(Mcp(factory.clone())),
            LocalSessionManager::default().into(),
            mcp_config,
        );
        app = app
            .route("/api/session", get(session))
            .nest_service("/mcp", mcp);
    }
    let mut app = app
        .fallback(app_file)
        .with_state(host.clone())
        .merge(crate::router(live.clone()));
    if let Some(o) = &oidc {
        // The gate stands in front of every route, the sign-in routes included (it lets
        // only `oidc::PUBLIC_PATHS` through with no session).
        app = app
            .merge(oidc::routes(o.clone()))
            .layer(axum::middleware::from_fn_with_state(o.clone(), oidc::gate));
        let warm = o.clone();
        tokio::spawn(async move { warm.warm_up().await });
    }
    let app = app.layer(axum::middleware::from_fn_with_state(host.clone(), guard));
    let (stop, mut stop_rx) = tokio::sync::watch::channel(false);
    let live2 = live.clone();
    let oidc2 = oidc.clone();
    let task = tokio::spawn(async move {
        let signal = async move {
            let _ = stop_rx.wait_for(|v| *v).await;
            // Event streams end first, so the graceful stop does not wait for them.
            live2.shutdown(Duration::from_secs(5)).await;
        };
        let served = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(signal)
        .await
        .map_err(|e| e.to_string());
        if let Some(o) = oidc2 {
            o.audit().flush();
        }
        served
    });
    let _ = host.origin;
    Ok(Running {
        origin,
        key: if hosted {
            String::new()
        } else {
            key.key().to_owned()
        },
        token,
        live,
        oidc,
        stop,
        task,
    })
}

/// Runs the binary: parses the arguments, starts the server, prints the origin, waits for
/// Ctrl+C (or the end of the standard input with `--stop-on-stdin-eof`), stops cleanly.
pub async fn main_with(argv: Vec<String>) -> Result<(), String> {
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
    let args = parse_args(&argv, &cwd)?;
    if args.dry_run {
        println!("{}", args_json(&args));
        return Ok(());
    }
    let running = start(&args).await?;
    println!(
        "TurboUX live {} (projects: {})",
        running.origin,
        running.live.project_ids().join(", ")
    );
    let (tx, mut rx) = tokio::sync::mpsc::channel::<()>(2);
    if args.stop_on_stdin_eof {
        let tx2 = tx.clone();
        std::thread::spawn(move || {
            let mut sink = Vec::new();
            let _ = std::io::Read::read_to_end(&mut std::io::stdin(), &mut sink);
            let _ = tx2.blocking_send(());
        });
    }
    tokio::spawn(async move {
        let _ = tokio::signal::ctrl_c().await;
        let _ = tx.send(()).await;
    });
    let _ = rx.recv().await;
    running.stop().await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| (*x).to_owned()).collect()
    }

    #[test]
    fn arguments_follow_the_reference_cli() {
        let cwd = Path::new("/w");
        let a = parse_args(
            &s(&[
                "--project",
                "a",
                "--project=b",
                "--port",
                "4439",
                "--host",
                "pc.local",
            ]),
            cwd,
        )
        .unwrap_or_default();
        assert_eq!(a.projects, vec![cwd.join("a"), cwd.join("b")]);
        assert_eq!((a.port, a.host.as_str()), (4439, "pc.local"));
        assert!(parse_args(&s(&["--port", "x"]), cwd)
            .unwrap_err()
            .contains("port"));
        assert!(parse_args(&s(&["--eval", "x"]), cwd)
            .unwrap_err()
            .contains("Unknown argument"));
        assert!(parse_args(&s(&["--project"]), cwd)
            .unwrap_err()
            .contains("needs a value"));
    }
}
