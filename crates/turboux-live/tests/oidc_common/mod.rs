//! Test support of the hosted sign-in: an in-process mock `OpenID` Connect provider, the
//! hosted standalone server on a free port, and a small browser with a cookie jar.
//!
//! The mock provider generates its signing keys and its client secret at run time, so no key
//! or secret is in the tree. It auto-approves one configured user and can inject faults.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic,
    dead_code
)]

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{
    EcdsaKeyPair, KeyPair, RsaKeyPair, ECDSA_P256_SHA256_FIXED_SIGNING, RSA_PKCS1_SHA256,
};
use axum::extract::{Request, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use base64::Engine as _;
use serde_json::{json, Value};
use sha2::Digest;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use turboux_live::oidc::config::{OidcConfig, PublicUrl, RoleMap};
use turboux_live::standalone::{self, Args, AuthSetup, Running};

pub fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn random(n: usize) -> String {
    let mut b = vec![0u8; n];
    aws_lc_rs::rand::fill(&mut b).unwrap();
    b64(&b)
}

pub const CLIENT_ID: &str = "turboux-test-client";
pub const PROJECT: &str = "demo.mini";

/// A fault that the mock provider injects.
#[derive(Clone, Debug, PartialEq)]
pub enum Fault {
    None,
    WrongIssuer,
    WrongAudience,
    Expired,
    NotYetValid,
    BadSignature,
    AlgNone,
    /// HS256 with the RSA public key bytes as the secret (algorithm confusion).
    HmacWithPublicKey,
    NonceMismatch,
    /// Several audiences and no `azp`.
    ExtraAudienceNoAzp,
    /// A key ID that is not in the key set.
    UnknownKid,
    SlowToken,
    OversizedToken,
    OversizedJwks,
    /// The discovery document names another issuer.
    DiscoveryIssuer,
    /// The callback carries another `iss`.
    CallbackIss,
    /// The token endpoint refuses the refresh token.
    RefreshFails,
    /// The authorization answer is `error=access_denied`.
    Denied,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Alg {
    Es256,
    Rs256,
}

struct SigningKey {
    kid: String,
    alg: Alg,
    ec: Option<EcdsaKeyPair>,
    rsa: Option<RsaKeyPair>,
}

impl SigningKey {
    fn new(alg: Alg) -> SigningKey {
        let kid = format!("k-{}", random(6));
        match alg {
            Alg::Es256 => SigningKey {
                kid,
                alg,
                ec: Some(EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap()),
                rsa: None,
            },
            Alg::Rs256 => SigningKey {
                kid,
                alg,
                ec: None,
                rsa: Some(RsaKeyPair::generate(aws_lc_rs::rsa::KeySize::Rsa2048).unwrap()),
            },
        }
    }

    fn jwk(&self) -> Value {
        match self.alg {
            Alg::Es256 => {
                let p = self.ec.as_ref().unwrap().public_key().as_ref().to_vec();
                json!({ "kty": "EC", "crv": "P-256", "use": "sig", "alg": "ES256", "kid": self.kid,
                        "x": b64(&p[1..33]), "y": b64(&p[33..65]) })
            }
            Alg::Rs256 => {
                let k = self.rsa.as_ref().unwrap().public_key();
                json!({ "kty": "RSA", "use": "sig", "alg": "RS256", "kid": self.kid,
                        "n": b64(k.modulus().big_endian_without_leading_zero()),
                        "e": b64(k.exponent().big_endian_without_leading_zero()) })
            }
        }
    }

    fn public_bytes(&self) -> Vec<u8> {
        match self.alg {
            Alg::Es256 => self.ec.as_ref().unwrap().public_key().as_ref().to_vec(),
            Alg::Rs256 => self.rsa.as_ref().unwrap().public_key().as_ref().to_vec(),
        }
    }

    fn sign(&self, header: &Value, claims: &Value) -> String {
        let msg = format!(
            "{}.{}",
            b64(header.to_string().as_bytes()),
            b64(claims.to_string().as_bytes())
        );
        let sig = match self.alg {
            Alg::Es256 => self
                .ec
                .as_ref()
                .unwrap()
                .sign(&SystemRandom::new(), msg.as_bytes())
                .unwrap()
                .as_ref()
                .to_vec(),
            Alg::Rs256 => {
                let k = self.rsa.as_ref().unwrap();
                let mut out = vec![0u8; k.public_modulus_len()];
                k.sign(
                    &RSA_PKCS1_SHA256,
                    &SystemRandom::new(),
                    msg.as_bytes(),
                    &mut out,
                )
                .unwrap();
                out
            }
        };
        format!("{msg}.{}", b64(&sig))
    }
}

struct Grant {
    nonce: String,
    challenge: String,
    redirect_uri: String,
    used: bool,
}

/// What the mock provider does. Tests change it between sign-ins.
#[derive(Clone, Debug)]
pub struct Behavior {
    /// Claims of the user (merged into every ID token).
    pub claims: Value,
    pub fault: Fault,
    /// Give a refresh token.
    pub refresh: bool,
    /// Advertise RP-initiated logout.
    pub end_session: bool,
    /// Lifetime of an ID token, seconds.
    pub token_life: u64,
}

impl Default for Behavior {
    fn default() -> Self {
        Behavior {
            claims: json!({ "sub": "user-1", "oid": "oid-1", "tid": "tenant-1", "name": "Test User", "roles": ["TurboUX.Editor"] }),
            fault: Fault::None,
            refresh: true,
            end_session: true,
            token_life: 300,
        }
    }
}

pub struct MockState {
    pub issuer: String,
    pub secret: String,
    pub behavior: Mutex<Behavior>,
    keys: Mutex<Vec<SigningKey>>,
    grants: Mutex<HashMap<String, Grant>>,
    refresh_tokens: Mutex<HashMap<String, String>>,
    /// Every code, token and secret value that the mock gave out (for the secret search).
    pub handed_out: Mutex<Vec<String>>,
    pub jwks_fetches: Mutex<u32>,
}

impl MockState {
    pub fn set(&self, f: impl FnOnce(&mut Behavior)) {
        f(&mut self.behavior.lock().unwrap());
    }

    /// Replaces the signing key (key rotation): the old key leaves the key set.
    pub fn rotate(&self, alg: Alg) {
        let mut k = self.keys.lock().unwrap();
        k.clear();
        k.push(SigningKey::new(alg));
    }

    fn note(&self, v: &str) {
        self.handed_out.lock().unwrap().push(v.to_owned());
    }

    fn id_token(&self, nonce: Option<&str>) -> String {
        let b = self.behavior.lock().unwrap().clone();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let mut c = json!({
            "iss": self.issuer, "aud": CLIENT_ID, "iat": now, "exp": now + b.token_life,
            "nbf": now,
        });
        if let Some(n) = nonce {
            c["nonce"] = json!(n);
        }
        if let Value::Object(extra) = &b.claims {
            for (k, v) in extra {
                c[k] = v.clone();
            }
        }
        match b.fault {
            Fault::WrongIssuer => c["iss"] = json!("http://127.0.0.1:1/other"),
            Fault::WrongAudience => c["aud"] = json!("another-client"),
            Fault::Expired => {
                c["exp"] = json!(now - 3600);
                c["iat"] = json!(now - 100);
            }
            Fault::NotYetValid => c["nbf"] = json!(now + 3600),
            Fault::NonceMismatch => c["nonce"] = json!("not-the-nonce"),
            Fault::ExtraAudienceNoAzp => c["aud"] = json!([CLIENT_ID, "another-client"]),
            _ => {}
        }
        let keys = self.keys.lock().unwrap();
        let key = keys.last().unwrap();
        let alg_name = if key.alg == Alg::Es256 {
            "ES256"
        } else {
            "RS256"
        };
        let mut header = json!({ "alg": alg_name, "typ": "JWT", "kid": key.kid });
        let token = match b.fault {
            Fault::AlgNone => {
                header = json!({ "alg": "none", "typ": "JWT" });
                format!(
                    "{}.{}.",
                    b64(header.to_string().as_bytes()),
                    b64(c.to_string().as_bytes())
                )
            }
            Fault::HmacWithPublicKey => {
                header = json!({ "alg": "HS256", "typ": "JWT", "kid": key.kid });
                let msg = format!(
                    "{}.{}",
                    b64(header.to_string().as_bytes()),
                    b64(c.to_string().as_bytes())
                );
                let k =
                    aws_lc_rs::hmac::Key::new(aws_lc_rs::hmac::HMAC_SHA256, &key.public_bytes());
                let tag = aws_lc_rs::hmac::sign(&k, msg.as_bytes());
                format!("{msg}.{}", b64(tag.as_ref()))
            }
            Fault::BadSignature => {
                let t = key.sign(&header, &c);
                // Sign one set of claims, send another.
                let mut parts: Vec<String> = t.split('.').map(str::to_owned).collect();
                let mut other = c.clone();
                other["roles"] = json!(["TurboUX.Owner"]);
                parts[1] = b64(other.to_string().as_bytes());
                parts.join(".")
            }
            Fault::UnknownKid => {
                header["kid"] = json!("k-not-published");
                key.sign(&header, &c)
            }
            _ => key.sign(&header, &c),
        };
        self.note(&token);
        token
    }
}

pub struct Mock {
    pub issuer: String,
    pub addr: SocketAddr,
    pub state: Arc<MockState>,
    stop: tokio::sync::watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}

impl Mock {
    pub async fn start(alg: Alg) -> Mock {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let issuer = format!("http://{addr}");
        let state = Arc::new(MockState {
            issuer: issuer.clone(),
            secret: format!("test-{}", random(24)),
            behavior: Mutex::new(Behavior::default()),
            keys: Mutex::new(vec![SigningKey::new(alg)]),
            grants: Mutex::new(HashMap::new()),
            refresh_tokens: Mutex::new(HashMap::new()),
            handed_out: Mutex::new(Vec::new()),
            jwks_fetches: Mutex::new(0),
        });
        state.note(&state.secret.clone());
        let app = Router::new()
            .route("/.well-known/openid-configuration", get(discovery))
            .route("/authorize", get(authorize))
            .route("/token", post(token))
            .route("/jwks", get(jwks))
            .route("/logout", get(|| async { "signed out" }))
            .with_state(state.clone());
        let (stop, mut rx) = tokio::sync::watch::channel(false);
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = rx.wait_for(|v| *v).await;
                })
                .await;
        });
        Mock {
            issuer,
            addr,
            state,
            stop,
            task,
        }
    }

    pub async fn stop(self) {
        let _ = self.stop.send(true);
        let _ = self.task.await;
    }
}

fn jr(v: Value) -> Response {
    jr_status(StatusCode::OK, v)
}

fn jr_status(status: StatusCode, v: Value) -> Response {
    (
        status,
        [(header::CONTENT_TYPE, "application/json")],
        v.to_string(),
    )
        .into_response()
}

fn big(n: usize) -> String {
    "x".repeat(n)
}

async fn discovery(State(s): State<Arc<MockState>>) -> Response {
    let b = s.behavior.lock().unwrap().clone();
    let iss = if b.fault == Fault::DiscoveryIssuer {
        "http://127.0.0.1:1/other".to_owned()
    } else {
        s.issuer.clone()
    };
    let mut doc = json!({
        "issuer": iss,
        "authorization_endpoint": format!("{}/authorize", s.issuer),
        "token_endpoint": format!("{}/token", s.issuer),
        "jwks_uri": format!("{}/jwks", s.issuer),
        "response_types_supported": ["code"],
        "id_token_signing_alg_values_supported": ["ES256", "RS256"],
        "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
    });
    if b.end_session {
        doc["end_session_endpoint"] = json!(format!("{}/logout", s.issuer));
    }
    jr(doc)
}

async fn jwks(State(s): State<Arc<MockState>>) -> Response {
    *s.jwks_fetches.lock().unwrap() += 1;
    if s.behavior.lock().unwrap().fault == Fault::OversizedJwks {
        return jr(json!({ "keys": [], "pad": big(300 * 1024) }));
    }
    let keys: Vec<Value> = s.keys.lock().unwrap().iter().map(SigningKey::jwk).collect();
    jr(json!({ "keys": keys }))
}

fn query(req: &Request) -> HashMap<String, String> {
    axum::extract::Query::<HashMap<String, String>>::try_from_uri(req.uri())
        .map(|q| q.0)
        .unwrap_or_default()
}

async fn authorize(State(s): State<Arc<MockState>>, req: Request) -> Response {
    let q = query(&req);
    let ok = q.get("response_type").map(String::as_str) == Some("code")
        && q.get("client_id").map(String::as_str) == Some(CLIENT_ID)
        && q.get("code_challenge_method").map(String::as_str) == Some("S256")
        && q.get("scope")
            .is_some_and(|s| s.split(' ').any(|x| x == "openid"))
        && q.contains_key("state")
        && q.contains_key("nonce")
        && q.contains_key("code_challenge");
    if !ok {
        return (StatusCode::BAD_REQUEST, "bad authorization request").into_response();
    }
    let redirect_uri = q["redirect_uri"].clone();
    let fault = s.behavior.lock().unwrap().fault.clone();
    let iss = if fault == Fault::CallbackIss {
        "http://127.0.0.1:1/other".to_owned()
    } else {
        s.issuer.clone()
    };
    let enc = |v: &str| turboux_live::oidc::util::url_encode(v);
    let location = if fault == Fault::Denied {
        format!(
            "{redirect_uri}?error=access_denied&state={}&iss={}",
            enc(&q["state"]),
            enc(&iss)
        )
    } else {
        let code = format!("code-{}", random(24));
        s.note(&code);
        s.grants.lock().unwrap().insert(
            code.clone(),
            Grant {
                nonce: q["nonce"].clone(),
                challenge: q["code_challenge"].clone(),
                redirect_uri: redirect_uri.clone(),
                used: false,
            },
        );
        format!(
            "{redirect_uri}?code={}&state={}&iss={}",
            enc(&code),
            enc(&q["state"]),
            enc(&iss)
        )
    };
    (StatusCode::FOUND, [(header::LOCATION, location)]).into_response()
}

fn form_of(body: &[u8]) -> HashMap<String, String> {
    serde_urlencoded_like(std::str::from_utf8(body).unwrap_or(""))
}

fn serde_urlencoded_like(text: &str) -> HashMap<String, String> {
    let uri: axum::http::Uri = format!("/?{text}").parse().unwrap_or_default();
    axum::extract::Query::<HashMap<String, String>>::try_from_uri(&uri)
        .map(|q| q.0)
        .unwrap_or_default()
}

fn bad_grant() -> Response {
    jr_status(StatusCode::BAD_REQUEST, json!({ "error": "invalid_grant" }))
}

async fn token(State(s): State<Arc<MockState>>, req: Request) -> Response {
    let basic = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let body = axum::body::to_bytes(req.into_body(), 64 * 1024)
        .await
        .unwrap_or_default();
    let f = form_of(&body);
    let b = s.behavior.lock().unwrap().clone();
    // Client authentication: basic (form-encoded parts) or post.
    let client_ok = match basic {
        Some(h) => {
            let raw = h.strip_prefix("Basic ").unwrap_or("");
            let dec = base64::engine::general_purpose::STANDARD
                .decode(raw)
                .unwrap_or_default();
            String::from_utf8_lossy(&dec) == format!("{CLIENT_ID}:{}", s.secret)
        }
        None => {
            f.get("client_id").map(String::as_str) == Some(CLIENT_ID)
                && f.get("client_secret") == Some(&s.secret)
        }
    };
    if !client_ok {
        return jr_status(
            StatusCode::UNAUTHORIZED,
            json!({ "error": "invalid_client" }),
        );
    }
    if b.fault == Fault::SlowToken {
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
    if b.fault == Fault::OversizedToken {
        return jr(json!({ "id_token": big(100 * 1024) }));
    }
    let nonce = match f.get("grant_type").map(String::as_str) {
        Some("authorization_code") => {
            let mut grants = s.grants.lock().unwrap();
            let Some(g) = grants.get_mut(f.get("code").map_or("", String::as_str)) else {
                return bad_grant();
            };
            // A code works once (replay refused).
            if g.used {
                return bad_grant();
            }
            g.used = true;
            let verifier = f.get("code_verifier").cloned().unwrap_or_default();
            let challenge = b64(&sha2::Sha256::digest(verifier.as_bytes()));
            if challenge != g.challenge || f.get("redirect_uri") != Some(&g.redirect_uri) {
                return bad_grant();
            }
            Some(g.nonce.clone())
        }
        Some("refresh_token") => {
            if b.fault == Fault::RefreshFails {
                return bad_grant();
            }
            let rt = f.get("refresh_token").cloned().unwrap_or_default();
            if s.refresh_tokens.lock().unwrap().remove(&rt).is_none() {
                return bad_grant();
            }
            None
        }
        _ => return bad_grant(),
    };
    let id_token = s.id_token(nonce.as_deref());
    let mut answer = json!({ "token_type": "Bearer", "expires_in": 3600, "id_token": id_token,
                             "access_token": format!("at-{}", random(24)) });
    s.note(answer["access_token"].as_str().unwrap());
    if b.refresh {
        let rt = format!("rt-{}", random(24));
        s.note(&rt);
        s.refresh_tokens
            .lock()
            .unwrap()
            .insert(rt.clone(), "user".into());
        answer["refresh_token"] = json!(rt);
    }
    jr(answer)
}

// ---------------------------------------------------------------------------------------------
// The hosted server and the browser.

pub struct Hosted {
    pub run: Running,
    pub addr: SocketAddr,
    pub origin: String,
    pub project: PathBuf,
    pub data: PathBuf,
    pub mock: Mock,
}

impl Hosted {
    pub async fn stop(self) {
        let _ = self.run.stop().await;
        self.mock.stop().await;
        let _ = std::fs::remove_dir_all(&self.project);
        let _ = std::fs::remove_dir_all(&self.data);
    }

    pub fn audit(&self) -> Vec<Value> {
        if let Some(o) = &self.run.oidc {
            o.audit().flush();
        }
        std::fs::read_to_string(self.data.join("audit").join("auth.jsonl"))
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect()
    }

    pub fn audit_text(&self) -> String {
        if let Some(o) = &self.run.oidc {
            o.audit().flush();
        }
        std::fs::read_to_string(self.data.join("audit").join("auth.jsonl")).unwrap_or_default()
    }

    /// Reasons of the `sign_in_refused` lines.
    pub fn refusals(&self) -> Vec<String> {
        self.audit()
            .iter()
            .filter(|l| l["event"] == "sign_in_refused")
            .map(|l| l["reason"].as_str().unwrap_or("").to_owned())
            .collect()
    }

    pub fn browser(&self) -> Browser {
        Browser {
            addr: self.addr,
            host: self.addr.to_string(),
            origin: self.origin.clone(),
            jar: HashMap::new(),
        }
    }
}

pub fn role_map() -> RoleMap {
    RoleMap::parse(
        r#"{ "roles": { "TurboUX.Viewer": "viewer", "TurboUX.Commenter": "commenter",
             "TurboUX.Editor": "editor", "TurboUX.Owner": "owner" },
             "groups": { "group-editors": "editor" } }"#,
    )
    .unwrap()
}

static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn temp(tag: &str) -> PathBuf {
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let d = std::env::temp_dir().join(format!(
        "turboux-oidc-{tag}-{}-{n}-{}",
        std::process::id(),
        random(4)
    ));
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// Starts a mock provider and the hosted server. `tweak` changes the configuration.
pub async fn hosted(alg: Alg, tweak: impl FnOnce(&mut OidcConfig)) -> Hosted {
    hosted_with(alg, |_| {}, tweak).await
}

/// [`hosted`] with a setup of the mock provider before the service starts (a fault of the
/// discovery document, for example).
pub async fn hosted_with(
    alg: Alg,
    setup: impl FnOnce(&MockState),
    tweak: impl FnOnce(&mut OidcConfig),
) -> Hosted {
    let mock = Mock::start(alg).await;
    setup(&mock.state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let origin = format!("http://{addr}");
    let mut cfg = OidcConfig::new(&mock.issuer, CLIENT_ID, PublicUrl::parse(&origin).unwrap());
    cfg.client_secret = Some(turboux_live::oidc::config::Secret::new(
        mock.state.secret.clone(),
    ));
    cfg.role_map = role_map();
    cfg.jwks_min_refresh = Duration::from_millis(0);
    cfg.http_timeout = Duration::from_secs(2);
    tweak(&mut cfg);
    let project = crate::common::fixture();
    let data = temp("data");
    let args = Args {
        projects: vec![project.clone()],
        host: "127.0.0.1".to_owned(),
        port: 0,
        data_root: Some(data.clone()),
        ..Args::default()
    };
    let run = standalone::start_with(&args, AuthSetup::Oidc(Box::new(cfg)), Some(listener))
        .await
        .unwrap();
    Hosted {
        run,
        addr,
        origin,
        project,
        data,
        mock,
    }
}

/// A browser: one connection per request, a cookie jar, the `Origin` of the service on
/// state-changing requests (as a browser sends it).
pub struct Browser {
    pub addr: SocketAddr,
    pub host: String,
    pub origin: String,
    pub jar: HashMap<String, String>,
}

pub type Reply = crate::common::Reply;

pub async fn raw(
    addr: SocketAddr,
    host: &str,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &[u8],
) -> Reply {
    let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
    let mut head = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nContent-Length: {}\r\n",
        body.len()
    );
    for (k, v) in headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).await.unwrap();
    let _ = stream.write_all(body).await;
    let mut out = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(30), stream.read_to_end(&mut out)).await;
    crate::common::parse(&out)
}

/// All `Set-Cookie` values of a reply.
pub fn set_cookies(r: &Reply) -> Vec<String> {
    r.headers
        .iter()
        .filter(|(k, _)| k.eq_ignore_ascii_case("set-cookie"))
        .map(|(_, v)| v.clone())
        .collect()
}

impl Browser {
    pub fn cookie_header(&self) -> String {
        self.jar
            .iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("; ")
    }

    pub async fn send(
        &mut self,
        method: &str,
        path: &str,
        headers: &[(&str, &str)],
        body: &[u8],
    ) -> Reply {
        let cookie = self.cookie_header();
        let mut h: Vec<(&str, &str)> = headers.to_vec();
        if !cookie.is_empty() {
            h.push(("Cookie", &cookie));
        }
        let origin = self.origin.clone();
        if method != "GET"
            && method != "HEAD"
            && !headers
                .iter()
                .any(|(k, _)| k.eq_ignore_ascii_case("origin"))
        {
            h.push(("Origin", &origin));
        }
        let r = raw(self.addr, &self.host, method, path, &h, body).await;
        for c in set_cookies(&r) {
            let first = c.split(';').next().unwrap_or("");
            if let Some((k, v)) = first.split_once('=') {
                if c.contains("Max-Age=0") {
                    self.jar.remove(k);
                } else {
                    self.jar.insert(k.to_owned(), v.to_owned());
                }
            }
        }
        r
    }

    pub async fn get(&mut self, path: &str) -> Reply {
        self.send("GET", path, &[], b"").await
    }

    /// A JSON write with the CSRF token.
    pub async fn post_json(&mut self, path: &str, csrf: &str, body: &Value) -> Reply {
        let text = body.to_string();
        self.send(
            "POST",
            path,
            &[
                ("Content-Type", "application/json"),
                ("X-TurboUX-CSRF", csrf),
            ],
            text.as_bytes(),
        )
        .await
    }

    /// Runs the sign-in: `/auth/login`, the mock authorization, `/auth/callback`. Returns the
    /// reply of the callback.
    pub async fn sign_in(&mut self, mock: &Mock, return_to: Option<&str>) -> Reply {
        let path = match return_to {
            Some(r) => format!(
                "/auth/login?return_to={}",
                turboux_live::oidc::util::url_encode(r)
            ),
            None => "/auth/login".to_owned(),
        };
        let r = self.get(&path).await;
        if r.status != 302 {
            return r;
        }
        self.follow_provider(mock, &r).await
    }

    /// From the redirect of `/auth/login`: the mock authorization, then the callback.
    pub async fn follow_provider(&mut self, mock: &Mock, login: &Reply) -> Reply {
        let loc = login.header("location").unwrap().to_owned();
        let at = loc
            .strip_prefix(&mock.issuer)
            .expect("authorize URL at the mock");
        let a = raw(mock.addr, &mock.addr.to_string(), "GET", at, &[], b"").await;
        assert_eq!(a.status, 302, "{}", a.text());
        let back = a.header("location").unwrap().to_owned();
        let cb = back
            .strip_prefix(&self.origin)
            .expect("callback at the service");
        self.get(cb).await
    }

    /// `GET /api/session` and the CSRF token.
    pub async fn csrf(&mut self) -> String {
        let r = self.get("/api/session").await;
        assert_eq!(r.status, 200, "{}", r.text());
        r.json()["csrf"].as_str().unwrap().to_owned()
    }
}
