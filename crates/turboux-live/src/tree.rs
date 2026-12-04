//! Small helpers to build and read [`Json`] trees.
//!
//! The read views of the service spread the fields of a project file and add their own
//! (`{ ...doc, revision }` in the reference). An ordered [`Json`] tree keeps the key order of
//! the file, so an answer reads like the file and like the answer of the reference.

use turboux_core::json::{Json, ObjectMap};

/// A value that becomes a [`Json`] node. Local trait: the orphan rule forbids `From` here.
pub trait IntoJson {
    /// The value as a tree.
    fn into_json(self) -> Json;
}

impl IntoJson for Json {
    fn into_json(self) -> Json {
        self
    }
}
impl IntoJson for &Json {
    fn into_json(self) -> Json {
        self.clone()
    }
}
impl IntoJson for &str {
    fn into_json(self) -> Json {
        Json::from(self)
    }
}
impl IntoJson for String {
    fn into_json(self) -> Json {
        Json::from(self)
    }
}
impl IntoJson for &String {
    fn into_json(self) -> Json {
        Json::from(self.as_str())
    }
}
impl IntoJson for bool {
    fn into_json(self) -> Json {
        Json::Bool(self)
    }
}
impl IntoJson for u64 {
    fn into_json(self) -> Json {
        Json::from(self)
    }
}
impl IntoJson for usize {
    fn into_json(self) -> Json {
        Json::from(u64::try_from(self).unwrap_or(u64::MAX))
    }
}
impl IntoJson for i64 {
    fn into_json(self) -> Json {
        Json::Number(serde_json::Number::from(self))
    }
}
impl IntoJson for f64 {
    fn into_json(self) -> Json {
        num(self)
    }
}
impl IntoJson for ObjectMap {
    fn into_json(self) -> Json {
        Json::Object(self)
    }
}
impl IntoJson for Vec<Json> {
    fn into_json(self) -> Json {
        Json::Array(self)
    }
}
impl IntoJson for Vec<String> {
    fn into_json(self) -> Json {
        Json::Array(self.into_iter().map(Json::from).collect())
    }
}
impl<T: IntoJson> IntoJson for Option<T> {
    fn into_json(self) -> Json {
        self.map_or(Json::Null, IntoJson::into_json)
    }
}

/// A number node. A value that JSON cannot hold (`NaN`, infinity) becomes `null`, as
/// `JSON.stringify` writes it.
pub fn num(x: f64) -> Json {
    if x.is_finite() && x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_991.0 {
        // The guard keeps the value in the exact integer range of f64.
        #[allow(clippy::cast_possible_truncation)]
        let i = x as i64;
        return Json::Number(serde_json::Number::from(i));
    }
    serde_json::Number::from_f64(x).map_or(Json::Null, Json::Number)
}

/// Builds an object node with ordered keys: `obj! { "a" => 1u64, "b" => "x" }`.
#[macro_export]
macro_rules! obj {
    ($($k:expr => $v:expr),* $(,)?) => {{
        #[allow(unused_mut)]
        let mut m = ::turboux_core::json::ObjectMap::new();
        $( m.insert(::std::boxed::Box::<str>::from($k), $crate::tree::IntoJson::into_json($v)); )*
        ::turboux_core::json::Json::Object(m)
    }};
}

/// Sets a key of an object node (no effect on another node). Insert keeps the position of an
/// existing key, as an assignment in JavaScript does.
pub fn set(target: &mut Json, key: &str, value: impl IntoJson) {
    if let Json::Object(m) = target {
        m.insert(Box::from(key), value.into_json());
    }
}

/// `{ ...doc, key: value }`: a copy of an object with one key set (a new key goes last, an
/// existing key keeps its place). A node that is not an object gives `{ key: value }`.
pub fn spread_with(doc: &Json, key: &str, value: impl IntoJson) -> Json {
    let mut out = match doc {
        Json::Object(m) => Json::Object(m.clone()),
        _ => Json::Object(ObjectMap::new()),
    };
    set(&mut out, key, value);
    out
}

/// The string at a key, when it is one.
pub fn str_at<'a>(doc: &'a Json, key: &str) -> Option<&'a str> {
    doc.get(key).and_then(Json::as_str)
}

/// The array at a key, or an empty slice.
pub fn arr_at<'a>(doc: &'a Json, key: &str) -> &'a [Json] {
    doc.get(key)
        .and_then(Json::as_array)
        .map_or(&[], Vec::as_slice)
}

/// The object at a key, when it is one.
pub fn obj_at<'a>(doc: &'a Json, key: &str) -> Option<&'a ObjectMap> {
    doc.get(key).and_then(Json::as_object)
}

/// JavaScript truthiness of a node.
pub fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) => false,
        Some(Json::Bool(b)) => *b,
        Some(Json::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Json::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// A page of a bounded list (MCP tools): `{ items, total_count, has_more, next_offset }`.
pub fn page(items: &[Json], offset: usize, limit: usize) -> Json {
    let total = items.len();
    let end = offset.saturating_add(limit);
    let slice: Vec<Json> = items.iter().skip(offset).take(limit).cloned().collect();
    obj! {
        "items" => slice,
        "total_count" => total,
        "has_more" => end < total,
        "next_offset" => if end < total { Some(end) } else { None },
    }
}

/// Lower-case hexadecimal text of bytes.
pub fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        for nibble in [b >> 4, b & 15] {
            out.push(char::from(
                DIGITS.get(usize::from(nibble)).copied().unwrap_or(b'0'),
            ));
        }
    }
    out
}

/// True when a name ends with a suffix, compared byte for byte (the reference compares file
/// extensions with `endsWith`, case-sensitive).
pub fn ends_with_exact(name: &str, suffix: &str) -> bool {
    name.as_bytes().ends_with(suffix.as_bytes())
}

/// True when a name ends with `.html` or `.htm`, in any case.
pub fn is_html_name(name: &str) -> bool {
    std::path::Path::new(name)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"))
}

/// The compact text of a tree, with the number text of JavaScript.
pub fn text(v: &Json) -> String {
    turboux_core::json::to_string(v, turboux_core::json::JsonStyle::COMPACT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_print_like_javascript() {
        assert_eq!(text(&num(11.0)), "11");
        assert_eq!(text(&num(0.5)), "0.5");
        assert_eq!(text(&num(f64::NAN)), "null");
        assert_eq!(
            text(&obj! { "a" => 1u64, "b" => Some("x"), "c" => None::<&str> }),
            r#"{"a":1,"b":"x","c":null}"#
        );
    }

    #[test]
    fn spread_keeps_the_order_of_the_file() {
        let doc = obj! { "version" => 1u64, "revision" => 3u64, "groups" => obj! {} };
        let out = spread_with(&doc, "revision", 4u64);
        assert_eq!(text(&out), r#"{"version":1,"revision":4,"groups":{}}"#);
        let out = spread_with(&doc, "exists", true);
        assert_eq!(
            text(&out),
            r#"{"version":1,"revision":3,"groups":{},"exists":true}"#
        );
    }

    #[test]
    fn pages_are_bounded() {
        let items: Vec<Json> = (0..5u64).map(Json::from).collect();
        assert_eq!(
            text(&page(&items, 0, 2)),
            r#"{"items":[0,1],"total_count":5,"has_more":true,"next_offset":2}"#
        );
        assert_eq!(
            text(&page(&items, 4, 2)),
            r#"{"items":[4],"total_count":5,"has_more":false,"next_offset":null}"#
        );
        assert_eq!(
            text(&page(&items, usize::MAX, 2)),
            r#"{"items":[],"total_count":5,"has_more":false,"next_offset":null}"#
        );
    }
}
