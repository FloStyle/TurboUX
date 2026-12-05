//! ID token validation and the mapping of claims to a user and roles.
//!
//! The signature is verified by `jsonwebtoken` against a key of the provider key set; this
//! module never verifies a signature by itself. Accepted algorithms: RSA (RS256, RS384, RS512,
//! PS256, PS384, PS512) and ECDSA (ES256, ES384). `none`, HMAC and every other value are
//! refused before a key is chosen, so a token cannot pick a symmetric algorithm and use a
//! public key as an HMAC secret.

use std::collections::BTreeSet;

use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use serde_json::Value;

use crate::identity::Role;
use crate::oidc::config::{OidcConfig, TENANT_TEMPLATE};
use crate::oidc::provider::{KeySet, Refusal};
use crate::oidc::util::{b64url_decode, now_secs};

/// Accepted signature algorithms.
pub const ALGORITHMS: [Algorithm; 8] = [
    Algorithm::RS256,
    Algorithm::RS384,
    Algorithm::RS512,
    Algorithm::PS256,
    Algorithm::PS384,
    Algorithm::PS512,
    Algorithm::ES256,
    Algorithm::ES384,
];

/// Longest ID token.
pub const MAX_TOKEN: usize = 16 * 1024;
/// Oldest accepted `iat`, in seconds before now (plus the clock skew).
pub const MAX_TOKEN_AGE: u64 = 600;

/// The header fields read before the signature check.
#[derive(Debug)]
pub struct Head {
    /// Algorithm.
    pub alg: Algorithm,
    /// Key ID.
    pub kid: Option<String>,
}

/// Reads the header of a token and checks the algorithm against [`ALGORITHMS`].
pub fn head(token: &str) -> Result<Head, Refusal> {
    if token.len() > MAX_TOKEN || token.split('.').count() != 3 {
        return Err(Refusal::Malformed);
    }
    let first = token.split('.').next().ok_or(Refusal::Malformed)?;
    let bytes = b64url_decode(first).ok_or(Refusal::Malformed)?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|_| Refusal::Malformed)?;
    let alg_text = v
        .get("alg")
        .and_then(Value::as_str)
        .ok_or(Refusal::Algorithm)?;
    let alg = ALGORITHMS
        .iter()
        .copied()
        .find(|a| format!("{a:?}") == alg_text)
        .ok_or(Refusal::Algorithm)?;
    if v.get("crit").is_some() {
        // No extension is understood: a critical one must make the token fail (RFC 7515 4.1.11).
        return Err(Refusal::Malformed);
    }
    let kid = match v.get("kid") {
        None => None,
        Some(Value::String(k)) if k.len() <= 256 => Some(k.clone()),
        Some(_) => return Err(Refusal::Malformed),
    };
    Ok(Head { alg, kid })
}

/// Finds the key of a token: the key ID must match (a key set with one key and a token with
/// no key ID is accepted). The key type and its declared algorithm must fit the algorithm.
pub fn key_for(set: &KeySet, head: &Head) -> Option<DecodingKey> {
    let candidates: Vec<&jsonwebtoken::jwk::Jwk> = match &head.kid {
        Some(kid) => set
            .keys
            .iter()
            .filter(|(k, _)| k.as_deref() == Some(kid.as_str()))
            .map(|(_, j)| j)
            .collect(),
        None if set.keys.len() == 1 => set.keys.iter().map(|(_, j)| j).collect(),
        None => Vec::new(),
    };
    candidates.into_iter().find_map(|jwk| {
        let use_ok = jwk
            .common
            .public_key_use
            .as_ref()
            .is_none_or(|u| *u == jsonwebtoken::jwk::PublicKeyUse::Signature);
        let alg_ok = jwk.common.key_algorithm.is_none_or(|ka| {
            serde_json::to_value(ka)
                .ok()
                .and_then(|v| v.as_str().map(str::to_owned))
                .is_some_and(|name| name == format!("{:?}", head.alg))
        });
        if !use_ok || !alg_ok {
            return None;
        }
        let key = DecodingKey::from_jwk(jwk).ok()?;
        (key.family() == head.alg.family()).then_some(key)
    })
}

/// What a valid ID token says about the user.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Identity {
    /// Stable user ID: `<tid>:<oid>` when both claims exist, else `sub`.
    pub id: String,
    /// `sub`.
    pub subject: String,
    /// Display name.
    pub name: String,
    /// Mapped roles, strongest first.
    pub roles: Vec<Role>,
}

/// Checks for one ID token: what the sign-in expects.
#[derive(Debug)]
pub struct Expect<'a> {
    /// `nonce` of the sign-in; `None` for a refreshed token (no nonce rule).
    pub nonce: Option<&'a str>,
    /// `sub` of the session; `Some` for a refreshed token.
    pub subject: Option<&'a str>,
}

fn map_jwt_error(e: &jsonwebtoken::errors::Error) -> Refusal {
    use jsonwebtoken::errors::ErrorKind as K;
    match e.kind() {
        K::InvalidSignature => Refusal::Signature,
        K::ExpiredSignature => Refusal::Expired,
        K::ImmatureSignature => Refusal::NotYetValid,
        K::InvalidAudience => Refusal::Audience,
        K::InvalidIssuer => Refusal::Issuer,
        K::InvalidAlgorithm | K::InvalidAlgorithmName | K::UnsupportedAlgorithm => {
            Refusal::Algorithm
        }
        _ => Refusal::Malformed,
    }
}

fn text_claim<'a>(claims: &'a Value, name: &str) -> Option<&'a str> {
    claims.get(name).and_then(Value::as_str)
}

fn id_part(raw: &str) -> Result<&str, Refusal> {
    if raw.is_empty() || raw.len() > 255 || !raw.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
        return Err(Refusal::Malformed);
    }
    Ok(raw)
}

/// Verifies the signature and the claims of an ID token and maps it to an identity.
///
/// `keys` gives the key set; it is called a second time with `true` when no key has the key ID
/// (the provider may have rotated its keys; the provider client limits the refetch rate).
pub async fn validate<F, Fut>(
    cfg: &OidcConfig,
    token: &str,
    expect: &Expect<'_>,
    keys: F,
) -> Result<Identity, Refusal>
where
    F: Fn(bool) -> Fut,
    Fut: std::future::Future<Output = Result<std::sync::Arc<KeySet>, Refusal>>,
{
    let head = head(token)?;
    let key = match key_for(&*keys(false).await?, &head) {
        Some(k) => k,
        None => key_for(&*keys(true).await?, &head).ok_or(Refusal::UnknownKey)?,
    };
    let mut v = Validation::new(head.alg);
    v.algorithms = vec![head.alg];
    v.leeway = cfg.clock_skew.as_secs();
    v.validate_exp = true;
    v.validate_nbf = true;
    v.set_audience(&[cfg.client_id.as_str()]);
    v.iss = None;
    v.set_required_spec_claims(&["exp", "iat", "iss", "aud", "sub"]);
    let data = jsonwebtoken::decode::<Value>(token, &key, &v).map_err(|e| map_jwt_error(&e))?;
    let c = data.claims;
    check_claims(cfg, &c, expect)?;
    identity_of(cfg, &c)
}

fn check_claims(cfg: &OidcConfig, c: &Value, expect: &Expect<'_>) -> Result<(), Refusal> {
    let now = now_secs();
    let skew = cfg.clock_skew.as_secs();
    // Tenant first: the issuer of a template depends on it.
    let tid = text_claim(c, "tid");
    if !cfg.allowed_tenants.is_empty() {
        let t = tid.ok_or(Refusal::Tenant)?;
        if !cfg.allowed_tenants.iter().any(|a| a == t) {
            return Err(Refusal::Tenant);
        }
    }
    let iss = text_claim(c, "iss").ok_or(Refusal::Issuer)?;
    let expected_iss = if cfg.issuer.contains(TENANT_TEMPLATE) {
        cfg.issuer
            .replace(TENANT_TEMPLATE, tid.ok_or(Refusal::Tenant)?)
    } else {
        cfg.issuer.clone()
    };
    if iss.trim_end_matches('/') != expected_iss {
        return Err(Refusal::Issuer);
    }
    let iat = c
        .get("iat")
        .and_then(Value::as_u64)
        .ok_or(Refusal::IssuedAt)?;
    if iat > now + skew || iat + MAX_TOKEN_AGE + skew < now {
        return Err(Refusal::IssuedAt);
    }
    // aud is checked by the library; azp when several audiences, or when present.
    let several = c
        .get("aud")
        .and_then(Value::as_array)
        .is_some_and(|a| a.len() > 1);
    match text_claim(c, "azp") {
        Some(azp) if azp != cfg.client_id => return Err(Refusal::AuthorizedParty),
        None if several => return Err(Refusal::AuthorizedParty),
        _ => {}
    }
    if let Some(nonce) = expect.nonce {
        let got = text_claim(c, "nonce").ok_or(Refusal::Nonce)?;
        if !crate::security::constant_time_eq(got.as_bytes(), nonce.as_bytes()) {
            return Err(Refusal::Nonce);
        }
    }
    if let Some(sub) = expect.subject {
        if text_claim(c, "sub") != Some(sub) {
            return Err(Refusal::SubjectChanged);
        }
    }
    Ok(())
}

/// True when the token says that the group list did not fit (Entra ID "groups overage"):
/// `_claim_names` names `groups`, or `hasgroups` is true.
pub fn groups_overage(c: &Value) -> bool {
    c.get("_claim_names")
        .and_then(|n| n.get("groups"))
        .is_some()
        || c.get("hasgroups").and_then(Value::as_bool) == Some(true)
}

fn identity_of(cfg: &OidcConfig, c: &Value) -> Result<Identity, Refusal> {
    let sub = id_part(text_claim(c, "sub").ok_or(Refusal::Malformed)?)?;
    let id = match (text_claim(c, "tid"), text_claim(c, "oid")) {
        (Some(t), Some(o)) => format!("{}:{}", id_part(t)?, id_part(o)?),
        _ => sub.to_owned(),
    };
    let name = ["name", "preferred_username", "email"]
        .iter()
        .find_map(|k| text_claim(c, k))
        .map(display_name)
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| display_name(&id));
    if cfg.role_map.uses_groups() && groups_overage(c) {
        return Err(Refusal::GroupsOverage);
    }
    let roles = map_roles(cfg, c);
    if roles.is_empty() {
        return Err(Refusal::NoRole);
    }
    Ok(Identity {
        id,
        subject: sub.to_owned(),
        name,
        roles,
    })
}

/// A display name: no control character, at most 80 characters.
pub fn display_name(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .take(crate::identity::MAX_NAME)
        .collect::<String>()
        .trim()
        .to_owned()
}

/// The roles of the claims by the role map (strongest first), else the default role.
pub fn map_roles(cfg: &OidcConfig, c: &Value) -> Vec<Role> {
    let mut set: BTreeSet<Role> = BTreeSet::new();
    let list = |name: &str| -> Vec<&str> {
        c.get(name)
            .and_then(Value::as_array)
            .map(|a| a.iter().take(2000).filter_map(Value::as_str).collect())
            .unwrap_or_default()
    };
    for v in list("roles") {
        if let Some(r) = cfg.role_map.roles.get(v) {
            set.insert(*r);
        }
    }
    for v in list("groups") {
        if let Some(r) = cfg.role_map.groups.get(v) {
            set.insert(*r);
        }
    }
    if set.is_empty() {
        if let Some(d) = cfg.role_map.default {
            set.insert(d);
        }
    }
    set.into_iter().rev().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::oidc::config::{PublicUrl, RoleMap};
    use crate::oidc::util::b64url;

    fn cfg() -> OidcConfig {
        let mut c = OidcConfig::new(
            "https://login.example.com/t1/v2.0",
            "client-a",
            PublicUrl::parse("https://turboux.example.com").unwrap_or_else(|_| PublicUrl {
                origin: String::new(),
                insecure_loopback: false,
            }),
        );
        c.role_map = RoleMap::parse(
            r#"{"roles":{"App.Edit":"editor","App.Own":"owner"},"groups":{"g1":"viewer"}}"#,
        )
        .unwrap_or_default();
        c
    }

    fn token_with_header(h: &str) -> String {
        format!(
            "{}.{}.{}",
            b64url(h.as_bytes()),
            b64url(b"{}"),
            b64url(b"sig")
        )
    }

    #[test]
    fn only_asymmetric_algorithms_pass_the_header() {
        for bad in ["none", "HS256", "HS512", "EdDSA", "rs256", ""] {
            let t = token_with_header(&format!(r#"{{"alg":"{bad}"}}"#));
            assert_eq!(head(&t).err(), Some(Refusal::Algorithm), "{bad}");
        }
        let t = token_with_header(r#"{"alg":"RS256","kid":"k1"}"#);
        assert!(head(&t).is_ok_and(|h| h.alg == Algorithm::RS256 && h.kid.as_deref() == Some("k1")));
        let crit = token_with_header(r#"{"alg":"ES256","crit":["x"]}"#);
        assert_eq!(head(&crit).err(), Some(Refusal::Malformed));
        assert_eq!(head("a.b").err(), Some(Refusal::Malformed));
    }

    #[test]
    fn roles_come_from_the_map_and_the_strongest_is_first() {
        let c = cfg();
        let claims =
            serde_json::json!({ "roles": ["App.Edit", "App.Own", "Other"], "groups": ["g1"] });
        assert_eq!(
            map_roles(&c, &claims),
            vec![Role::Owner, Role::Editor, Role::Viewer]
        );
        assert!(map_roles(&c, &serde_json::json!({ "roles": ["Other"] })).is_empty());
        let mut d = cfg();
        d.role_map.default = Some(Role::Viewer);
        assert_eq!(map_roles(&d, &serde_json::json!({})), vec![Role::Viewer]);
    }

    #[test]
    fn overage_is_found_in_both_shapes() {
        assert!(groups_overage(
            &serde_json::json!({ "_claim_names": { "groups": "src1" } })
        ));
        assert!(groups_overage(&serde_json::json!({ "hasgroups": true })));
        assert!(!groups_overage(&serde_json::json!({ "groups": ["a"] })));
    }

    #[test]
    fn the_subject_uses_oid_and_tid_when_present() {
        let c = cfg();
        let a = identity_of(
            &c,
            &serde_json::json!({ "sub": "s", "oid": "o", "tid": "t", "roles": ["App.Edit"], "name": "Ann\u{7}" }),
        );
        assert!(a.is_ok_and(|i| i.id == "t:o" && i.name == "Ann"));
        let b = identity_of(
            &c,
            &serde_json::json!({ "sub": "s", "roles": ["App.Edit"] }),
        );
        assert!(b.is_ok_and(|i| i.id == "s" && i.name == "s"));
        let none = identity_of(&c, &serde_json::json!({ "sub": "s" }));
        assert_eq!(none.err(), Some(Refusal::NoRole));
        let over = identity_of(
            &c,
            &serde_json::json!({ "sub": "s", "hasgroups": true, "roles": ["App.Edit"] }),
        );
        assert_eq!(over.err(), Some(Refusal::GroupsOverage));
    }

    #[test]
    fn tenant_templates_need_the_allow_list() {
        let mut c = cfg();
        c.issuer = "https://login.example.com/{tenantid}/v2.0".to_owned();
        c.allowed_tenants = vec!["t1".to_owned()];
        let now = now_secs();
        let good = serde_json::json!({ "iss": "https://login.example.com/t1/v2.0", "tid": "t1", "iat": now });
        let e = Expect {
            nonce: None,
            subject: None,
        };
        assert!(check_claims(&c, &good, &e).is_ok());
        let other = serde_json::json!({ "iss": "https://login.example.com/t2/v2.0", "tid": "t2", "iat": now });
        assert_eq!(check_claims(&c, &other, &e).err(), Some(Refusal::Tenant));
        let lie = serde_json::json!({ "iss": "https://login.example.com/t2/v2.0", "tid": "t1", "iat": now });
        assert_eq!(check_claims(&c, &lie, &e).err(), Some(Refusal::Issuer));
    }
}
