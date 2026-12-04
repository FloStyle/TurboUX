//! Security helpers: Host and Origin checks, response headers, constant-time comparison,
//! bounded request bodies, and the panic guard.
//!
//! The host decides the policy ([`HostPolicy`]); this module gives the middleware. Default of
//! the reference: the Host header must be the host of the server origin, an `Origin` header
//! must be the server origin (a sandboxed page sends `Origin: null`: refused), and a
//! `Sec-Fetch-Site: cross-site` request is refused.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;

use crate::error::{json_response, ApiError, ApiResult};

/// Constant-time equality of two byte strings (the time depends on the lengths only).
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Which Host and Origin headers the server accepts.
#[derive(Clone, Debug)]
pub struct HostPolicy {
    /// Accepted `Host` header values (`127.0.0.1:4431`).
    pub hosts: Vec<String>,
    /// Accepted `Origin` header values (`http://127.0.0.1:4431`).
    pub origins: Vec<String>,
}

impl HostPolicy {
    /// The policy of one origin (`http://host:port`): that host and that origin only.
    pub fn for_origin(origin: &str) -> HostPolicy {
        let host = origin
            .split_once("://")
            .map_or(origin, |(_, rest)| rest)
            .to_owned();
        HostPolicy {
            hosts: vec![host],
            origins: vec![origin.to_owned()],
        }
    }

    /// True when the request headers pass the policy.
    pub fn allows(&self, headers: &axum::http::HeaderMap) -> bool {
        let get = |name: header::HeaderName| headers.get(name).and_then(|v| v.to_str().ok());
        let host_ok = get(header::HOST).is_some_and(|h| self.hosts.iter().any(|x| x == h));
        let origin_ok = match headers.get(header::ORIGIN) {
            None => true,
            Some(v) => v
                .to_str()
                .is_ok_and(|o| self.origins.iter().any(|x| x == o)),
        };
        let cross_site = headers
            .get("sec-fetch-site")
            .is_some_and(|v| v.as_bytes() == b"cross-site");
        host_ok && origin_ok && !cross_site
    }
}

/// Middleware: refuses a request that fails the [`HostPolicy`] with 403 `Host/origin rejected`.
pub async fn host_origin_guard(
    State(policy): State<Arc<HostPolicy>>,
    request: Request,
    next: Next,
) -> Response {
    if !policy.allows(request.headers()) {
        let body = crate::obj! { "error" => "Host/origin rejected", "code" => "forbidden" };
        return json_response(StatusCode::FORBIDDEN, &body);
    }
    next.run(request).await
}

/// Middleware: headers on every answer of the live routes. `X-Content-Type-Options: nosniff`
/// and `Cross-Origin-Resource-Policy: same-origin` everywhere; `Cache-Control: no-store` on
/// the API.
pub async fn response_headers(request: Request, next: Next) -> Response {
    let api = request.uri().path().starts_with("/api/");
    let mut res = next.run(request).await;
    let h = res.headers_mut();
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        "cross-origin-resource-policy",
        HeaderValue::from_static("same-origin"),
    );
    if api {
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    res
}

/// Middleware: after the answer, reads and drops what the handler left of the request
/// body (up to [`DRAIN_MAX`] bytes in all). A refusal before the body is read (a missing key,
/// a role, a bad query) then reaches the client instead of a reset connection.
pub async fn drain_unread(request: Request, next: Next) -> Response {
    if request.method() == axum::http::Method::GET || request.method() == axum::http::Method::HEAD {
        return next.run(request).await;
    }
    let (parts, body) = request.into_parts();
    let shared = Arc::new(tokio::sync::Mutex::new(body.into_data_stream()));
    let lent = shared.clone();
    let stream = futures_util::stream::unfold(lent, |s| async move {
        let next = s.lock().await.next().await;
        next.map(|chunk| (chunk, s))
    });
    let res = next
        .run(Request::from_parts(parts, Body::from_stream(stream)))
        .await;
    // A handler that answers without reading its body (a refusal, or a route that takes none)
    // leaves bytes unread: they are read here, bounded.
    let mut rest = shared.lock().await;
    drain(&mut rest, 0).await;
    drop(rest);
    res
}

/// A body above this size is not read to its end: the connection is closed after the 413.
pub const DRAIN_MAX: u64 = 64 * 1024 * 1024;

/// Reads a request body of at most `limit` bytes.
///
/// A body above the limit gives 413 `Request body exceeds <limit> bytes`. The rest of the
/// body is read and dropped up to [`DRAIN_MAX`] bytes, so the client receives the answer
/// instead of a reset connection (the rule of the reference). A declared `Content-Length`
/// above the limit is refused before any byte is kept.
pub async fn read_body(body: Body, declared: Option<u64>, limit: usize) -> ApiResult<Vec<u8>> {
    let too_large = || ApiError::status(413, format!("Request body exceeds {limit} bytes"));
    let mut stream = body.into_data_stream();
    if declared.is_some_and(|n| n > limit as u64) {
        drain(&mut stream, 0).await;
        return Err(too_large());
    }
    let mut out: Vec<u8> = Vec::with_capacity(
        declared
            .map_or(0, |n| usize::try_from(n).unwrap_or(0))
            .min(limit),
    );
    while let Some(chunk) = stream.next().await {
        let chunk =
            chunk.map_err(|e| ApiError::bad(format!("Request body could not be read: {e}")))?;
        if out.len() + chunk.len() > limit {
            let seen = (out.len() + chunk.len()) as u64;
            drain(&mut stream, seen).await;
            return Err(too_large());
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

/// Reads and drops the rest of a body, up to [`DRAIN_MAX`] bytes in all.
pub async fn drain(stream: &mut axum::body::BodyDataStream, mut seen: u64) {
    while seen <= DRAIN_MAX {
        match stream.next().await {
            Some(Ok(chunk)) => seen += chunk.len() as u64,
            _ => break,
        }
    }
}

/// The answer of the panic guard: 500 with a JSON body; the panic text goes to the log only.
/// Handlers must not rely on it: an input never reaches a panic (tests prove it), the guard
/// only keeps a defect from killing the connection task silently.
#[allow(clippy::needless_pass_by_value)] // The signature of the catch-panic layer of tower-http.
pub fn panic_response(err: Box<dyn std::any::Any + Send + 'static>) -> Response {
    let detail = err
        .downcast_ref::<String>()
        .map(String::as_str)
        .or_else(|| err.downcast_ref::<&str>().copied())
        .unwrap_or("panic");
    eprintln!("turboux-live: a handler panicked: {detail}");
    let body = crate::obj! { "error" => "Internal error", "code" => "panic" };
    json_response(StatusCode::INTERNAL_SERVER_ERROR, &body).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderMap;

    #[test]
    fn the_policy_follows_the_reference() {
        let p = HostPolicy::for_origin("http://127.0.0.1:4431");
        let mut h = HeaderMap::new();
        assert!(!p.allows(&h), "no Host header");
        h.insert(header::HOST, HeaderValue::from_static("127.0.0.1:4431"));
        assert!(p.allows(&h));
        h.insert(header::ORIGIN, HeaderValue::from_static("null"));
        assert!(!p.allows(&h), "sandboxed page");
        h.insert(
            header::ORIGIN,
            HeaderValue::from_static("http://127.0.0.1:4431"),
        );
        assert!(p.allows(&h));
        h.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
        assert!(!p.allows(&h));
        h.remove("sec-fetch-site");
        h.insert(header::HOST, HeaderValue::from_static("evil.example:4431"));
        assert!(!p.allows(&h));
    }

    #[test]
    fn keys_compare_in_constant_time() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"ab"));
    }

    #[tokio::test]
    async fn bodies_are_bounded_while_streaming() {
        let ok = read_body(Body::from(vec![1u8; 10]), None, 10).await;
        assert_eq!(ok.map(|v| v.len()).ok(), Some(10));
        let big = read_body(Body::from(vec![1u8; 11]), None, 10).await;
        assert_eq!(big.err().map(|e| e.http_status().as_u16()), Some(413));
        let declared = read_body(Body::from(vec![1u8; 5]), Some(100), 10).await;
        assert_eq!(declared.err().map(|e| e.http_status().as_u16()), Some(413));
    }
}
