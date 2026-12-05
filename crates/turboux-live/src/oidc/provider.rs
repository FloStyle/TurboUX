//! Outbound calls to the provider: the discovery document, the key set (JWKS) and the token
//! endpoint.
//!
//! Every call has the timeout of the configuration, a size limit on the answer, and no
//! redirect. Provider URLs must be `https` (or `http` when the configured issuer is a loopback
//! development provider). The discovery document must name exactly the configured issuer.
//! Errors keep no URL and no answer text: they give a [`Refusal`] class only, so a log line
//! cannot carry a code or a token.

use std::sync::Arc;
use std::time::{Duration, Instant};

use jsonwebtoken::jwk::Jwk;
use serde_json::Value;
use tokio::sync::Mutex;

use crate::oidc::config::OidcConfig;
use crate::oidc::util::form;

/// Largest discovery document.
pub const MAX_DISCOVERY: usize = 64 * 1024;
/// Largest key set.
pub const MAX_JWKS: usize = 256 * 1024;
/// Largest token answer.
pub const MAX_TOKEN_ANSWER: usize = 64 * 1024;
/// Most keys read from a key set.
pub const MAX_KEYS: usize = 64;
/// Life of the cached discovery document and key set.
pub const CACHE_TTL: Duration = Duration::from_secs(3600);

/// Why a sign-in or a request was refused: the class that goes to the audit log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The discovery document is missing, malformed or names another issuer.
    Metadata,
    /// The provider did not answer in time.
    ProviderTimeout,
    /// The answer of the provider is larger than the limit.
    ProviderOversized,
    /// The provider cannot be reached or answered with a malformed document.
    ProviderUnreachable,
    /// The token endpoint refused the code or the refresh token (a replayed code, for example).
    TokenExchange,
    /// The callback carries an `error` from the provider (the user cancelled, for example).
    ProviderError,
    /// The `state` is unknown, used or expired.
    UnknownState,
    /// The browser that finishes the sign-in is not the one that started it.
    LoginBinding,
    /// The `iss` parameter of the callback names another issuer (mix-up).
    CallbackIssuer,
    /// The ID token is not a well-formed token or lacks a claim.
    Malformed,
    /// The algorithm is not an accepted asymmetric algorithm (`none`, HMAC, ...).
    Algorithm,
    /// No key of the key set has the key ID, even after a new fetch.
    UnknownKey,
    /// The signature does not verify.
    Signature,
    /// `iss` differs from the issuer.
    Issuer,
    /// `aud` does not hold the client ID.
    Audience,
    /// Several audiences and `azp` is not the client ID.
    AuthorizedParty,
    /// `exp` is in the past.
    Expired,
    /// `nbf` is in the future.
    NotYetValid,
    /// `iat` is in the future or too old.
    IssuedAt,
    /// `nonce` differs from the one of the sign-in.
    Nonce,
    /// `tid` is missing or not in the allow-list.
    Tenant,
    /// The token carries a link to the groups instead of the list (groups overage).
    GroupsOverage,
    /// No claim maps to a role and no default role is configured.
    NoRole,
    /// The subject of a refreshed token differs from the session user.
    SubjectChanged,
    /// Too many sign-in starts from one address.
    RateLimited,
}

impl Refusal {
    /// The reason class of the audit log.
    pub fn as_str(self) -> &'static str {
        match self {
            Refusal::Metadata => "metadata",
            Refusal::ProviderTimeout => "provider_timeout",
            Refusal::ProviderOversized => "provider_oversized",
            Refusal::ProviderUnreachable => "provider_unreachable",
            Refusal::TokenExchange => "token_exchange",
            Refusal::ProviderError => "provider_error",
            Refusal::UnknownState => "unknown_state",
            Refusal::LoginBinding => "login_binding",
            Refusal::CallbackIssuer => "callback_issuer",
            Refusal::Malformed => "malformed",
            Refusal::Algorithm => "algorithm",
            Refusal::UnknownKey => "unknown_key",
            Refusal::Signature => "signature",
            Refusal::Issuer => "issuer",
            Refusal::Audience => "audience",
            Refusal::AuthorizedParty => "azp",
            Refusal::Expired => "expired",
            Refusal::NotYetValid => "not_yet_valid",
            Refusal::IssuedAt => "issued_at",
            Refusal::Nonce => "nonce",
            Refusal::Tenant => "tenant",
            Refusal::GroupsOverage => "groups_overage",
            Refusal::NoRole => "no_role",
            Refusal::SubjectChanged => "subject_changed",
            Refusal::RateLimited => "rate_limited",
        }
    }
}

/// The parts of the discovery document that the service uses.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Metadata {
    /// `issuer`, equal to the configured issuer.
    pub issuer: String,
    /// `authorization_endpoint`.
    pub authorization_endpoint: String,
    /// `token_endpoint`.
    pub token_endpoint: String,
    /// `jwks_uri`.
    pub jwks_uri: String,
    /// `end_session_endpoint`, when the provider supports RP-initiated logout.
    pub end_session_endpoint: Option<String>,
    /// True when the provider sends `iss` in the authorization answer (RFC 9207).
    pub iss_parameter: bool,
    /// True when the token endpoint takes `client_secret_basic` (else `client_secret_post`).
    pub secret_basic: bool,
}

struct Cached<T> {
    value: Arc<T>,
    at: Instant,
}

/// Keys of the key set, by key ID.
#[derive(Debug, Default)]
pub struct KeySet {
    /// Keys with their key ID (`None` when the key has none).
    pub keys: Vec<(Option<String>, Jwk)>,
}

/// The token endpoint answer.
#[derive(Clone)]
pub struct TokenAnswer {
    /// `id_token`.
    pub id_token: Option<String>,
    /// `refresh_token`.
    pub refresh_token: Option<String>,
    /// `expires_in` of the access token, seconds.
    pub expires_in: Option<u64>,
}

impl std::fmt::Debug for TokenAnswer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TokenAnswer(..)")
    }
}

/// Client of one provider, with the caches.
pub struct Provider {
    cfg: Arc<OidcConfig>,
    http: reqwest::Client,
    meta: Mutex<Option<Cached<Metadata>>>,
    jwks: Mutex<Option<Cached<KeySet>>>,
}

impl std::fmt::Debug for Provider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Provider")
            .field("issuer", &self.cfg.issuer)
            .finish_non_exhaustive()
    }
}

fn classify(e: &reqwest::Error) -> Refusal {
    if e.is_timeout() {
        Refusal::ProviderTimeout
    } else {
        Refusal::ProviderUnreachable
    }
}

impl Provider {
    /// A client for the configuration. Fails when the TLS stack cannot start.
    pub fn new(cfg: Arc<OidcConfig>) -> Result<Provider, String> {
        let http = reqwest::Client::builder()
            .timeout(cfg.http_timeout)
            .connect_timeout(cfg.http_timeout)
            .redirect(reqwest::redirect::Policy::none())
            .https_only(!cfg.allows_http())
            .user_agent("turboux-live")
            .build()
            .map_err(|e| format!("HTTP client: {}", e.without_url()))?;
        Ok(Provider {
            cfg,
            http,
            meta: Mutex::new(None),
            jwks: Mutex::new(None),
        })
    }

    /// True when a URL of the provider follows the scheme rule.
    fn url_ok(&self, url: &str) -> bool {
        let Ok(u) = url::Url::parse(url) else {
            return false;
        };
        let host_ok = u.host().is_some() && u.username().is_empty() && u.password().is_none();
        host_ok
            && (u.scheme() == "https"
                || (u.scheme() == "http"
                    && self.cfg.allows_http()
                    && u.host()
                        .is_some_and(|h| crate::oidc::util::is_loopback_host(&h))))
    }

    /// Reads an answer body up to `limit` bytes.
    async fn body(resp: reqwest::Response, limit: usize) -> Result<Vec<u8>, Refusal> {
        if resp.content_length().is_some_and(|n| n > limit as u64) {
            return Err(Refusal::ProviderOversized);
        }
        let mut resp = resp;
        let mut out = Vec::new();
        loop {
            match resp.chunk().await {
                Ok(Some(chunk)) => {
                    if out.len() + chunk.len() > limit {
                        return Err(Refusal::ProviderOversized);
                    }
                    out.extend_from_slice(&chunk);
                }
                Ok(None) => return Ok(out),
                Err(e) => return Err(classify(&e)),
            }
        }
    }

    async fn get_json(&self, url: &str, limit: usize) -> Result<Value, Refusal> {
        if !self.url_ok(url) {
            return Err(Refusal::Metadata);
        }
        let resp = self
            .http
            .get(url)
            .header("accept", "application/json")
            .send()
            .await
            .map_err(|e| classify(&e))?;
        if !resp.status().is_success() {
            return Err(Refusal::ProviderUnreachable);
        }
        let bytes = Self::body(resp, limit).await?;
        serde_json::from_slice(&bytes).map_err(|_| Refusal::ProviderUnreachable)
    }

    /// The discovery document, from the cache when it is younger than [`CACHE_TTL`].
    pub async fn metadata(&self) -> Result<Arc<Metadata>, Refusal> {
        let mut slot = self.meta.lock().await;
        if let Some(c) = slot.as_ref() {
            if c.at.elapsed() < CACHE_TTL {
                return Ok(c.value.clone());
            }
        }
        let v = self
            .get_json(&self.cfg.discovery_url, MAX_DISCOVERY)
            .await?;
        let meta = Arc::new(self.parse_metadata(&v)?);
        *slot = Some(Cached {
            value: meta.clone(),
            at: Instant::now(),
        });
        Ok(meta)
    }

    /// True when a discovery document is cached (readiness).
    pub async fn ready(&self) -> bool {
        self.meta.lock().await.is_some()
    }

    fn parse_metadata(&self, v: &Value) -> Result<Metadata, Refusal> {
        let text = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_owned);
        let issuer = text("issuer").ok_or(Refusal::Metadata)?;
        // Strict match: a document that names another issuer is refused (mix-up defense).
        if issuer.trim_end_matches('/') != self.cfg.issuer {
            return Err(Refusal::Metadata);
        }
        let endpoint = |k: &str| -> Result<String, Refusal> {
            let u = text(k).ok_or(Refusal::Metadata)?;
            if self.url_ok(&u) {
                Ok(u)
            } else {
                Err(Refusal::Metadata)
            }
        };
        let end_session = match text("end_session_endpoint") {
            Some(u) if self.url_ok(&u) => Some(u),
            Some(_) => return Err(Refusal::Metadata),
            None => None,
        };
        let methods = v.get("token_endpoint_auth_methods_supported");
        let secret_basic = methods
            .and_then(Value::as_array)
            .is_none_or(|a| a.iter().any(|m| m.as_str() == Some("client_secret_basic")));
        Ok(Metadata {
            issuer,
            authorization_endpoint: endpoint("authorization_endpoint")?,
            token_endpoint: endpoint("token_endpoint")?,
            jwks_uri: endpoint("jwks_uri")?,
            end_session_endpoint: end_session,
            iss_parameter: v
                .get("authorization_response_iss_parameter_supported")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            secret_basic,
        })
    }

    /// The key set. With `refetch`, a new fetch happens when the cached set is older than the
    /// minimum refresh time (an unknown key ID: the provider may have rotated its keys).
    pub async fn keys(&self, refetch: bool) -> Result<Arc<KeySet>, Refusal> {
        let meta = self.metadata().await?;
        let mut slot = self.jwks.lock().await;
        if let Some(c) = slot.as_ref() {
            let age = c.at.elapsed();
            let fresh = age < CACHE_TTL;
            let may_refetch = age >= self.cfg.jwks_min_refresh;
            if fresh && !(refetch && may_refetch) {
                return Ok(c.value.clone());
            }
        }
        let v = self.get_json(&meta.jwks_uri, MAX_JWKS).await?;
        let list = v
            .get("keys")
            .and_then(Value::as_array)
            .ok_or(Refusal::ProviderUnreachable)?;
        let mut set = KeySet::default();
        for k in list.iter().take(MAX_KEYS) {
            // A key of an unknown type is skipped; the other keys stay usable.
            if let Ok(jwk) = serde_json::from_value::<Jwk>(k.clone()) {
                set.keys.push((jwk.common.key_id.clone(), jwk));
            }
        }
        let set = Arc::new(set);
        *slot = Some(Cached {
            value: set.clone(),
            at: Instant::now(),
        });
        Ok(set)
    }

    /// Posts a form to the token endpoint and reads the answer.
    async fn token_call<'a>(
        &'a self,
        pairs: &mut Vec<(&'a str, &'a str)>,
    ) -> Result<TokenAnswer, Refusal> {
        let meta = self.metadata().await?;
        let mut req = self
            .http
            .post(&meta.token_endpoint)
            .header("content-type", "application/x-www-form-urlencoded")
            .header("accept", "application/json");
        let id = self.cfg.client_id.as_str();
        match &self.cfg.client_secret {
            Some(secret) if meta.secret_basic => {
                // RFC 6749 section 2.3.1: both parts are form-encoded before the base64 step.
                let user = crate::oidc::util::url_encode(id);
                let pass = crate::oidc::util::url_encode(secret.expose());
                req = req.basic_auth(user, Some(pass));
            }
            Some(secret) => {
                pairs.push(("client_id", id));
                pairs.push(("client_secret", secret.expose()));
            }
            None => pairs.push(("client_id", id)),
        }
        let resp = req
            .body(form(pairs))
            .send()
            .await
            .map_err(|e| classify(&e))?;
        let ok = resp.status().is_success();
        let bytes = Self::body(resp, MAX_TOKEN_ANSWER).await?;
        if !ok {
            return Err(Refusal::TokenExchange);
        }
        let v: Value = serde_json::from_slice(&bytes).map_err(|_| Refusal::TokenExchange)?;
        let text = |k: &str| {
            v.get(k)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 16 * 1024)
                .map(str::to_owned)
        };
        Ok(TokenAnswer {
            id_token: text("id_token"),
            refresh_token: text("refresh_token"),
            expires_in: v.get("expires_in").and_then(Value::as_u64),
        })
    }

    /// Exchanges an authorization code (with the PKCE verifier and the exact redirect URI).
    pub async fn exchange_code(&self, code: &str, verifier: &str) -> Result<TokenAnswer, Refusal> {
        let redirect = self.cfg.public_url.redirect_uri();
        let mut pairs = vec![
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirect.as_str()),
            ("code_verifier", verifier),
        ];
        self.token_call(&mut pairs).await
    }

    /// Uses a refresh token.
    pub async fn refresh(&self, refresh_token: &str) -> Result<TokenAnswer, Refusal> {
        let scope = self.cfg.scopes.join(" ");
        let mut pairs = vec![
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("scope", scope.as_str()),
        ];
        self.token_call(&mut pairs).await
    }
}
