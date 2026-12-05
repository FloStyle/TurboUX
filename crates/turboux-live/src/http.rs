//! The axum router of the live service: every route of `live-contract.md` sections 4 and 9.13,
//! the event stream and the exporters list.
//!
//! Each API handler takes [`AuthUser`] first (401 comes before any other check, as in the
//! reference), checks the role of the route, and runs its file work on a blocking thread.

use std::collections::HashMap;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post, put, MethodRouter};
use axum::Router;
use futures_util::StreamExt;
use sha2::Digest;
use turboux_core::json::{self, Json};
use turboux_core::storage::ProjectPath;
use turboux_core::validate::{MAX_BODY, MAX_CONCEPT_BODY, MAX_IMAGE, MAX_PAGE};

use crate::error::{json_response, ApiError, ApiResult};
use crate::identity::{journal_actor, AuthUser, Role, User};
use crate::project::Project;
use crate::security::{drain, read_body};
use crate::state::LiveState;
use crate::views::{self, ContractAnswer};
use crate::writes::{self, Staged};
use crate::{events, obj, statics};

type Q = Query<HashMap<String, String>>;

/// Runs file work on a blocking thread. A panic there becomes a 500 (it never reaches the
/// connection task).
pub async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> ApiResult<T> + Send + 'static,
) -> ApiResult<T> {
    match tokio::task::spawn_blocking(f).await {
        Ok(r) => r,
        Err(e) => {
            eprintln!("turboux-live: blocking task failed: {e}");
            Err(ApiError::status(500, "Internal error"))
        }
    }
}

fn ok(v: &Json) -> Response {
    json_response(StatusCode::OK, v)
}

fn reply(r: ApiResult<Json>) -> Response {
    match r {
        Ok(v) => ok(&v),
        Err(e) => e.into_response(),
    }
}

fn method_fallback<S: Clone + Send + Sync + 'static>(m: MethodRouter<S>) -> MethodRouter<S> {
    m.fallback(|| async { ApiError::status(405, "Method not allowed").into_response() })
}

/// The router of the live service.
///
/// Routes: `/api/live/...` (session key or identity of the provider) and `/live/...` (static
/// content of the application, no key). The host adds its own Host and Origin guard
/// ([`crate::security::host_origin_guard`]) around the whole application.
pub fn router(state: LiveState) -> Router {
    Router::new()
        .route("/api/live/projects", method_fallback(get(projects)))
        .route("/api/live/{id}/summary", method_fallback(get(summary)))
        .route("/api/live/{id}/canvas", method_fallback(get(canvas)))
        .route(
            "/api/live/{id}/contracts",
            method_fallback(get(contracts_list)),
        )
        .route(
            "/api/live/{id}/contracts/{screen}",
            method_fallback(get(contract_latest)),
        )
        .route(
            "/api/live/{id}/contracts/{screen}/{rev}",
            method_fallback(get(contract_rev)),
        )
        .route("/api/live/{id}/scene/{screen}", method_fallback(get(scene)))
        .route(
            "/api/live/{id}/spec/{screen}",
            method_fallback(get(spec_read).post(spec_write)),
        )
        .route(
            "/api/live/{id}/concepts/{screen}",
            method_fallback(get(concepts_screen)),
        )
        .route(
            "/api/live/{id}/concepts/{screen}/{cid}/image",
            method_fallback(put(concept_image)),
        )
        .route(
            "/api/live/{id}/intake/{name}",
            method_fallback(get(intake_one)),
        )
        .route(
            "/api/live/{id}/intake/{name}/page",
            method_fallback(put(intake_page)),
        )
        .route("/api/live/{id}/jobs/{job}", method_fallback(get(job_one)))
        .route("/api/live/{id}/events", method_fallback(get(events_stream)))
        .route(
            "/api/live/{id}/events/ticket",
            method_fallback(post(events_ticket)),
        )
        .route(
            "/api/live/{id}/{kind}",
            method_fallback(get(read_kind).post(write_kind)),
        )
        .route("/api/live", any(api_not_found))
        .route("/live/{id}", any(static_route))
        .route("/live/{id}/{*rest}", any(static_route))
        .layer(axum::middleware::from_fn(crate::security::drain_unread))
        .layer(axum::middleware::from_fn(crate::security::response_headers))
        .layer(tower_http::catch_panic::CatchPanicLayer::custom(
            crate::security::panic_response,
        ))
        .with_state(state)
}

async fn api_not_found(_user: AuthUser) -> Response {
    ApiError::NotFound.into_response()
}

fn viewer(user: &User) -> ApiResult<()> {
    user.require(Role::Viewer)
}

async fn projects(State(st): State<LiveState>, AuthUser(user): AuthUser) -> Response {
    if let Err(e) = viewer(&user) {
        return e.into_response();
    }
    reply(blocking(move || views::projects(&st)).await)
}

async fn summary(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Response {
    let run = async {
        viewer(&user)?;
        let p = st.project(&id)?;
        let _permit = st.permit(&st.inner().heavy, "summaries").await?;
        let s2 = st.clone();
        blocking(move || views::summary(&s2, &p)).await
    };
    reply(run.await)
}

async fn canvas(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Query(q): Q,
) -> Response {
    let run = async {
        viewer(&user)?;
        let p = st.project(&id)?;
        let _permit = st.permit(&st.inner().heavy, "summaries").await?;
        let s2 = st.clone();
        let strict = q.contains_key("strict");
        blocking(move || views::canvas(&s2, &p, strict)).await
    };
    reply(run.await)
}

fn contract_reply(r: ApiResult<ContractAnswer>) -> Response {
    match r {
        Ok(ContractAnswer::Json(v)) => ok(&v),
        Ok(ContractAnswer::Text(t)) => {
            let mut res = (StatusCode::OK, t).into_response();
            let h = res.headers_mut();
            h.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/markdown; charset=utf-8"),
            );
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            res
        }
        Err(e) => e.into_response(),
    }
}

fn parse_rev(raw: &str) -> ApiResult<u64> {
    if raw.is_empty() || raw.len() > 6 || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return Err(ApiError::bad("Bad revision"));
    }
    raw.parse().map_err(|_| ApiError::bad("Bad revision"))
}

async fn contracts_list(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Query(q): Q,
) -> Response {
    let pack = q.contains_key("pack");
    contract_reply(
        async {
            viewer(&user)?;
            let p = st.project(&id)?;
            blocking(move || views::contracts(&p, None, None, pack)).await
        }
        .await,
    )
}

async fn contract_latest(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path((id, screen)): Path<(String, String)>,
    Query(q): Q,
) -> Response {
    let pack = q.contains_key("pack");
    contract_reply(
        async {
            viewer(&user)?;
            let p = st.project(&id)?;
            blocking(move || views::contracts(&p, Some(&screen), None, pack)).await
        }
        .await,
    )
}

async fn contract_rev(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path((id, screen, rev)): Path<(String, String, String)>,
    Query(q): Q,
) -> Response {
    let pack = q.contains_key("pack");
    contract_reply(
        async {
            viewer(&user)?;
            let p = st.project(&id)?;
            let n = parse_rev(&rev)?;
            blocking(move || views::contracts(&p, Some(&screen), Some(n), pack)).await
        }
        .await,
    )
}

async fn scene(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path((id, screen)): Path<(String, String)>,
    Query(q): Q,
) -> Response {
    reply(
        async {
            viewer(&user)?;
            let p = st.project(&id)?;
            let rev = q.get("rev").map(|r| parse_rev(r)).transpose()?;
            let state = q.get("state").cloned();
            blocking(move || views::scene_view(&p, &screen, rev, state.as_deref())).await
        }
        .await,
    )
}

async fn spec_read(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path((id, screen)): Path<(String, String)>,
) -> Response {
    reply(
        async {
            viewer(&user)?;
            let p = st.project(&id)?;
            blocking(move || views::spec_view(&p, &screen)).await
        }
        .await,
    )
}

async fn concepts_screen(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path((id, screen)): Path<(String, String)>,
) -> Response {
    reply(
        async {
            viewer(&user)?;
            let p = st.project(&id)?;
            blocking(move || views::concepts_view(&p, Some(&screen))).await
        }
        .await,
    )
}

async fn intake_one(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path((id, name)): Path<(String, String)>,
) -> Response {
    reply(
        async {
            viewer(&user)?;
            let p = st.project(&id)?;
            blocking(move || views::intake_view(&p, &name)).await
        }
        .await,
    )
}

async fn job_one(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path((id, job)): Path<(String, String)>,
) -> Response {
    reply(
        async {
            viewer(&user)?;
            st.project(&id)?;
            st.jobs()
                .get(&id, &job)
                .ok_or_else(|| ApiError::status(404, "Unknown job"))
        }
        .await,
    )
}

async fn read_kind(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path((id, kind)): Path<(String, String)>,
    Query(q): Q,
) -> Response {
    reply(
        async {
            viewer(&user)?;
            let p = st.project(&id)?;
            let s2 = st.clone();
            match kind.as_str() {
                "lint" => blocking(move || views::lint(&p)).await,
                k if views::FILE_KINDS.contains(&k) => {
                    blocking(move || views::file_view(&p, &kind)).await
                }
                "tokens" => blocking(move || views::tokens_view(&p)).await,
                "components" => blocking(move || views::components_view(&p)).await,
                "bindings" => {
                    let _permit = st.permit(&st.inner().heavy, "summaries").await?;
                    blocking(move || views::bindings_view(&s2, &p)).await
                }
                "decisions" => blocking(move || views::decisions_view(&p)).await,
                "concepts" => blocking(move || views::concepts_view(&p, None)).await,
                "intake" => blocking(move || views::intake_list(&p)).await,
                "pulse" => blocking(move || views::pulse(&s2, &p)).await,
                "jobs" => blocking(move || Ok(views::jobs_overview(&s2, &p))).await,
                "exports" => blocking(move || Ok(views::exports(&p))).await,
                "unreal-index" => {
                    let query = q.get("query").cloned();
                    let k = q.get("kind").cloned().unwrap_or_else(|| "all".to_owned());
                    blocking(move || views::unreal_search(&s2, &p, query.as_deref(), &k)).await
                }
                _ => Err(ApiError::NotFound),
            }
        }
        .await,
    )
}

/// A JSON object body: empty means `{}`; anything else than an object is a 400.
pub fn parse_object(bytes: &[u8], limit: usize) -> ApiResult<Json> {
    let text = if bytes.is_empty() { &b"{}"[..] } else { bytes };
    let v = json::parse(text, limit, "request body")
        .map_err(|_| ApiError::bad("Request body is not JSON"))?;
    match v {
        Json::Object(_) => Ok(v),
        _ => Err(ApiError::bad("Request body must be a JSON object")),
    }
}

fn declared_len(headers: &HeaderMap) -> Option<u64> {
    headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
}

/// The actor of the journal line: `author`, else `reviewer`, else the author of the first
/// upserted record (local mode); the user name otherwise.
fn body_actor(st: &LiveState, user: &User, body: &Json) -> ApiResult<String> {
    let first = body
        .get("upsert")
        .and_then(Json::as_array)
        .and_then(|l| l.first())
        .filter(|r| matches!(r, Json::Object(_)))
        .and_then(|r| r.get("author"));
    let pick = [body.get("author"), body.get("reviewer"), first]
        .into_iter()
        .flatten()
        .find(|v| !v.is_null());
    journal_actor(st.identity_provider().as_ref(), user, pick)
}

async fn write_kind(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path((id, kind)): Path<(String, String)>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let mut body = Some(body);
    let r = async {
        let role = match kind.as_str() {
            "feedback" | "presence" => Role::Commenter,
            "provenance" | "tracker" | "overrides" | "jobs" | "tokens" | "bindings"
            | "decisions" | "concepts" => Role::Editor,
            _ => return Err(ApiError::NotFound),
        };
        user.require(role)?;
        let p = st.project(&id)?;
        let limit = if kind == "concepts" {
            MAX_CONCEPT_BODY
        } else {
            MAX_BODY
        };
        let bytes = read_body(
            body.take().ok_or(ApiError::NotFound)?,
            declared_len(&headers),
            limit,
        )
        .await?;
        let body = parse_object(&bytes, limit)?;
        let actor = body_actor(&st, &user, &body)?;
        let s2 = st.clone();
        blocking(move || match kind.as_str() {
            "feedback" => writes::feedback(&s2, &p, &user, &body),
            "provenance" => writes::provenance(&s2, &p, &user, &body),
            "tracker" => writes::tracker(&s2, &p, &user, &body, &actor),
            "overrides" => writes::overrides(&s2, &p, &user, &body, &actor),
            "jobs" => writes::start_job(&s2, p.clone(), &user, &body, &actor),
            "tokens" => writes::tokens(&s2, &p, &user, &body, &actor),
            "bindings" => writes::bindings(&s2, &p, &user, &body, &actor),
            "decisions" => writes::decisions(&s2, &p, &user, &body, &actor),
            "concepts" => writes::concepts(&s2, &p, &user, &body, &actor),
            "presence" => writes::presence(&s2, &p, &body),
            _ => Err(ApiError::NotFound),
        })
        .await
    }
    .await;
    // A refusal before the body is read: read and drop it, so the client gets the answer
    // instead of a reset connection.
    if let Some(b) = body.take() {
        drain(&mut b.into_data_stream(), 0).await;
    }
    reply(r)
}

async fn spec_write(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path((id, screen)): Path<(String, String)>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let mut body = Some(body);
    let r = async {
        user.require(Role::Editor)?;
        let p = st.project(&id)?;
        let bytes = read_body(
            body.take().ok_or(ApiError::NotFound)?,
            declared_len(&headers),
            MAX_BODY,
        )
        .await?;
        let mut body = parse_object(&bytes, MAX_BODY)?;
        crate::tree::set(&mut body, "screen", screen.as_str());
        let actor = body_actor(&st, &user, &body)?;
        let s2 = st.clone();
        blocking(move || writes::spec(&s2, &p, &user, &screen, &body, &actor)).await
    }
    .await;
    // A refusal before the body is read: read and drop it, so the client gets the answer
    // instead of a reset connection.
    if let Some(b) = body.take() {
        drain(&mut b.into_data_stream(), 0).await;
    }
    reply(r)
}

fn expected_from(q: &HashMap<String, String>) -> ApiResult<Option<u64>> {
    match q.get("expectedRevision") {
        None => Ok(None),
        Some(v) if !v.is_empty() && v.len() <= 9 && v.bytes().all(|b| b.is_ascii_digit()) => {
            Ok(v.parse().ok())
        }
        Some(_) => Err(ApiError::bad("expectedRevision must be an integer")),
    }
}

fn upload_actor(st: &LiveState, user: &User, q: &HashMap<String, String>) -> ApiResult<String> {
    let author = q.get("author").map(|a| Json::from(a.as_str()));
    journal_actor(st.identity_provider().as_ref(), user, author.as_ref())
}

/// Streams an upload into a temporary file of the project work folder, with the size limit
/// enforced while streaming. Above the limit: 413 after the rest of the body is drained, and
/// the temporary file is removed.
async fn stage(p: &Project, body: Body, declared: Option<u64>, limit: usize) -> ApiResult<Staged> {
    let too_large = || ApiError::status(413, format!("Request body exceeds {limit} bytes"));
    let mut stream = body.into_data_stream();
    if declared.is_some_and(|n| n > limit as u64) {
        drain(&mut stream, 0).await;
        return Err(too_large());
    }
    let rel = ProjectPath::new(&format!(
        ".turboux/uploads/{}.part",
        uuid::Uuid::new_v4().simple()
    ))?;
    let path = p.resolve(&rel)?;
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| ApiError::from(turboux_core::CoreError::io("create folder", parent, e)))?;
    }
    let mut staged = Staged {
        path: path.clone(),
        len: 0,
        head: Vec::new(),
        sha256: String::new(),
    };
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .await
        .map_err(|e| ApiError::from(turboux_core::CoreError::io("create", &path, e)))?;
    let mut hash = sha2::Sha256::new();
    while let Some(chunk) = stream.next().await {
        let chunk =
            chunk.map_err(|e| ApiError::bad(format!("Request body could not be read: {e}")))?;
        if staged.len + chunk.len() as u64 > limit as u64 {
            drop(file);
            let seen = staged.len + chunk.len() as u64;
            drain(&mut stream, seen).await;
            return Err(too_large());
        }
        if staged.head.len() < 16 {
            let want = 16 - staged.head.len();
            staged.head.extend(chunk.iter().take(want));
        }
        hash.update(&chunk);
        tokio::io::AsyncWriteExt::write_all(&mut file, &chunk)
            .await
            .map_err(|e| ApiError::from(turboux_core::CoreError::io("write", &path, e)))?;
        staged.len += chunk.len() as u64;
    }
    tokio::io::AsyncWriteExt::flush(&mut file)
        .await
        .map_err(|e| ApiError::from(turboux_core::CoreError::io("write", &path, e)))?;
    file.sync_all()
        .await
        .map_err(|e| ApiError::from(turboux_core::CoreError::io("flush", &path, e)))?;
    drop(file);
    staged.sha256 = crate::tree::hex(&hash.finalize());
    Ok(staged)
}

async fn concept_image(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path((id, screen, cid)): Path<(String, String, String)>,
    Query(q): Q,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let mut body = Some(body);
    let r = async {
        user.require(Role::Editor)?;
        let p = st.project(&id)?;
        let actor = upload_actor(&st, &user, &q)?;
        let expected = expected_from(&q)?;
        let _permit = st.permit(&st.inner().uploads, "uploads").await?;
        let staged = stage(
            &p,
            body.take().ok_or(ApiError::NotFound)?,
            declared_len(&headers),
            MAX_IMAGE,
        )
        .await?;
        let ct = headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let s2 = st.clone();
        blocking(move || {
            writes::concept_image(
                &s2,
                &p,
                &user,
                &screen,
                &cid,
                &staged,
                ct.as_deref(),
                expected,
                &actor,
            )
        })
        .await
    }
    .await;
    // A refusal before the body is read: read and drop it, so the client gets the answer
    // instead of a reset connection.
    if let Some(b) = body.take() {
        drain(&mut b.into_data_stream(), 0).await;
    }
    reply(r)
}

async fn intake_page(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path((id, name)): Path<(String, String)>,
    Query(q): Q,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let mut body = Some(body);
    let r = async {
        user.require(Role::Editor)?;
        let p = st.project(&id)?;
        let actor = upload_actor(&st, &user, &q)?;
        let expected = expected_from(&q)?;
        let ct = headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok());
        turboux_core::validate::bodies::html_upload(ct, b"x")?;
        let _permit = st.permit(&st.inner().uploads, "uploads").await?;
        let staged = stage(
            &p,
            body.take().ok_or(ApiError::NotFound)?,
            declared_len(&headers),
            MAX_PAGE,
        )
        .await?;
        let s2 = st.clone();
        blocking(move || writes::intake_page(&s2, &p, &user, &name, &staged, expected, &actor))
            .await
    }
    .await;
    // A refusal before the body is read: read and drop it, so the client gets the answer
    // instead of a reset connection.
    if let Some(b) = body.take() {
        drain(&mut b.into_data_stream(), 0).await;
    }
    reply(r)
}

async fn events_ticket(
    State(st): State<LiveState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Response {
    reply(
        async {
            viewer(&user)?;
            st.project(&id)?;
            let t = st.hub().ticket(&id, user);
            Ok(obj! {
                "ticket" => t.as_str(),
                "expiresIn" => u64::try_from(events::TICKET_TTL.as_millis()).unwrap_or(u64::MAX),
                "url" => format!("/api/live/{id}/events?ticket={t}"),
            })
        }
        .await,
    )
}

async fn events_stream(
    State(st): State<LiveState>,
    Path(id): Path<String>,
    Query(q): Q,
    headers: HeaderMap,
    extensions: axum::http::Extensions,
) -> Response {
    let run = async {
        let user = match q.get("ticket") {
            Some(t) => st.hub().redeem(&id, t),
            None => crate::identity::request_user(
                st.identity_provider().as_ref(),
                &headers,
                &extensions,
            ),
        }
        .ok_or(ApiError::Unauthorized)?;
        viewer(&user)?;
        let p = st.project(&id)?;
        if st.stopping() {
            return Err(ApiError::Unavailable("The service is stopping".to_owned()));
        }
        let s2 = st.clone();
        let p2 = p.clone();
        let hello = blocking(move || views::pulse(&s2, &p2)).await?;
        let rx = st.hub().subscribe(&id);
        let s3 = st.clone();
        let poll = move || {
            let revs = s3.pulse().revisions(&p).ok()?;
            Some(obj! { "kind" => "disk", "revision" => revs.total(), "revisions" => revs.tree() })
        };
        let stream = events::stream(rx, hello, poll, st.stop_signal());
        let mut res = Response::new(Body::from_stream(stream));
        let h = res.headers_mut();
        h.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/event-stream"),
        );
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        h.insert("x-accel-buffering", HeaderValue::from_static("no"));
        Ok(res)
    };
    match run.await {
        Ok(r) => r,
        Err(e) => e.into_response(),
    }
}

async fn static_route(State(st): State<LiveState>, request: Request) -> Response {
    let path = request.uri().path().to_owned();
    let query = request.uri().query().map(str::to_owned);
    let method = request.method().clone();
    let headers = request.headers().clone();
    let run = async {
        let rest = path.strip_prefix("/live/").ok_or(ApiError::NotFound)?;
        let (raw_id, tail) = rest.split_once('/').map_or((rest, ""), |(a, b)| (a, b));
        let p: Arc<Project> = st.project(raw_id).map_err(|_| ApiError::NotFound)?;
        let tail = format!("/{tail}");
        if tail == "/" {
            return Err(ApiError::NotFound);
        }
        statics::handle(&st, p, &tail, query.as_deref(), &method, &headers).await
    };
    match run.await {
        Ok(r) => r,
        Err(e) => {
            let mut res = e.into_response();
            if method == Method::HEAD {
                *res.body_mut() = Body::empty();
            }
            res
        }
    }
}
