//! Hosted sign-in: `OpenID` Connect (authorization code with PKCE), a server-side session
//! with a cookie, CSRF protection, and roles from claims.
//!
//! Parts:
//! - [`config`]: the configuration (`TURBOUX_AUTH=oidc` and the `TURBOUX_OIDC_*` variables).
//! - [`provider`]: discovery, key set and token endpoint calls (timeouts, size limits).
//! - [`token`]: ID token validation and the mapping of claims to a user and roles.
//! - [`session`]: the [`session::SessionStore`] trait, a memory store and a file store.
//! - [`audit`]: the append-only sign-in audit log.
//! - [`Oidc`]: the provider of the service; [`routes`] gives the `/auth/*` routes,
//!   `/api/session`, `/healthz` and `/readyz`; [`gate`] is the middleware in front of every
//!   other route.
//!
//! The gate is the one place that authenticates a hosted request. A request with no valid
//! session gets 401 (an API call) or a redirect to `/auth/login` (a page). A state-changing
//! request must also pass the origin check and carry the CSRF token of the session in
//! `X-TurboUX-CSRF`. The gate puts the user in the request extensions
//! ([`crate::identity::SessionUser`]); [`crate::identity::AuthUser`] reads it from there.

pub mod audit;
pub mod config;
pub mod provider;
pub mod session;
pub mod token;
pub mod util;

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};

use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use serde_json::{json, Value};

use crate::identity::{IdentityProvider, SessionUser, User};
use crate::security::constant_time_eq;
use audit::{role_names, Audit};
use config::OidcConfig;
use provider::{Provider, Refusal};
use session::{PendingLogin, Session, SessionKey, SessionStore};
use util::{cookie_values, now_secs, random_token, safe_return_to, set_cookie};

/// Cookie of the session ID.
pub const SESSION_COOKIE: &str = "__Host-turboux_session";
/// Cookie that binds a pending sign-in to the browser that started it.
pub const LOGIN_COOKIE: &str = "__Host-turboux_login";
/// Header of the CSRF token.
pub const CSRF_HEADER: &str = "x-turboux-csrf";
/// Sign-in start.
pub const LOGIN_PATH: &str = "/auth/login";
/// Redirect URI path.
pub const CALLBACK_PATH: &str = "/auth/callback";
/// Sign-out.
pub const LOGOUT_PATH: &str = "/auth/logout";
/// Page after the sign-out.
pub const SIGNED_OUT_PATH: &str = "/auth/signed-out";
/// Liveness route (no session, no Host check).
pub const HEALTH_PATH: &str = "/healthz";
/// Readiness route: 200 once the discovery document is loaded.
pub const READY_PATH: &str = "/readyz";
/// The routes that the gate lets through with no session. Exact paths.
pub const PUBLIC_PATHS: [&str; 6] = [
    LOGIN_PATH,
    CALLBACK_PATH,
    LOGOUT_PATH,
    SIGNED_OUT_PATH,
    HEALTH_PATH,
    READY_PATH,
];
/// Longest query of a sign-in route.
pub const MAX_QUERY: usize = 8192;
/// A session records its last request at most this often (seconds), and at most every half
/// idle time, so a short idle time still sees the activity.
pub const TOUCH_EVERY: u64 = 60;

/// The CSRF token of the session of a request, for `GET /api/session`.
#[derive(Clone)]
struct CsrfToken(String);

/// The `OpenID` Connect provider of a hosted service. Build it with [`Oidc::new`], give it to
/// the live state as the identity provider, mount [`routes`] and put [`gate`] in front of the
/// other routes.
pub struct Oidc {
    cfg: Arc<OidcConfig>,
    provider: Provider,
    store: Arc<dyn SessionStore>,
    audit: Arc<Audit>,
    refresh_lock: tokio::sync::Mutex<()>,
    login_rate: Mutex<HashMap<IpAddr, (u64, u32)>>,
}

impl std::fmt::Debug for Oidc {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Oidc")
            .field("issuer", &self.cfg.issuer)
            .finish_non_exhaustive()
    }
}

impl IdentityProvider for Oidc {
    /// A hosted request is resolved by [`gate`] (the session store is async); a request that
    /// did not pass the gate has no user.
    fn resolve(&self, _headers: &HeaderMap) -> Option<User> {
        None
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// An HTML page for a person (sign-in errors, no role, signed out). The texts are constants of
/// this module: no request value is reflected.
fn page(status: StatusCode, title: &str, text: &str, link: bool) -> Response {
    let more = if link {
        "<p><a href=\"/auth/login\">Sign in</a></p>"
    } else {
        ""
    };
    let html = format!(
        "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>TurboUX: {title}</title></head><body><h1>{title}</h1><p>{text}</p>{more}</body></html>"
    );
    let mut res = (status, html).into_response();
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"),
    );
    no_store(h);
    res
}

fn no_store(h: &mut HeaderMap) {
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
}

fn json_reply(status: StatusCode, v: &Value) -> Response {
    let mut res = (status, v.to_string()).into_response();
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    no_store(h);
    res
}

fn redirect(status: StatusCode, location: &str) -> Response {
    let mut res = status.into_response();
    if let Ok(v) = HeaderValue::from_str(location) {
        res.headers_mut().insert(header::LOCATION, v);
    }
    no_store(res.headers_mut());
    res
}

fn add_cookie(res: &mut Response, name: &str, value: &str, max_age: u64) {
    if let Some(v) = set_cookie(name, value, max_age) {
        res.headers_mut().append(header::SET_COOKIE, v);
    }
}

/// The page of a refused sign-in: what the person and the administrator can do.
fn refusal_page(r: Refusal) -> Response {
    match r {
        Refusal::GroupsOverage => page(
            StatusCode::FORBIDDEN,
            "Sign-in refused: too many groups",
            "The identity provider sent a link to your group list instead of the list (groups overage). TurboUX does not read groups from Microsoft Graph. Administrator: map application roles (the roles claim) in TURBOUX_ROLE_MAP instead of groups, or limit the groups claim to the groups assigned to the application.",
            false,
        ),
        Refusal::NoRole => page(
            StatusCode::FORBIDDEN,
            "No access",
            "Your account has no TurboUX role. Ask an administrator to assign you a role of the application.",
            false,
        ),
        Refusal::Tenant => page(
            StatusCode::FORBIDDEN,
            "Sign-in refused",
            "Your organization is not allowed to use this service.",
            false,
        ),
        Refusal::RateLimited => page(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many sign-in attempts",
            "Wait one minute, then try again.",
            true,
        ),
        Refusal::Metadata
        | Refusal::ProviderTimeout
        | Refusal::ProviderOversized
        | Refusal::ProviderUnreachable => page(
            StatusCode::BAD_GATEWAY,
            "Sign-in unavailable",
            "The identity provider did not answer correctly. Try again later.",
            true,
        ),
        _ => page(
            StatusCode::BAD_REQUEST,
            "Sign-in failed",
            "The sign-in could not be completed. Start it again.",
            true,
        ),
    }
}

/// The address of the client: the peer address, or with `trust` proxy hops, the entry of
/// `X-Forwarded-For` that the outermost trusted proxy added.
pub fn client_ip(headers: &HeaderMap, peer: Option<IpAddr>, trust: u8) -> Option<IpAddr> {
    if trust == 0 {
        return peer;
    }
    let mut chain: Vec<IpAddr> = Vec::new();
    for v in headers.get_all("x-forwarded-for") {
        let Ok(text) = v.to_str() else { return peer };
        for part in text.split(',').take(32) {
            match part.trim().parse::<IpAddr>() {
                Ok(ip) => chain.push(ip),
                Err(_) => return peer,
            }
        }
    }
    chain.extend(peer);
    let idx = chain.len().saturating_sub(1 + usize::from(trust));
    chain.get(idx).copied().or(peer)
}

fn peer_of(ext: &axum::http::Extensions) -> Option<IpAddr> {
    ext.get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip())
}

fn ip_text(ip: Option<IpAddr>) -> Value {
    ip.map_or(Value::Null, |i| Value::String(i.to_string()))
}

/// The query pairs of a request (bounded).
fn query_of(uri: &axum::http::Uri) -> Option<HashMap<String, String>> {
    let q = uri.query().unwrap_or("");
    if q.len() > MAX_QUERY {
        return None;
    }
    axum::extract::Query::<HashMap<String, String>>::try_from_uri(uri)
        .ok()
        .map(|axum::extract::Query(m)| m)
}

impl Oidc {
    /// A provider for a validated configuration, a store and an audit log. Fails when the
    /// configuration is not valid or the HTTP client cannot start.
    pub fn new(
        cfg: OidcConfig,
        store: Arc<dyn SessionStore>,
        audit: Arc<Audit>,
    ) -> Result<Arc<Oidc>, String> {
        cfg.validate().map_err(|e| e.0)?;
        let cfg = Arc::new(cfg);
        Ok(Arc::new(Oidc {
            provider: Provider::new(cfg.clone())?,
            cfg,
            store,
            audit,
            refresh_lock: tokio::sync::Mutex::new(()),
            login_rate: Mutex::new(HashMap::new()),
        }))
    }

    /// The configuration.
    pub fn config(&self) -> &OidcConfig {
        &self.cfg
    }

    /// The audit log.
    pub fn audit(&self) -> &Audit {
        &self.audit
    }

    /// Loads the discovery document once (at start). A failure is logged with its class only;
    /// the next sign-in tries again.
    pub async fn warm_up(&self) {
        if let Err(r) = self.provider.metadata().await {
            eprintln!(
                "turboux-live: the discovery document is not available yet ({})",
                r.as_str()
            );
        }
    }

    fn refuse(&self, r: Refusal, ip: Option<IpAddr>) -> Response {
        self.audit.event(
            "sign_in_refused",
            &[("reason", Value::from(r.as_str())), ("ip", ip_text(ip))],
        );
        refusal_page(r)
    }

    fn rate_ok(&self, ip: Option<IpAddr>) -> bool {
        let Some(ip) = ip else { return true };
        let minute = now_secs() / 60;
        let mut m = lock(&self.login_rate);
        if m.len() > 10_000 {
            m.retain(|_, (min, _)| *min == minute);
            if m.len() > 10_000 {
                m.clear();
            }
        }
        let slot = m.entry(ip).or_insert((minute, 0));
        if slot.0 != minute {
            *slot = (minute, 0);
        }
        slot.1 += 1;
        slot.1 <= self.cfg.login_rate_per_minute
    }

    fn lifetimes(&self) -> (u64, u64) {
        (
            self.cfg.session_idle.as_secs(),
            self.cfg.session_absolute.as_secs(),
        )
    }

    /// The valid session of a request, after expiry, re-authentication and touch. `Err` is a
    /// store failure (503).
    async fn current(
        &self,
        headers: &HeaderMap,
        refresh: bool,
    ) -> Result<Option<(SessionKey, Session)>, Response> {
        let (idle, absolute) = self.lifetimes();
        for value in cookie_values(headers, SESSION_COOKIE, 4) {
            if value.len() != 43 {
                continue;
            }
            let key = SessionKey::of(value);
            let found = self.store.get(key).await.map_err(|e| unavailable(&e))?;
            let Some(mut s) = found else { continue };
            let now = now_secs();
            if s.expired(now, idle, absolute) {
                let why = if now >= s.created.saturating_add(absolute) {
                    "absolute"
                } else {
                    "idle"
                };
                self.store.remove(key).await.map_err(|e| unavailable(&e))?;
                self.audit.event(
                    "session_end",
                    &[
                        ("user", Value::from(s.user_id.as_str())),
                        ("reason", Value::from(why)),
                    ],
                );
                continue;
            }
            if refresh && now >= s.reauth_at {
                match self.reauthenticate(key).await? {
                    Some(fresh) => s = fresh,
                    None => continue,
                }
            }
            if now >= s.last_seen.saturating_add(TOUCH_EVERY.min(idle / 2)) {
                s.last_seen = now;
                if !self
                    .store
                    .update(key, s.clone())
                    .await
                    .map_err(|e| unavailable(&e))?
                {
                    continue;
                }
            }
            return Ok(Some((key, s)));
        }
        Ok(None)
    }

    /// Checks the user again with the provider: the refresh token when the session has one,
    /// else the session ends (a new sign-in). Roles follow the new ID token.
    async fn reauthenticate(&self, key: SessionKey) -> Result<Option<Session>, Response> {
        let _one = self.refresh_lock.lock().await;
        // Another request may have refreshed or ended the session while this one waited.
        let Some(s) = self.store.get(key).await.map_err(|e| unavailable(&e))? else {
            return Ok(None);
        };
        let now = now_secs();
        if now < s.reauth_at {
            return Ok(Some(s));
        }
        let end = |reason: &str| {
            self.audit.event(
                "session_end",
                &[
                    ("user", Value::from(s.user_id.as_str())),
                    ("reason", Value::from(reason)),
                ],
            );
        };
        let Some(rt) = s.refresh_token.clone() else {
            self.store.remove(key).await.map_err(|e| unavailable(&e))?;
            end("reauthentication");
            return Ok(None);
        };
        let answer = match self.provider.refresh(&rt).await {
            Ok(a) => a,
            Err(r) => {
                self.store.remove(key).await.map_err(|e| unavailable(&e))?;
                end(r.as_str());
                return Ok(None);
            }
        };
        let mut next = s.clone();
        if let Some(id_token) = answer.id_token.as_deref() {
            let expect = token::Expect {
                nonce: None,
                subject: Some(&s.subject),
            };
            match token::validate(&self.cfg, id_token, &expect, |re| self.provider.keys(re)).await {
                Ok(identity) => {
                    next.name = identity.name;
                    next.roles = identity
                        .roles
                        .iter()
                        .map(|r| r.as_str().to_owned())
                        .collect();
                }
                Err(r) => {
                    self.store.remove(key).await.map_err(|e| unavailable(&e))?;
                    end(r.as_str());
                    return Ok(None);
                }
            }
        }
        if let Some(rt) = answer.refresh_token {
            next.refresh_token = Some(rt);
        }
        next.reauth_at = now.saturating_add(self.cfg.reauth_after.as_secs());
        if next.roles != s.roles {
            self.record_roles(&next).await;
        }
        let kept = self
            .store
            .update(key, next.clone())
            .await
            .map_err(|e| unavailable(&e))?;
        Ok(kept.then_some(next))
    }

    /// Stores the roles of the user and logs a change from the previous sign-in.
    async fn record_roles(&self, s: &Session) {
        match self
            .store
            .swap_roles(s.user_id.clone(), s.roles.clone())
            .await
        {
            Ok(Some(before)) if before != s.roles => self.audit.event(
                "role_change",
                &[
                    ("user", Value::from(s.user_id.as_str())),
                    ("from", json!(before)),
                    ("to", json!(s.roles)),
                ],
            ),
            Ok(_) => {}
            Err(_) => eprintln!("turboux-live: the last roles of a user were not stored"),
        }
    }

    /// True when a state-changing request passes the origin rule: `Origin` is the public
    /// origin, or (no `Origin`) `Sec-Fetch-Site` is `same-origin`.
    fn origin_ok(&self, headers: &HeaderMap) -> bool {
        let fetch_site = headers.get("sec-fetch-site").map(HeaderValue::as_bytes);
        if fetch_site.is_some_and(|s| s != b"same-origin" && s != b"none") {
            return false;
        }
        match headers.get(header::ORIGIN) {
            Some(o) => o.as_bytes() == self.cfg.public_url.origin.as_bytes(),
            None => fetch_site == Some(b"same-origin"),
        }
    }

    fn csrf_ok(headers: &HeaderMap, s: &Session) -> bool {
        let mut sent = headers.get_all(CSRF_HEADER).iter();
        match (sent.next(), sent.next()) {
            (Some(v), None) => constant_time_eq(v.as_bytes(), s.csrf.as_bytes()),
            _ => false,
        }
    }
}

fn unavailable(e: &session::StoreError) -> Response {
    eprintln!("turboux-live: {e}");
    json_reply(
        StatusCode::SERVICE_UNAVAILABLE,
        &json!({ "error": "Session store unavailable", "code": "unavailable" }),
    )
}

/// The routes of the hosted sign-in: `GET /auth/login`, `GET /auth/callback`,
/// `POST /auth/logout`, `GET /auth/signed-out`, `GET /api/session`, `GET /healthz`,
/// `GET /readyz`. Other methods give 405.
pub fn routes(oidc: Arc<Oidc>) -> Router {
    let not_allowed = || async {
        json_reply(
            StatusCode::METHOD_NOT_ALLOWED,
            &json!({ "error": "Method not allowed", "code": "method-not-allowed" }),
        )
    };
    Router::new()
        .route(LOGIN_PATH, get(login).fallback(not_allowed))
        .route(CALLBACK_PATH, get(callback).fallback(not_allowed))
        .route(LOGOUT_PATH, post(logout).fallback(not_allowed))
        .route(SIGNED_OUT_PATH, get(signed_out).fallback(not_allowed))
        .route("/api/session", get(session_info).fallback(not_allowed))
        .route(HEALTH_PATH, get(health).fallback(not_allowed))
        .route(READY_PATH, get(ready).fallback(not_allowed))
        .with_state(oidc)
}

async fn health() -> Response {
    json_reply(StatusCode::OK, &json!({ "status": "ok" }))
}

async fn ready(State(o): State<Arc<Oidc>>) -> Response {
    if o.provider.ready().await || o.provider.metadata().await.is_ok() {
        json_reply(StatusCode::OK, &json!({ "status": "ready" }))
    } else {
        json_reply(
            StatusCode::SERVICE_UNAVAILABLE,
            &json!({ "status": "waiting for the identity provider" }),
        )
    }
}

async fn signed_out() -> Response {
    page(
        StatusCode::OK,
        "Signed out",
        "You are signed out of TurboUX.",
        true,
    )
}

async fn login(State(o): State<Arc<Oidc>>, request: Request) -> Response {
    let ip = client_ip(
        request.headers(),
        peer_of(request.extensions()),
        o.cfg.trust_proxy,
    );
    if !o.rate_ok(ip) {
        return o.refuse(Refusal::RateLimited, ip);
    }
    let Some(q) = query_of(request.uri()) else {
        return page(
            StatusCode::BAD_REQUEST,
            "Sign-in failed",
            "The request is not valid.",
            true,
        );
    };
    let raw_return = q.get("return_to").map_or("/", String::as_str);
    let Some(return_to) = safe_return_to(raw_return).map(str::to_owned) else {
        o.audit.event(
            "sign_in_refused",
            &[("reason", Value::from("return_to")), ("ip", ip_text(ip))],
        );
        return page(
            StatusCode::BAD_REQUEST,
            "Sign-in failed",
            "The return address must be a path of this service.",
            true,
        );
    };
    let meta = match o.provider.metadata().await {
        Ok(m) => m,
        Err(r) => return o.refuse(r, ip),
    };
    let (Ok(state), Ok(nonce), Ok(verifier), Ok(binding)) = (
        random_token(),
        random_token(),
        random_token(),
        random_token(),
    ) else {
        return json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            &json!({ "error": "No random source", "code": "error" }),
        );
    };
    let pending = PendingLogin {
        nonce: nonce.clone(),
        verifier: verifier.clone(),
        return_to,
        binding: util::hex(&util::sha256(&binding)),
        created: now_secs(),
    };
    if let Err(e) = o.store.put_pending(SessionKey::of(&state), pending).await {
        return unavailable(&e);
    }
    let redirect_uri = o.cfg.public_url.redirect_uri();
    let scope = o.cfg.scopes.join(" ");
    let challenge = util::pkce_challenge(&verifier);
    let query = util::form(&[
        ("response_type", "code"),
        ("client_id", &o.cfg.client_id),
        ("redirect_uri", &redirect_uri),
        ("scope", &scope),
        ("state", &state),
        ("nonce", &nonce),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ]);
    let sep = if meta.authorization_endpoint.contains('?') {
        '&'
    } else {
        '?'
    };
    let mut res = redirect(
        StatusCode::FOUND,
        &format!("{}{sep}{query}", meta.authorization_endpoint),
    );
    add_cookie(&mut res, LOGIN_COOKIE, &binding, session::PENDING_TTL);
    res
}

async fn callback(State(o): State<Arc<Oidc>>, request: Request) -> Response {
    let headers = request.headers();
    let ip = client_ip(headers, peer_of(request.extensions()), o.cfg.trust_proxy);
    let Some(q) = query_of(request.uri()) else {
        return o.refuse(Refusal::Malformed, ip);
    };
    let Some(state) = q.get("state").filter(|s| !s.is_empty() && s.len() <= 256) else {
        return o.refuse(Refusal::UnknownState, ip);
    };
    let pending = match o.store.take_pending(SessionKey::of(state)).await {
        Ok(Some(p)) => p,
        Ok(None) => return o.refuse(Refusal::UnknownState, ip),
        Err(e) => return unavailable(&e),
    };
    let bound = cookie_values(headers, LOGIN_COOKIE, 4).iter().any(|b| {
        constant_time_eq(
            util::hex(&util::sha256(b)).as_bytes(),
            pending.binding.as_bytes(),
        )
    });
    if !bound {
        return o.refuse(Refusal::LoginBinding, ip);
    }
    if q.contains_key("error") {
        return o.refuse(Refusal::ProviderError, ip);
    }
    let meta = match o.provider.metadata().await {
        Ok(m) => m,
        Err(r) => return o.refuse(r, ip),
    };
    match q.get("iss") {
        Some(iss) if iss.trim_end_matches('/') != meta.issuer.trim_end_matches('/') => {
            return o.refuse(Refusal::CallbackIssuer, ip)
        }
        None if meta.iss_parameter => return o.refuse(Refusal::CallbackIssuer, ip),
        _ => {}
    }
    let Some(code) = q.get("code").filter(|c| !c.is_empty() && c.len() <= 4096) else {
        return o.refuse(Refusal::Malformed, ip);
    };
    let answer = match o.provider.exchange_code(code, &pending.verifier).await {
        Ok(a) => a,
        Err(r) => return o.refuse(r, ip),
    };
    let Some(id_token) = answer.id_token.as_deref() else {
        return o.refuse(Refusal::Malformed, ip);
    };
    let expect = token::Expect {
        nonce: Some(&pending.nonce),
        subject: None,
    };
    let identity = match token::validate(&o.cfg, id_token, &expect, |re| o.provider.keys(re)).await
    {
        Ok(i) => i,
        Err(r) => return o.refuse(r, ip),
    };
    // Session fixation: a session ID that the browser already holds is never kept. It is
    // revoked, and the session gets a new ID.
    for old in cookie_values(headers, SESSION_COOKIE, 4) {
        if let Err(e) = o.store.remove(SessionKey::of(old)).await {
            return unavailable(&e);
        }
    }
    let (Ok(sid), Ok(csrf)) = (random_token(), random_token()) else {
        return json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            &json!({ "error": "No random source", "code": "error" }),
        );
    };
    let now = now_secs();
    let roles: Vec<String> = identity
        .roles
        .iter()
        .map(|r| r.as_str().to_owned())
        .collect();
    let s = Session {
        user_id: identity.id,
        subject: identity.subject,
        name: identity.name,
        roles,
        csrf,
        created: now,
        last_seen: now,
        reauth_at: now.saturating_add(o.cfg.reauth_after.as_secs()),
        refresh_token: answer.refresh_token,
    };
    if let Err(e) = o.store.put(SessionKey::of(&sid), s.clone()).await {
        return unavailable(&e);
    }
    o.record_roles(&s).await;
    o.audit.event(
        "sign_in",
        &[
            ("user", Value::from(s.user_id.as_str())),
            ("name", Value::from(s.name.as_str())),
            ("roles", json!(s.roles)),
            ("ip", ip_text(ip)),
        ],
    );
    let mut res = redirect(
        StatusCode::SEE_OTHER,
        &format!("{}{}", o.cfg.public_url.origin, pending.return_to),
    );
    add_cookie(
        &mut res,
        SESSION_COOKIE,
        &sid,
        o.cfg.session_absolute.as_secs(),
    );
    add_cookie(&mut res, LOGIN_COOKIE, "", 0);
    res
}

async fn logout(State(o): State<Arc<Oidc>>, request: Request) -> Response {
    let headers = request.headers();
    let current = match o.current(headers, false).await {
        Ok(c) => c,
        Err(res) => return res,
    };
    if let Some((key, s)) = current {
        if !o.origin_ok(headers) || !Oidc::csrf_ok(headers, &s) {
            o.audit.event(
                "request_refused",
                &[
                    ("reason", Value::from("csrf")),
                    ("user", Value::from(s.user_id.as_str())),
                    ("path", Value::from(LOGOUT_PATH)),
                ],
            );
            return json_reply(
                StatusCode::FORBIDDEN,
                &json!({ "error": "Missing or wrong CSRF token", "code": "csrf" }),
            );
        }
        if let Err(e) = o.store.remove(key).await {
            return unavailable(&e);
        }
        o.audit
            .event("sign_out", &[("user", Value::from(s.user_id.as_str()))]);
    }
    let signed_out = format!("{}{SIGNED_OUT_PATH}", o.cfg.public_url.origin);
    // RP-initiated logout when the provider has it. No id_token_hint: the ID token is not
    // kept, and it would put personal data in a URL.
    let target = match o.provider.metadata().await {
        Ok(m) => m.end_session_endpoint.as_ref().map_or_else(
            || SIGNED_OUT_PATH.to_owned(),
            |end| {
                let sep = if end.contains('?') { '&' } else { '?' };
                format!(
                    "{end}{sep}{}",
                    util::form(&[
                        ("client_id", &o.cfg.client_id),
                        ("post_logout_redirect_uri", &signed_out),
                    ])
                )
            },
        ),
        Err(_) => SIGNED_OUT_PATH.to_owned(),
    };
    let mut res = json_reply(
        StatusCode::OK,
        &json!({ "signedOut": true, "redirect": target }),
    );
    add_cookie(&mut res, SESSION_COOKIE, "", 0);
    res
}

/// `GET /api/session` in hosted mode: the user, the roles, the mode and the CSRF token. Never
/// a key. The gate has resolved the session.
async fn session_info(request: Request) -> Response {
    let ext = request.extensions();
    match (ext.get::<SessionUser>(), ext.get::<CsrfToken>()) {
        (Some(u), Some(c)) => {
            let u = u.user();
            json_reply(
                StatusCode::OK,
                &json!({
                    "user": { "id": u.id, "name": u.name },
                    "roles": role_names(&u.roles),
                    "mode": "oidc",
                    "csrf": c.0,
                    "logout": LOGOUT_PATH,
                }),
            )
        }
        _ => unauthenticated_json(),
    }
}

fn unauthenticated_json() -> Response {
    let mut res = json_reply(
        StatusCode::UNAUTHORIZED,
        &json!({ "error": "Sign-in required", "code": "unauthorized", "login": LOGIN_PATH }),
    );
    res.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Cookie realm=\"turboux\""),
    );
    res
}

fn is_navigation(h: &HeaderMap, method: &Method, uri: &axum::http::Uri) -> bool {
    let accepts_html = h
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|a| a.contains("text/html"));
    let navigate = h
        .get("sec-fetch-mode")
        .is_some_and(|v| v.as_bytes() == b"navigate");
    *method == Method::GET && (accepts_html || navigate) && !uri.path().starts_with("/api/")
}

fn unauthenticated(h: &HeaderMap, method: &Method, uri: &axum::http::Uri) -> Response {
    if !is_navigation(h, method, uri) {
        return unauthenticated_json();
    }
    let target = uri
        .path_and_query()
        .map_or("/", axum::http::uri::PathAndQuery::as_str);
    let location = match safe_return_to(target) {
        Some(t) if t != "/" => format!("{LOGIN_PATH}?return_to={}", util::url_encode(t)),
        _ => LOGIN_PATH.to_owned(),
    };
    redirect(StatusCode::FOUND, &location)
}

/// Most bytes of a refused request body that the gate reads and drops.
const DRAIN_REFUSED: usize = 1024 * 1024;

async fn drain_small(body: axum::body::Body) {
    use futures_util::StreamExt;
    let mut stream = body.into_data_stream();
    let mut seen = 0usize;
    while seen <= DRAIN_REFUSED {
        match stream.next().await {
            Some(Ok(chunk)) => seen += chunk.len(),
            _ => break,
        }
    }
}

/// The session checks of [`gate`]: the user and the session, or the refusal.
async fn admit(
    o: &Oidc,
    headers: &HeaderMap,
    method: &Method,
    uri: &axum::http::Uri,
    safe: bool,
) -> Result<(User, Session), Response> {
    let Some((_, s)) = o.current(headers, true).await? else {
        return Err(unauthenticated(headers, method, uri));
    };
    let user = s.user();
    if user.roles.is_empty() {
        return Err(page(
            StatusCode::FORBIDDEN,
            "No access",
            "Your account has no TurboUX role.",
            false,
        ));
    }
    if safe {
        return Ok((user, s));
    }
    let reason = if !o.origin_ok(headers) {
        "origin"
    } else if !Oidc::csrf_ok(headers, &s) {
        "csrf"
    } else {
        return Ok((user, s));
    };
    o.audit.event(
        "request_refused",
        &[
            ("reason", Value::from(reason)),
            ("user", Value::from(user.id.as_str())),
            ("method", Value::from(method.as_str())),
            ("path", Value::from(uri.path())),
        ],
    );
    let (text, code) = if reason == "csrf" {
        ("Missing or wrong CSRF token", "csrf")
    } else {
        ("Cross-origin request refused", "forbidden")
    };
    Err(json_reply(
        StatusCode::FORBIDDEN,
        &json!({ "error": text, "code": code }),
    ))
}

/// The middleware of a hosted service, in front of every route.
///
/// - [`PUBLIC_PATHS`] pass with no session.
/// - Any other request needs a valid session: else 401 JSON, or a redirect to the sign-in
///   for a page navigation.
/// - A request that is not `GET`, `HEAD` or `OPTIONS` must pass the origin rule and carry the
///   CSRF token of the session in `X-TurboUX-CSRF` (403 otherwise), and gets a `write` line
///   in the audit log with its status.
pub async fn gate(State(o): State<Arc<Oidc>>, mut request: Request, next: Next) -> Response {
    let path = request.uri().path().to_owned();
    if PUBLIC_PATHS.contains(&path.as_str()) {
        return next.run(request).await;
    }
    let method = request.method().clone();
    let safe = method == Method::GET || method == Method::HEAD || method == Method::OPTIONS;
    let (user, s) = match admit(&o, request.headers(), request.method(), request.uri(), safe).await
    {
        Ok(v) => v,
        Err(res) => {
            // A refusal comes before the body is read: read and drop a bounded part of it, so
            // the client receives the answer instead of a reset connection.
            drain_small(request.into_body()).await;
            return res;
        }
    };
    let user_id = user.id.clone();
    let ext = request.extensions_mut();
    ext.insert(SessionUser::new(user));
    ext.insert(CsrfToken(s.csrf.clone()));
    let res = next.run(request).await;
    if !safe {
        o.audit.event(
            "write",
            &[
                ("user", Value::from(user_id)),
                ("method", Value::from(method.as_str())),
                ("path", Value::from(path)),
                ("status", Value::from(res.status().as_u16())),
            ],
        );
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_client_address_follows_the_trusted_hops() {
        let mut h = HeaderMap::new();
        let peer: IpAddr = [10, 0, 0, 9].into();
        h.insert(
            "x-forwarded-for",
            HeaderValue::from_static("203.0.113.7, 198.51.100.2, 10.0.0.1"),
        );
        assert_eq!(client_ip(&h, Some(peer), 0), Some(peer));
        assert_eq!(client_ip(&h, Some(peer), 1), Some([10, 0, 0, 1].into()));
        assert_eq!(client_ip(&h, Some(peer), 2), Some([198, 51, 100, 2].into()));
        assert_eq!(client_ip(&h, Some(peer), 5), Some([203, 0, 113, 7].into()));
        h.insert("x-forwarded-for", HeaderValue::from_static("not-an-ip"));
        assert_eq!(client_ip(&h, Some(peer), 1), Some(peer));
    }
}
