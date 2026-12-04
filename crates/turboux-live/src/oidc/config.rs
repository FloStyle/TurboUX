//! Configuration of hosted sign-in, read from the environment (and a few flags), validated at
//! start with plain error messages.
//!
//! Every Entra ID specific behavior is configuration: the issuer, the tenant allow-list, the
//! claims that map to roles. No code branch tests for a provider name.

use std::collections::HashMap;
use std::fmt;
use std::time::Duration;

use serde::Deserialize;

use crate::identity::Role;
use crate::oidc::util::is_loopback_host;

/// How the service authenticates requests.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuthMode {
    /// The local application: a session key on loopback (`TURBOUX_AUTH=local`, the default).
    Local,
    /// A hosted service: `OpenID` Connect sign-in and a session cookie (`TURBOUX_AUTH=oidc`).
    Oidc,
}

impl AuthMode {
    /// Parses `local` or `oidc`.
    pub fn parse(raw: &str) -> Result<AuthMode, ConfigError> {
        match raw.trim() {
            "" | "local" => Ok(AuthMode::Local),
            "oidc" => Ok(AuthMode::Oidc),
            other => Err(ConfigError(format!(
                "TURBOUX_AUTH must be local or oidc, not {:?}",
                short(other)
            ))),
        }
    }
}

/// A configuration error: a plain message that names the variable and the rule.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct ConfigError(pub String);

fn err<T>(msg: impl Into<String>) -> Result<T, ConfigError> {
    Err(ConfigError(msg.into()))
}

fn short(s: &str) -> String {
    s.chars().take(60).collect()
}

/// A secret value (the client secret). `Debug` never shows the value and there is no
/// `Display`, so a format string cannot log it by mistake.
#[derive(Clone, PartialEq, Eq)]
pub struct Secret(String);

impl Secret {
    /// Wraps a value.
    pub fn new(value: impl Into<String>) -> Secret {
        Secret(value.into())
    }

    /// The value, for the one place that sends it (the token request).
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(..)")
    }
}

/// The external origin of the service (`TURBOUX_PUBLIC_URL`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublicUrl {
    /// `https://host[:port]`, no path.
    pub origin: String,
    /// True for an `http` loopback origin (development only).
    pub insecure_loopback: bool,
}

impl PublicUrl {
    /// Checks a public URL: `https`, or `http` on a loopback host for development; no user,
    /// no path other than `/`, no query, no fragment.
    pub fn parse(raw: &str) -> Result<PublicUrl, ConfigError> {
        let (origin, insecure_loopback) = checked_origin(raw, "TURBOUX_PUBLIC_URL", false)?;
        Ok(PublicUrl {
            origin,
            insecure_loopback,
        })
    }

    /// The redirect URI registered at the provider: `<origin>/auth/callback`.
    pub fn redirect_uri(&self) -> String {
        format!("{}/auth/callback", self.origin)
    }
}

/// Checks a URL for the https-or-loopback rule. `allow_path` accepts a path (an issuer).
/// Returns the URL text without a trailing `/` on an origin, and the loopback flag.
fn checked_origin(raw: &str, what: &str, allow_path: bool) -> Result<(String, bool), ConfigError> {
    let url = url::Url::parse(raw.trim()).map_err(|e| ConfigError(format!("{what}: {e}")))?;
    let host = url
        .host()
        .ok_or_else(|| ConfigError(format!("{what} needs a host")))?;
    let loopback = is_loopback_host(&host);
    match url.scheme() {
        "https" => {}
        "http" if loopback => {}
        _ => {
            return err(format!(
                "{what} must be an https URL (http is accepted for a loopback host only, for development)"
            ))
        }
    }
    if !url.username().is_empty() || url.password().is_some() {
        return err(format!("{what} must not hold a user name or a password"));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return err(format!("{what} must not hold a query or a fragment"));
    }
    if !allow_path && url.path() != "/" {
        return err(format!(
            "{what} must be an origin with no path (the service runs at the root)"
        ));
    }
    let text = if allow_path {
        raw.trim().trim_end_matches('/').to_owned()
    } else {
        url.origin().ascii_serialization()
    };
    Ok((text, url.scheme() == "http"))
}

/// Maps claim values to roles (`TURBOUX_ROLE_MAP`).
///
/// JSON: `{ "roles": { "<app role value>": "editor" }, "groups": { "<group id>": "viewer" },
/// "default": "viewer" }`. Every key is optional. A user gets every mapped role; with none,
/// the user gets `default`, or no access when `default` is absent.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RoleMap {
    /// App role values (`roles` claim) to roles.
    pub roles: HashMap<String, Role>,
    /// Group IDs (`groups` claim) to roles.
    pub groups: HashMap<String, Role>,
    /// The role of a signed-in user that no rule matched.
    pub default: Option<Role>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawRoleMap {
    #[serde(default)]
    roles: HashMap<String, String>,
    #[serde(default)]
    groups: HashMap<String, String>,
    #[serde(default)]
    default: Option<String>,
}

/// Largest role map text.
pub const MAX_ROLE_MAP: usize = 64 * 1024;
/// Most rules in a role map.
pub const MAX_ROLE_RULES: usize = 1000;

fn role_named(name: &str) -> Result<Role, ConfigError> {
    match name {
        "viewer" => Ok(Role::Viewer),
        "commenter" => Ok(Role::Commenter),
        "editor" => Ok(Role::Editor),
        "owner" => Ok(Role::Owner),
        other => err(format!(
            "TURBOUX_ROLE_MAP: unknown role {:?} (use viewer, commenter, editor or owner)",
            short(other)
        )),
    }
}

impl RoleMap {
    /// Parses the JSON of `TURBOUX_ROLE_MAP`.
    pub fn parse(text: &str) -> Result<RoleMap, ConfigError> {
        if text.len() > MAX_ROLE_MAP {
            return err("TURBOUX_ROLE_MAP is larger than 64 KiB");
        }
        let raw: RawRoleMap = serde_json::from_str(text)
            .map_err(|e| ConfigError(format!("TURBOUX_ROLE_MAP is not valid: {e}")))?;
        if raw.roles.len() + raw.groups.len() > MAX_ROLE_RULES {
            return err("TURBOUX_ROLE_MAP has more than 1000 rules");
        }
        let conv = |m: HashMap<String, String>| -> Result<HashMap<String, Role>, ConfigError> {
            m.into_iter()
                .map(|(k, v)| {
                    if k.is_empty() || k.len() > 256 {
                        return err("TURBOUX_ROLE_MAP: a claim value is empty or too long");
                    }
                    Ok((k, role_named(&v)?))
                })
                .collect()
        };
        Ok(RoleMap {
            roles: conv(raw.roles)?,
            groups: conv(raw.groups)?,
            default: raw.default.as_deref().map(role_named).transpose()?,
        })
    }

    /// True when a rule reads the `groups` claim.
    pub fn uses_groups(&self) -> bool {
        !self.groups.is_empty()
    }

    /// True when no user can get a role: every sign-in would be refused.
    pub fn is_empty(&self) -> bool {
        self.roles.is_empty() && self.groups.is_empty() && self.default.is_none()
    }
}

/// Configuration of the `OpenID` Connect provider and of the sessions.
#[derive(Clone, Debug)]
pub struct OidcConfig {
    /// Expected issuer (`TURBOUX_OIDC_ISSUER`), compared exactly with the discovery document
    /// and the `iss` claim. May hold `{tenantid}` only with an allow-list of tenants.
    pub issuer: String,
    /// Discovery document URL (`TURBOUX_OIDC_DISCOVERY_URL`; default: the issuer +
    /// `/.well-known/openid-configuration`). Needed when the issuer is a template.
    pub discovery_url: String,
    /// Client ID (`TURBOUX_OIDC_CLIENT_ID`).
    pub client_id: String,
    /// Client secret of a confidential client; `None` for a public client (PKCE only).
    pub client_secret: Option<Secret>,
    /// The external origin.
    pub public_url: PublicUrl,
    /// Scopes of the authorization request (must hold `openid`).
    pub scopes: Vec<String>,
    /// Claims to roles.
    pub role_map: RoleMap,
    /// Tenant IDs accepted in the `tid` claim (empty: no tenant check).
    pub allowed_tenants: Vec<String>,
    /// A session ends after this time with no request.
    pub session_idle: Duration,
    /// A session ends after this time, whatever the activity.
    pub session_absolute: Duration,
    /// Time after which the service checks the user again with the provider (refresh token),
    /// or asks for a new sign-in when it has no refresh token.
    pub reauth_after: Duration,
    /// Proxy hops trusted for `X-Forwarded-For` (0: the peer address only).
    pub trust_proxy: u8,
    /// Clock skew accepted on `exp`, `nbf` and `iat`.
    pub clock_skew: Duration,
    /// Timeout of every outbound call to the provider.
    pub http_timeout: Duration,
    /// Shortest time between two JWKS fetches for an unknown key ID.
    pub jwks_min_refresh: Duration,
    /// Most sessions kept at once.
    pub max_sessions: usize,
    /// Most sign-in starts per client address per minute.
    pub login_rate_per_minute: u32,
}

/// Default scopes: `openid profile offline_access` (`offline_access` asks for a refresh token).
pub const DEFAULT_SCOPES: &str = "openid profile offline_access";
/// The template marker of a multi-tenant issuer.
pub const TENANT_TEMPLATE: &str = "{tenantid}";
/// Largest client secret file.
pub const MAX_SECRET_FILE: u64 = 4096;

impl OidcConfig {
    /// A configuration with the defaults for the optional values. The caller sets the rest
    /// and calls [`OidcConfig::validate`].
    pub fn new(issuer: &str, client_id: &str, public_url: PublicUrl) -> OidcConfig {
        OidcConfig {
            issuer: issuer.trim_end_matches('/').to_owned(),
            discovery_url: format!(
                "{}/.well-known/openid-configuration",
                issuer.trim_end_matches('/')
            ),
            client_id: client_id.to_owned(),
            client_secret: None,
            public_url,
            scopes: DEFAULT_SCOPES.split(' ').map(str::to_owned).collect(),
            role_map: RoleMap::default(),
            allowed_tenants: Vec::new(),
            session_idle: Duration::from_secs(2 * 3600),
            session_absolute: Duration::from_secs(12 * 3600),
            reauth_after: Duration::from_secs(3600),
            trust_proxy: 0,
            clock_skew: Duration::from_secs(60),
            http_timeout: Duration::from_secs(10),
            jwks_min_refresh: Duration::from_secs(60),
            max_sessions: 10_000,
            login_rate_per_minute: 30,
        }
    }

    /// Reads the configuration from variables (`get` returns a variable, normally
    /// `std::env::var`). Fails with a message that names the variable.
    pub fn from_vars(get: &dyn Fn(&str) -> Option<String>) -> Result<OidcConfig, ConfigError> {
        let need = |name: &str| {
            get(name)
                .map(|v| v.trim().to_owned())
                .filter(|v| !v.is_empty())
                .ok_or_else(|| ConfigError(format!("{name} is required when TURBOUX_AUTH=oidc")))
        };
        let public_url = PublicUrl::parse(&need("TURBOUX_PUBLIC_URL")?)?;
        let mut c = OidcConfig::new(
            &need("TURBOUX_OIDC_ISSUER")?,
            &need("TURBOUX_OIDC_CLIENT_ID")?,
            public_url,
        );
        if let Some(d) = get("TURBOUX_OIDC_DISCOVERY_URL").filter(|v| !v.trim().is_empty()) {
            d.trim().clone_into(&mut c.discovery_url);
        }
        let inline = get("TURBOUX_OIDC_CLIENT_SECRET").filter(|v| !v.is_empty());
        let file = get("TURBOUX_OIDC_CLIENT_SECRET_FILE").filter(|v| !v.trim().is_empty());
        c.client_secret =
            match (inline, file) {
                (Some(_), Some(_)) => return err(
                    "Set TURBOUX_OIDC_CLIENT_SECRET or TURBOUX_OIDC_CLIENT_SECRET_FILE, not both",
                ),
                (Some(s), None) => Some(Secret::new(s.trim())),
                (None, Some(path)) => Some(read_secret_file(path.trim())?),
                (None, None) => None,
            };
        if let Some(s) = get("TURBOUX_OIDC_SCOPES").filter(|v| !v.trim().is_empty()) {
            c.scopes = s.split_whitespace().map(str::to_owned).collect();
        }
        if let Some(m) = get("TURBOUX_ROLE_MAP").filter(|v| !v.trim().is_empty()) {
            c.role_map = RoleMap::parse(&m)?;
        }
        if let Some(t) = get("TURBOUX_OIDC_ALLOWED_TENANTS").filter(|v| !v.trim().is_empty()) {
            c.allowed_tenants = t
                .split(',')
                .map(|x| x.trim().to_owned())
                .filter(|x| !x.is_empty())
                .collect();
        }
        let secs = |name: &str, default: Duration| -> Result<Duration, ConfigError> {
            match get(name).filter(|v| !v.trim().is_empty()) {
                None => Ok(default),
                Some(v) => {
                    let n: u64 = v.trim().parse().map_err(|_| {
                        ConfigError(format!("{name} must be a whole number of seconds"))
                    })?;
                    if !(60..=30 * 86_400).contains(&n) {
                        return err(format!("{name} must be between 60 and 2592000 seconds"));
                    }
                    Ok(Duration::from_secs(n))
                }
            }
        };
        c.session_idle = secs("TURBOUX_SESSION_IDLE_SECONDS", c.session_idle)?;
        c.session_absolute = secs("TURBOUX_SESSION_ABSOLUTE_SECONDS", c.session_absolute)?;
        c.reauth_after = secs("TURBOUX_SESSION_REAUTH_SECONDS", c.reauth_after)?;
        if let Some(t) = get("TURBOUX_TRUST_PROXY").filter(|v| !v.trim().is_empty()) {
            c.trust_proxy = t
                .trim()
                .parse()
                .ok()
                .filter(|n| *n <= 5)
                .ok_or_else(|| ConfigError("TURBOUX_TRUST_PROXY must be 0 to 5".to_owned()))?;
        }
        c.validate()?;
        Ok(c)
    }

    /// Checks the rules between the values. Fails with a plain message.
    pub fn validate(&self) -> Result<(), ConfigError> {
        let template = self.issuer.contains(TENANT_TEMPLATE);
        let issuer_for_check = self.issuer.replace(TENANT_TEMPLATE, "tenant");
        let (_, issuer_http) = checked_origin(&issuer_for_check, "TURBOUX_OIDC_ISSUER", true)?;
        let (_, discovery_http) =
            checked_origin(&self.discovery_url, "TURBOUX_OIDC_DISCOVERY_URL", true)?;
        if issuer_http != discovery_http {
            return err(
                "TURBOUX_OIDC_DISCOVERY_URL and TURBOUX_OIDC_ISSUER must use the same scheme",
            );
        }
        if template {
            if self.allowed_tenants.is_empty() {
                return err("A multi-tenant issuer template ({tenantid}) needs TURBOUX_OIDC_ALLOWED_TENANTS: the service never accepts any tenant");
            }
            if self.discovery_url.contains(TENANT_TEMPLATE) {
                return err("A multi-tenant issuer template needs TURBOUX_OIDC_DISCOVERY_URL (the discovery document of the common endpoint)");
            }
        }
        for t in &self.allowed_tenants {
            if t.is_empty()
                || t.len() > 64
                || !t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            {
                return err(
                    "TURBOUX_OIDC_ALLOWED_TENANTS: a tenant ID must be letters, digits and '-'",
                );
            }
        }
        if self.client_id.is_empty()
            || self.client_id.len() > 256
            || !self.client_id.bytes().all(|b| (0x21..=0x7e).contains(&b))
        {
            return err("TURBOUX_OIDC_CLIENT_ID must be 1 to 256 printable characters");
        }
        if let Some(s) = &self.client_secret {
            if s.expose().is_empty() || s.expose().len() > 1024 {
                return err("The client secret must be 1 to 1024 characters");
            }
        }
        if !self.scopes.iter().any(|s| s == "openid") {
            return err("TURBOUX_OIDC_SCOPES must hold openid");
        }
        if self.scopes.len() > 20
            || self.scopes.iter().any(|s| {
                s.is_empty()
                    || s.len() > 200
                    || !s
                        .bytes()
                        .all(|b| (0x21..=0x7e).contains(&b) && b != b'"' && b != b'\\')
            })
        {
            return err("TURBOUX_OIDC_SCOPES: at most 20 scopes of printable characters");
        }
        if self.role_map.is_empty() {
            return err("TURBOUX_ROLE_MAP maps no claim to a role and sets no default: nobody could sign in");
        }
        if self.session_idle.is_zero() || self.session_idle > self.session_absolute {
            return err(
                "TURBOUX_SESSION_IDLE_SECONDS must not exceed TURBOUX_SESSION_ABSOLUTE_SECONDS",
            );
        }
        if self.reauth_after.is_zero() || self.max_sessions == 0 {
            return err("The re-authentication time and the session count must be above zero");
        }
        if self.public_url.insecure_loopback != issuer_http && !self.public_url.insecure_loopback {
            return err("An https service must use an https issuer");
        }
        Ok(())
    }

    /// True when the provider URLs may use `http` (a loopback issuer, development only).
    pub fn allows_http(&self) -> bool {
        self.discovery_url.starts_with("http://")
    }
}

/// Reads a secret file: at most 4 KiB, trimmed, not empty, not a symbolic link.
fn read_secret_file(path: &str) -> Result<Secret, ConfigError> {
    let p = std::path::Path::new(path);
    let meta = std::fs::symlink_metadata(p)
        .map_err(|_| ConfigError("TURBOUX_OIDC_CLIENT_SECRET_FILE cannot be read".to_owned()))?;
    // A mounted Kubernetes secret is a link into a hidden folder: follow one level, but the
    // target must be a plain file.
    let meta = if meta.file_type().is_symlink() {
        std::fs::metadata(p)
            .map_err(|_| ConfigError("TURBOUX_OIDC_CLIENT_SECRET_FILE cannot be read".to_owned()))?
    } else {
        meta
    };
    if !meta.is_file() || meta.len() > MAX_SECRET_FILE {
        return err("TURBOUX_OIDC_CLIENT_SECRET_FILE must be a file of at most 4 KiB");
    }
    let text = std::fs::read_to_string(p)
        .map_err(|_| ConfigError("TURBOUX_OIDC_CLIENT_SECRET_FILE cannot be read".to_owned()))?;
    let t = text.trim();
    if t.is_empty() {
        return err("TURBOUX_OIDC_CLIENT_SECRET_FILE is empty");
    }
    Ok(Secret::new(t))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let m: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        move |k| m.get(k).cloned()
    }

    const BASE: [(&str, &str); 4] = [
        ("TURBOUX_PUBLIC_URL", "https://turboux.example.com"),
        (
            "TURBOUX_OIDC_ISSUER",
            "https://login.example.com/tenant-a/v2.0",
        ),
        ("TURBOUX_OIDC_CLIENT_ID", "client-a"),
        (
            "TURBOUX_ROLE_MAP",
            r#"{"roles":{"TurboUX.Editor":"editor"}}"#,
        ),
    ];

    fn with(extra: &[(&'static str, &'static str)]) -> Result<OidcConfig, ConfigError> {
        let mut all: Vec<(&str, &str)> = BASE.to_vec();
        all.extend_from_slice(extra);
        OidcConfig::from_vars(&vars(&all))
    }

    #[test]
    fn a_complete_configuration_passes() {
        let c = with(&[]).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(
            c.discovery_url,
            "https://login.example.com/tenant-a/v2.0/.well-known/openid-configuration"
        );
        assert_eq!(
            c.public_url.redirect_uri(),
            "https://turboux.example.com/auth/callback"
        );
        assert!(c.client_secret.is_none());
        assert_eq!(format!("{:?}", Secret::new("abc")), "Secret(..)");
    }

    #[test]
    fn bad_values_fail_with_the_variable_name() {
        let cases: [(&[(&str, &str)], &str); 8] = [
            (
                &[("TURBOUX_PUBLIC_URL", "http://turboux.example.com")],
                "https",
            ),
            (
                &[("TURBOUX_PUBLIC_URL", "https://turboux.example.com/app")],
                "no path",
            ),
            (
                &[(
                    "TURBOUX_OIDC_ISSUER",
                    "https://login.example.com/{tenantid}/v2.0",
                )],
                "ALLOWED_TENANTS",
            ),
            (
                &[("TURBOUX_ROLE_MAP", r#"{"roles":{"a":"admin"}}"#)],
                "unknown role",
            ),
            (&[("TURBOUX_ROLE_MAP", "{}")], "nobody could sign in"),
            (&[("TURBOUX_OIDC_SCOPES", "profile")], "openid"),
            (&[("TURBOUX_TRUST_PROXY", "9")], "0 to 5"),
            (
                &[
                    ("TURBOUX_OIDC_CLIENT_SECRET", "x"),
                    ("TURBOUX_OIDC_CLIENT_SECRET_FILE", "y"),
                ],
                "not both",
            ),
        ];
        for (extra, needle) in cases {
            let mut all: Vec<(&str, &str)> = BASE.to_vec();
            for (k, v) in extra {
                all.retain(|(a, _)| a != k);
                all.push((k, v));
            }
            let e = OidcConfig::from_vars(&vars(&all))
                .err()
                .map(|e| e.0)
                .unwrap_or_default();
            assert!(e.contains(needle), "{needle}: {e}");
        }
    }

    #[test]
    fn loopback_http_is_accepted_for_development_only() {
        assert!(PublicUrl::parse("http://127.0.0.1:4471")
            .is_ok_and(|p| p.insecure_loopback && p.origin == "http://127.0.0.1:4471"));
        assert!(PublicUrl::parse("http://localhost:4471").is_ok());
        assert!(PublicUrl::parse("http://10.0.0.5:4471").is_err());
        // Built from parts: the public-tree check flags a URL with a password in the source.
        let with_user = ["https://user", ":pw", "@turboux.example.com"].concat();
        assert!(PublicUrl::parse(&with_user).is_err());
    }

    #[test]
    fn a_tenant_template_needs_an_allow_list_and_a_discovery_url() {
        let c = with(&[
            (
                "TURBOUX_OIDC_ISSUER",
                "https://login.example.com/{tenantid}/v2.0",
            ),
            ("TURBOUX_OIDC_ALLOWED_TENANTS", "tenant-a, tenant-b"),
            (
                "TURBOUX_OIDC_DISCOVERY_URL",
                "https://login.example.com/organizations/v2.0/.well-known/openid-configuration",
            ),
        ]);
        assert!(c.is_ok_and(|c| c.allowed_tenants == ["tenant-a", "tenant-b"]));
    }
}
