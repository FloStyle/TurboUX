//! Small helpers of the sign-in code: random values, hashes, cookies, URL encoding, and the
//! `return_to` rule.

use std::fmt::Write as _;

use axum::http::{header, HeaderMap, HeaderValue};
use base64::Engine as _;
use sha2::Digest;

/// Bytes of a random secret (session ID, CSRF token, state, nonce, PKCE verifier): 256 bits.
pub const SECRET_BYTES: usize = 32;

/// A new random value from the OS random source, as unpadded base64url text (43 characters).
///
/// Fails only when the OS random source fails; the caller then refuses the request.
pub fn random_token() -> Result<String, getrandom::Error> {
    let mut buf = [0u8; SECRET_BYTES];
    getrandom::fill(&mut buf)?;
    Ok(b64url(&buf))
}

/// Unpadded base64url text of bytes.
pub fn b64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// Decodes unpadded base64url text; `None` when the text is not valid.
pub fn b64url_decode(text: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(text)
        .ok()
}

/// SHA-256 of a text.
pub fn sha256(text: &str) -> [u8; 32] {
    sha2::Sha256::digest(text.as_bytes()).into()
}

/// Lower-case hexadecimal text of bytes.
pub fn hex(bytes: &[u8]) -> String {
    crate::tree::hex(bytes)
}

/// The PKCE S256 challenge of a verifier (RFC 7636 section 4.2).
pub fn pkce_challenge(verifier: &str) -> String {
    b64url(&sha256(verifier))
}

/// Values of one cookie name in a request, at most `max` of them.
///
/// The `Cookie` header is split on `;`; a pair with no `=` is skipped. Values are returned as
/// sent (no decoding): the service writes only base64url values.
pub fn cookie_values<'a>(headers: &'a HeaderMap, name: &str, max: usize) -> Vec<&'a str> {
    let mut out = Vec::new();
    for raw in headers.get_all(header::COOKIE) {
        let Ok(text) = raw.to_str() else { continue };
        for pair in text.split(';') {
            let Some((k, v)) = pair.trim().split_once('=') else {
                continue;
            };
            if k == name && out.len() < max {
                out.push(v.trim());
            }
        }
    }
    out
}

/// A `Set-Cookie` value of a host-only cookie: `__Host-` prefix rules (`Secure`, `Path=/`, no
/// `Domain`), `HttpOnly`, `SameSite=Lax`. `max_age` 0 deletes the cookie.
pub fn set_cookie(name: &str, value: &str, max_age: u64) -> Option<HeaderValue> {
    HeaderValue::from_str(&format!(
        "{name}={value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age={max_age}"
    ))
    .ok()
}

/// Percent-encoding of a query value (RFC 3986 unreserved characters stay).
pub fn url_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 8);
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(char::from(b));
        } else {
            out.push('%');
            let _ = write!(out, "{b:02X}");
        }
    }
    out
}

/// An `application/x-www-form-urlencoded` body or query of pairs.
pub fn form(pairs: &[(&str, &str)]) -> String {
    let mut out = String::new();
    for (i, (k, v)) in pairs.iter().enumerate() {
        if i > 0 {
            out.push('&');
        }
        out.push_str(&url_encode(k));
        out.push('=');
        out.push_str(&url_encode(v));
    }
    out
}

/// Longest accepted `return_to`.
pub const MAX_RETURN_TO: usize = 1024;

/// A `return_to` value that is a same-origin relative path, or `None`.
///
/// Rule: starts with one `/` (not `//`, not `/\`), printable ASCII with no space and no `\`,
/// at most [`MAX_RETURN_TO`] bytes, and not under `/auth/` (no sign-in loop). A browser cannot
/// read such a value as another origin, so the redirect after sign-in stays on this service.
pub fn safe_return_to(raw: &str) -> Option<&str> {
    let b = raw.as_bytes();
    let ok = !b.is_empty()
        && b.len() <= MAX_RETURN_TO
        && b.first() == Some(&b'/')
        && !matches!(b.get(1), Some(b'/' | b'\\'))
        && b.iter().all(|c| (0x21..=0x7e).contains(c) && *c != b'\\')
        && !raw.starts_with("/auth/");
    ok.then_some(raw)
}

/// True for a loopback host name or address (`localhost`, `127.0.0.0/8`, `::1`).
pub fn is_loopback_host(host: &url::Host<&str>) -> bool {
    match host {
        url::Host::Domain(d) => d.eq_ignore_ascii_case("localhost"),
        url::Host::Ipv4(a) => a.is_loopback(),
        url::Host::Ipv6(a) => a.is_loopback(),
    }
}

/// Seconds since the Unix epoch.
pub fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn return_to_is_a_same_origin_path() {
        for good in ["/", "/live/demo/index.html?x=1", "/a/b#c"] {
            assert_eq!(safe_return_to(good), Some(good), "{good}");
        }
        for bad in [
            "",
            "//evil.example",
            "/\\evil.example",
            "https://evil.example",
            "evil.example",
            "/a\\b",
            "/ a",
            "/a\nb",
            "/auth/login",
            "\t/x",
            "/caf\u{e9}",
        ] {
            assert_eq!(safe_return_to(bad), None, "{bad:?}");
        }
        assert_eq!(
            safe_return_to(&format!("/{}", "a".repeat(MAX_RETURN_TO))),
            None
        );
    }

    #[test]
    fn cookies_are_read_by_exact_name() {
        let mut h = HeaderMap::new();
        h.insert(
            header::COOKIE,
            HeaderValue::from_static("a=1; __Host-x=2;b; __Host-xy=3; __Host-x=4"),
        );
        assert_eq!(cookie_values(&h, "__Host-x", 4), vec!["2", "4"]);
        assert_eq!(cookie_values(&h, "__Host-x", 1), vec!["2"]);
    }

    #[test]
    fn pkce_follows_the_rfc_example() {
        // RFC 7636 appendix B.
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn form_encoding_escapes_reserved_characters() {
        assert_eq!(form(&[("a b", "c&d=e/")]), "a%20b=c%26d%3De%2F");
    }
}
