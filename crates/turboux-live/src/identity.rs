//! Identity: the seam for single sign-on (`phase-contract.md` section 6.5).
//!
//! Every request of the API resolves to one [`User`] through one [`IdentityProvider`]. No
//! handler reads a key or an identity header by itself: a handler takes [`AuthUser`], and a
//! write handler checks its role with [`User::require`]. The local application uses
//! [`LocalKey`] (the session key of the application; the local user holds every role). A hosted
//! deployment swaps the provider (`OpenID` Connect) and keeps every route as it is.

use std::fmt;
use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::HeaderMap;

use crate::error::{ApiError, ApiResult};
use crate::security::constant_time_eq;

/// Roles of a user, from the weakest to the strongest. A role includes the weaker ones.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Role {
    /// Reads the project.
    Viewer,
    /// Reads, comments and reports presence.
    Commenter,
    /// Changes project data and starts jobs.
    Editor,
    /// Every right, including the jobs that publish or follow an outside page.
    Owner,
}

impl Role {
    /// The role name (`viewer`, `commenter`, `editor`, `owner`).
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Viewer => "viewer",
            Role::Commenter => "commenter",
            Role::Editor => "editor",
            Role::Owner => "owner",
        }
    }
}

/// A resolved user.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct User {
    /// Stable user ID (`local` for the local application).
    pub id: String,
    /// Display name (bounded, no control character).
    pub name: String,
    /// Roles of the user.
    pub roles: Vec<Role>,
}

impl User {
    /// True when one role of the user is `role` or stronger.
    pub fn has(&self, role: Role) -> bool {
        self.roles.iter().any(|r| *r >= role)
    }

    /// Fails with 403 when the user lacks `role`.
    pub fn require(&self, role: Role) -> ApiResult<()> {
        if self.has(role) {
            Ok(())
        } else {
            Err(ApiError::Forbidden(format!(
                "This action needs the role {}",
                role.as_str()
            )))
        }
    }
}

/// Resolves the identity of a request.
///
/// Contract: `resolve` reads only the request headers, never the body; it returns `None` when
/// the request carries no valid identity (the route answers 401). It must not block.
pub trait IdentityProvider: Send + Sync + fmt::Debug {
    /// The user of the request, or `None`.
    fn resolve(&self, headers: &HeaderMap) -> Option<User>;

    /// True when the journal actor of a write comes from the request (`author` of the body),
    /// as in the local application. A hosted provider returns false: the actor is the
    /// authenticated user name.
    fn trusts_client_names(&self) -> bool {
        false
    }
}

/// Header of the session key.
pub const KEY_HEADER: &str = "x-turboux-key";
/// Older name of the session key header, read when the new one is absent.
pub const OLD_KEY_HEADER: &str = "x-turboui-key";
/// Optional display name of the local user.
pub const USER_HEADER: &str = "x-turboux-user";
/// Longest display name.
pub const MAX_NAME: usize = 80;

/// The local application: the session key that `/api/session` gives to the browser.
///
/// The key is compared in constant time. The display name comes from the client (header
/// `X-TurboUX-User`, else `local`), trimmed and bounded; the local user holds every role.
pub struct LocalKey {
    key: String,
}

impl fmt::Debug for LocalKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("LocalKey(..)")
    }
}

impl LocalKey {
    /// A provider for a known key.
    pub fn new(key: impl Into<String>) -> Self {
        LocalKey { key: key.into() }
    }

    /// A provider with a new random key (two v4 UUIDs, 244 random bits).
    pub fn generate() -> Self {
        LocalKey {
            key: format!(
                "{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            ),
        }
    }

    /// The key, for the `/api/session` answer of the host.
    pub fn key(&self) -> &str {
        &self.key
    }
}

/// A display name from a client: trimmed, 80 characters, no control character; `None` when
/// absent or not valid.
pub fn client_name(raw: Option<&str>) -> Option<String> {
    let t = turboux_core::json::js_trim(raw?);
    (!t.is_empty()
        && turboux_core::json::js_len(t) <= MAX_NAME
        && !turboux_core::validate::has_control(t))
    .then(|| t.to_owned())
}

impl IdentityProvider for LocalKey {
    fn resolve(&self, headers: &HeaderMap) -> Option<User> {
        // The new header name wins when a client sends both.
        let sent = headers
            .get(KEY_HEADER)
            .or_else(|| headers.get(OLD_KEY_HEADER))?
            .to_str()
            .ok()?;
        if !constant_time_eq(sent.as_bytes(), self.key.as_bytes()) {
            return None;
        }
        let name = client_name(headers.get(USER_HEADER).and_then(|v| v.to_str().ok()))
            .unwrap_or_else(|| "local".to_owned());
        Some(User {
            id: "local".to_owned(),
            name,
            roles: vec![Role::Viewer, Role::Commenter, Role::Editor, Role::Owner],
        })
    }

    fn trusts_client_names(&self) -> bool {
        true
    }
}

/// A user that a session layer in front of the router authenticated (the hosted sign-in,
/// [`crate::oidc::gate`]). Only that layer puts it in the request extensions; a client cannot
/// set an extension.
#[derive(Clone, Debug)]
pub struct SessionUser(User);

impl SessionUser {
    pub(crate) fn new(user: User) -> Self {
        SessionUser(user)
    }

    /// The user.
    pub fn user(&self) -> &User {
        &self.0
    }
}

/// The user of a request: the [`SessionUser`] of the extensions when a session layer put one
/// there, else the provider's answer for the headers.
pub fn request_user(
    provider: &dyn IdentityProvider,
    headers: &HeaderMap,
    extensions: &axum::http::Extensions,
) -> Option<User> {
    extensions
        .get::<SessionUser>()
        .map(|s| s.0.clone())
        .or_else(|| provider.resolve(headers))
}

/// The user of a request, resolved by [`request_user`]. Rejection: 401 with the message of
/// the reference.
#[derive(Clone, Debug)]
pub struct AuthUser(pub User);

/// A state that gives the identity provider.
pub trait HasIdentity {
    /// The provider.
    fn identity(&self) -> &Arc<dyn IdentityProvider>;
}

impl<S: HasIdentity + Send + Sync> FromRequestParts<S> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        request_user(state.identity().as_ref(), &parts.headers, &parts.extensions)
            .map(AuthUser)
            .ok_or(ApiError::Unauthorized)
    }
}

/// The journal actor of a write. With a provider that trusts client names (local mode), the
/// actor is the `author` of the request (80 characters, default `human`), as in the reference;
/// otherwise it is the authenticated user name.
pub fn journal_actor(
    provider: &dyn IdentityProvider,
    user: &User,
    author: Option<&turboux_core::json::Json>,
) -> ApiResult<String> {
    if !provider.trusts_client_names() {
        return Ok(user.name.clone());
    }
    match author {
        None | Some(turboux_core::json::Json::Null) => Ok("human".to_owned()),
        Some(turboux_core::json::Json::String(s)) => {
            Ok(
                turboux_core::validate::text_field(Some(s), "author", MAX_NAME, false)?
                    .unwrap_or_else(|| "human".to_owned()),
            )
        }
        Some(_) => Err(ApiError::bad("author must be text")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn local_key_reads_the_new_header_first() {
        let p = LocalKey::new("k1");
        let mut h = HeaderMap::new();
        assert!(p.resolve(&h).is_none());
        h.insert(OLD_KEY_HEADER, HeaderValue::from_static("k1"));
        assert!(p.resolve(&h).is_some());
        h.insert(KEY_HEADER, HeaderValue::from_static("wrong"));
        assert!(
            p.resolve(&h).is_none(),
            "the new header wins, even when wrong"
        );
        h.insert(KEY_HEADER, HeaderValue::from_static("k1"));
        h.insert(USER_HEADER, HeaderValue::from_static("  Ana  "));
        let u = p.resolve(&h).unwrap_or_else(|| User {
            id: String::new(),
            name: String::new(),
            roles: vec![],
        });
        assert_eq!(u.name, "Ana");
        assert!(u.has(Role::Owner));
    }

    #[test]
    fn roles_are_ordered() {
        let u = User {
            id: "u".into(),
            name: "U".into(),
            roles: vec![Role::Commenter],
        };
        assert!(u.require(Role::Viewer).is_ok());
        assert!(u.require(Role::Commenter).is_ok());
        assert_eq!(
            u.require(Role::Editor)
                .err()
                .map(|e| e.http_status().as_u16()),
            Some(403)
        );
    }

    #[test]
    fn client_names_are_bounded() {
        assert_eq!(client_name(Some("x\ny")), None);
        assert_eq!(client_name(Some(&"a".repeat(81))), None);
        assert_eq!(client_name(Some("  ")), None);
    }
}
