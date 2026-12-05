//! Comments of a project: the comment key of the service (`commentKey` of `server/live.js`).
//!
//! The validation and the merge of the feedback files are those of the tool
//! (`turboux_contract::feedback::validate_feedback` and `merge_feedback`). The comment key
//! stays here: only the service gives a comment an ID (the routes that resolve, reopen and
//! delete a comment name it), and the tool has no such ID.

use turboux_core::json::Json;

use crate::tree::truthy;

/// `String(v)` of JavaScript for the values that a join meets (`undefined` and `null`: empty).
fn join_part(v: Option<&Json>) -> String {
    match v {
        None | Some(Json::Null) => String::new(),
        Some(Json::String(s)) => s.to_string(),
        Some(other) => crate::tree::text(other),
    }
}

/// Comment ID of the service: `uid`, else the first 16 hex digits of
/// `sha1(author|createdAt|text)`.
pub fn comment_key(c: &Json) -> String {
    if truthy(c.get("uid")) {
        return join_part(c.get("uid"));
    }
    let key = [
        join_part(c.get("author")),
        join_part(c.get("createdAt")),
        join_part(c.get("text")),
    ]
    .join("|");
    let mut sha = turboux_contract::image::Sha1::default();
    sha.update(key.as_bytes());
    let mut hex = sha.hex();
    hex.truncate(16);
    hex
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::obj;

    #[test]
    fn keys_are_stable() {
        let c = obj! { "author" => "Ana", "createdAt" => "2026-01-01T00:00:00Z", "text" => "t" };
        // sha1("Ana|2026-01-01T00:00:00Z|t"), first 16 hex digits.
        let key = comment_key(&c);
        assert_eq!(key.len(), 16);
        assert!(key.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_eq!(comment_key(&c), key);
        assert_eq!(comment_key(&obj! { "uid" => "c-1" }), "c-1");
        assert_ne!(comment_key(&obj! { "author" => "Bo", "text" => "t" }), key);
    }
}
