//! Small helpers on the lossless [`Json`] tree of `turboux-core`.
//!
//! The reference builds plain JavaScript objects and writes them with `JSON.stringify`. The
//! tools here build [`Json`] trees in the same key order and write them with the styles of
//! [`turboux_core::json::JsonStyle`], so the bytes are equal.

use turboux_core::json::{self, Json, JsonStyle, ObjectMap};

pub use turboux_core::json::Json as Value;

/// An object under construction.
#[derive(Default)]
pub struct Obj(pub ObjectMap);

impl Obj {
    /// An empty object.
    pub fn new() -> Self {
        Obj(ObjectMap::new())
    }
    /// Sets a key (a new key goes last; an existing key keeps its place, as in JavaScript).
    #[must_use]
    pub fn set(mut self, key: &str, value: impl Into<Json>) -> Self {
        self.0.insert(key.into(), value.into());
        self
    }
    /// Sets a key in place.
    pub fn put(&mut self, key: &str, value: impl Into<Json>) {
        self.0.insert(key.into(), value.into());
    }
    /// The object as a value.
    pub fn build(self) -> Json {
        Json::Object(self.0)
    }
}

impl From<Obj> for Json {
    fn from(o: Obj) -> Json {
        Json::Object(o.0)
    }
}

/// A number value. A value that is not finite is `null`, as `JSON.stringify` writes it.
pub fn num(v: f64) -> Json {
    serde_json::Number::from_f64(v).map_or(Json::Null, Json::Number)
}

/// An integer count value.
pub fn int(v: usize) -> Json {
    Json::Number(serde_json::Number::from(v as u64))
}

/// A string value.
pub fn s(v: &str) -> Json {
    Json::String(v.into())
}

/// A string value or `null`.
pub fn opt_s(v: Option<&str>) -> Json {
    v.map_or(Json::Null, s)
}

/// A list value.
pub fn arr(items: Vec<Json>) -> Json {
    Json::Array(items)
}

/// A list of strings.
pub fn str_list<'a>(items: impl IntoIterator<Item = &'a str>) -> Json {
    Json::Array(items.into_iter().map(s).collect())
}

/// `v[key]` when `v` is an object.
pub fn get<'a>(v: &'a Json, key: &str) -> Option<&'a Json> {
    v.get(key)
}

/// `v[key]` as text, when it is a string.
pub fn get_str<'a>(v: &'a Json, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Json::as_str)
}

/// `v[key]` as a list (an empty list when absent or not a list).
pub fn get_list<'a>(v: &'a Json, key: &str) -> &'a [Json] {
    v.get(key)
        .and_then(Json::as_array)
        .map_or(&[], Vec::as_slice)
}

/// JavaScript truthiness of a value (`undefined` is `None`).
pub fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) => false,
        Some(Json::Bool(b)) => *b,
        Some(Json::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Json::String(t)) => !t.is_empty(),
        Some(Json::Array(_) | Json::Object(_)) => true,
    }
}

/// A truthy string value of a key (`typeof x === 'string' && x`).
pub fn get_text<'a>(v: &'a Json, key: &str) -> Option<&'a str> {
    get_str(v, key).filter(|t| !t.is_empty())
}

/// `JSON.stringify(v)`.
pub fn compact(v: &Json) -> String {
    json::to_string(v, JsonStyle::COMPACT)
}

/// `asciiJson(v, space) + "\n"` of `geom-util.mjs`.
pub fn ascii_json(v: &Json, space: u8) -> String {
    json::to_string(
        v,
        JsonStyle {
            layout: json::Layout::Indent(space),
            ascii: true,
            newline: true,
        },
    )
}

/// `JSON.stringify(v, null, space) + "\n"`.
pub fn pretty(v: &Json, space: u8) -> String {
    json::to_string(
        v,
        JsonStyle {
            layout: json::Layout::Indent(space),
            ascii: false,
            newline: true,
        },
    )
}

/// `String(v)` of a value for a message (`undefined` is `None`).
pub fn js_string(v: Option<&Json>) -> String {
    match v {
        None => "undefined".to_owned(),
        Some(Json::String(t)) => t.to_string(),
        Some(Json::Null) => "null".to_owned(),
        Some(Json::Bool(b)) => b.to_string(),
        Some(Json::Number(n)) => n.as_f64().map_or_else(|| n.to_string(), crate::js::num),
        Some(Json::Array(items)) => items
            .iter()
            .map(|x| match x {
                Json::Null => String::new(),
                other => js_string(Some(other)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Json::Object(_)) => "[object Object]".to_owned(),
    }
}

/// `JSON.stringify(v)` of a possibly absent value (`undefined` for `None`).
pub fn js_stringify(v: Option<&Json>) -> String {
    v.map_or_else(|| "undefined".to_owned(), compact)
}

/// Parses JSON text with a size limit (`JSON.parse`). `what` names the file in the message.
pub fn parse(bytes: &[u8], limit: usize, what: &str) -> crate::Result<Json> {
    Ok(json::parse(bytes, limit, what)?)
}

/// The number of a value when it is a finite number (`Number.isFinite`).
pub fn finite(v: Option<&Json>) -> Option<f64> {
    v.and_then(Json::as_f64).filter(|f| f.is_finite())
}

/// An integer number value (`Number.isInteger`).
pub fn integer(v: Option<&Json>) -> Option<f64> {
    finite(v).filter(|f| f.fract() == 0.0)
}
