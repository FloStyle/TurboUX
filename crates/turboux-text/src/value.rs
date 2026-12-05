//! `String(v)`, truthiness and `JSON.stringify` of a JSON value.

use turboux_core::json::{self, Json};

use crate::js::number_text;

/// `String(value)` of a JSON value: `null`, `true`, the number text, the string, the items
/// joined by `,` (a `null` item is empty), `[object Object]`.
pub fn string_of(v: &Json) -> String {
    match v {
        Json::Null => "null".to_owned(),
        Json::Bool(b) => b.to_string(),
        Json::Number(n) => n.as_f64().map_or_else(|| n.to_string(), number_text),
        Json::String(s) => s.to_string(),
        Json::Array(items) => items
            .iter()
            .map(|x| match x {
                Json::Null => String::new(),
                other => string_of(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Json::Object(_) => "[object Object]".to_owned(),
    }
}

/// Truthiness of a JSON value in JavaScript: `null`, `false`, `0`, `""` are false.
pub fn truthy(v: &Json) -> bool {
    match v {
        Json::Null => false,
        Json::Bool(b) => *b,
        Json::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Json::String(s) => !s.is_empty(),
        Json::Array(_) | Json::Object(_) => true,
    }
}

/// `JSON.stringify(value)` of a tree.
pub fn compact(v: &Json) -> String {
    json::to_string(v, json::JsonStyle::COMPACT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(t: &str) -> Json {
        json::parse(t.as_bytes(), 1 << 20, "t").unwrap()
    }

    #[test]
    fn string_of_and_truthy_follow_javascript() {
        for (src, text, t) in [
            ("null", "null", false),
            ("true", "true", true),
            ("0", "0", false),
            ("-0.0", "0", false),
            ("1.50", "1.5", true),
            ("1e21", "1e+21", true),
            ("\"\"", "", false),
            ("\"x\"", "x", true),
            ("[]", "", true),
            ("[1,null,[2,3],\"a\"]", "1,,2,3,a", true),
            ("{}", "[object Object]", true),
        ] {
            let v = parse(src);
            assert_eq!(string_of(&v), text, "{src}");
            assert_eq!(truthy(&v), t, "{src}");
        }
        assert_eq!(
            compact(&parse("{ \"b\": [1, 2.5], \"a\": \"\\u00e9\" }")),
            "{\"b\":[1,2.5],\"a\":\"\u{e9}\"}"
        );
    }
}
