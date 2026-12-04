//! JSON with the value rules of JavaScript.
//!
//! The reference build reads side files with `JSON.parse`, picks values with JavaScript rules
//! (truthiness, `Number(...)`, `String(...)`) and writes the page config with `JSON.stringify`.
//! The page config must be byte-equal to the reference, so this module keeps those rules:
//!
//! - a duplicate key keeps the place of its first occurrence and the value of the last one;
//! - numbers are `f64`, written as JavaScript writes them;
//! - `JSON.stringify` writes the keys that are array indexes ("0", "17") first, in number
//!   order, then the other keys in insertion order;
//! - `undefined` leaves a key out of an object and is `null` in an array.
//!
//! The project contract types of `turboux-core` stay the types of record for the files. This
//! module is only the JavaScript value view that the build config needs.

use std::collections::HashMap;
use std::fmt::{self, Write as _};

use serde::de::{self, Deserializer, MapAccess, SeqAccess, Visitor};
use turboux_core::json::{is_js_space, js_trim, write_js_number};

use crate::error::{BuildError, BuildResult};

/// A JavaScript value read from JSON or made by the build.
#[derive(Clone, Debug, PartialEq, Default)]
pub enum JsValue {
    /// `undefined`: left out of an object, `null` in an array.
    #[default]
    Undefined,
    /// `null`.
    Null,
    /// A boolean.
    Bool(bool),
    /// A number.
    Num(f64),
    /// A string.
    Str(String),
    /// A string that holds a lone UTF-16 surrogate (a cut made by `slice` on a pair).
    Units(Vec<u16>),
    /// An array.
    Arr(Vec<JsValue>),
    /// An object with its keys in insertion order.
    Obj(JsObject),
}

/// The keys and values of an object, in insertion order.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct JsObject {
    entries: Vec<(String, JsValue)>,
}

impl JsObject {
    /// An empty object.
    pub fn new() -> Self {
        Self::default()
    }

    /// The value of a key.
    pub fn get(&self, key: &str) -> Option<&JsValue> {
        self.entries.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    /// Sets a key: a new key goes last, a known key keeps its place.
    pub fn set(&mut self, key: &str, value: JsValue) {
        if let Some(slot) = self.entries.iter_mut().find(|(k, _)| k == key) {
            slot.1 = value;
        } else {
            self.entries.push((key.to_owned(), value));
        }
    }

    /// Appends a key that the caller knows to be new.
    pub fn push(&mut self, key: &str, value: JsValue) {
        self.entries.push((key.to_owned(), value));
    }

    /// The entries in insertion order.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &JsValue)> {
        self.entries.iter().map(|(k, v)| (k.as_str(), v))
    }

    /// Count of keys.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// True when the object has no key.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

impl JsValue {
    /// `v[key]` for an object; `undefined` for anything else.
    pub fn get(&self, key: &str) -> &JsValue {
        static UNDEFINED: JsValue = JsValue::Undefined;
        match self {
            JsValue::Obj(o) => o.get(key).unwrap_or(&UNDEFINED),
            _ => &UNDEFINED,
        }
    }

    /// The text of a string value.
    pub fn as_str(&self) -> Option<&str> {
        match self {
            JsValue::Str(s) => Some(s),
            _ => None,
        }
    }

    /// The elements of an array (`Array.isArray`).
    pub fn as_array(&self) -> Option<&[JsValue]> {
        match self {
            JsValue::Arr(a) => Some(a),
            _ => None,
        }
    }

    /// The object, when the value is a plain object.
    pub fn as_object(&self) -> Option<&JsObject> {
        match self {
            JsValue::Obj(o) => Some(o),
            _ => None,
        }
    }

    /// A finite number (`Number.isFinite`).
    pub fn finite(&self) -> Option<f64> {
        match self {
            JsValue::Num(n) if n.is_finite() => Some(*n),
            _ => None,
        }
    }

    /// JavaScript truthiness.
    pub fn truthy(&self) -> bool {
        match self {
            JsValue::Undefined | JsValue::Null => false,
            JsValue::Bool(b) => *b,
            JsValue::Num(n) => *n != 0.0 && !n.is_nan(),
            JsValue::Str(s) => !s.is_empty(),
            JsValue::Units(u) => !u.is_empty(),
            JsValue::Arr(_) | JsValue::Obj(_) => true,
        }
    }

    /// `typeof v === 'object'` (null included, as in JavaScript).
    pub fn is_object_type(&self) -> bool {
        matches!(self, JsValue::Null | JsValue::Arr(_) | JsValue::Obj(_))
    }

    /// `a || b`: `self` when truthy, else `other`.
    pub fn or<'a>(&'a self, other: &'a JsValue) -> &'a JsValue {
        if self.truthy() {
            self
        } else {
            other
        }
    }

    /// `Number(v)` (`ToNumber`). Objects give `NaN`; an array goes through its string form.
    pub fn to_number(&self) -> f64 {
        match self {
            JsValue::Undefined | JsValue::Obj(_) => f64::NAN,
            JsValue::Null => 0.0,
            JsValue::Bool(b) => f64::from(u8::from(*b)),
            JsValue::Num(n) => *n,
            JsValue::Str(s) => string_to_number(s),
            JsValue::Units(u) => string_to_number(&String::from_utf16_lossy(u)),
            JsValue::Arr(_) => string_to_number(&self.to_js_string()),
        }
    }

    /// `String(v)`.
    pub fn to_js_string(&self) -> String {
        let mut out = String::new();
        self.write_js_string(&mut out, 0);
        out
    }

    fn write_js_string(&self, out: &mut String, depth: usize) {
        match self {
            JsValue::Undefined => out.push_str("undefined"),
            JsValue::Null => out.push_str("null"),
            JsValue::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            JsValue::Num(n) => {
                if n.is_nan() {
                    out.push_str("NaN");
                } else if n.is_infinite() {
                    out.push_str(if *n > 0.0 { "Infinity" } else { "-Infinity" });
                } else {
                    write_js_number(*n, out);
                }
            }
            JsValue::Str(s) => out.push_str(s),
            JsValue::Units(u) => out.push_str(&String::from_utf16_lossy(u)),
            JsValue::Arr(a) => {
                // Array.prototype.join: null and undefined give an empty text. The depth bound
                // only guards the stack; JSON input is at most 128 levels deep.
                if depth > 200 {
                    return;
                }
                for (i, v) in a.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    if !matches!(v, JsValue::Undefined | JsValue::Null) {
                        v.write_js_string(out, depth + 1);
                    }
                }
            }
            JsValue::Obj(_) => out.push_str("[object Object]"),
        }
    }

    /// Length in UTF-16 units, for a string value.
    pub fn str_len(&self) -> Option<usize> {
        match self {
            JsValue::Str(s) => Some(turboux_core::json::js_len(s)),
            JsValue::Units(u) => Some(u.len()),
            _ => None,
        }
    }
}

impl From<&str> for JsValue {
    fn from(s: &str) -> Self {
        JsValue::Str(s.to_owned())
    }
}
impl From<String> for JsValue {
    fn from(s: String) -> Self {
        JsValue::Str(s)
    }
}
impl From<f64> for JsValue {
    fn from(n: f64) -> Self {
        JsValue::Num(n)
    }
}
impl From<bool> for JsValue {
    fn from(b: bool) -> Self {
        JsValue::Bool(b)
    }
}

/// `SameValueZero` of two values, as `Array.prototype.includes` and `Map` use it. Two arrays or
/// objects are never equal: the values come from different parses.
pub fn same_value_zero(a: &JsValue, b: &JsValue) -> bool {
    match (a, b) {
        (JsValue::Undefined, JsValue::Undefined) | (JsValue::Null, JsValue::Null) => true,
        (JsValue::Bool(x), JsValue::Bool(y)) => x == y,
        // SameValueZero: NaN equals NaN, 0 equals -0; an exact comparison otherwise.
        #[allow(clippy::float_cmp)]
        (JsValue::Num(x), JsValue::Num(y)) => x == y || (x.is_nan() && y.is_nan()),
        (JsValue::Str(x), JsValue::Str(y)) => x == y,
        (JsValue::Units(x), JsValue::Units(y)) => x == y,
        _ => false,
    }
}

/// `str.slice(0, n)` in UTF-16 units. A cut inside a surrogate pair keeps the lone high
/// surrogate, as JavaScript does.
pub fn js_slice(s: &str, n: usize) -> JsValue {
    let mut units: Vec<u16> = Vec::with_capacity(n.min(s.len()));
    for unit in s.encode_utf16() {
        if units.len() >= n {
            break;
        }
        units.push(unit);
    }
    match String::from_utf16(&units) {
        Ok(text) => JsValue::Str(text),
        Err(_) => JsValue::Units(units),
    }
}

/// `StringToNumber` of ECMAScript: trimmed decimal text, `Infinity`, or a `0x`, `0o`, `0b`
/// integer. Anything else is `NaN`; an empty text is 0.
#[allow(clippy::many_single_char_names)] // Byte scanner: i, j, k are offsets, b, c bytes.
pub fn string_to_number(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    let b = t.as_bytes();
    if b.len() > 2 && b.first() == Some(&b'0') {
        let radix = match b.get(1) {
            Some(b'x' | b'X') => 16,
            Some(b'o' | b'O') => 8,
            Some(b'b' | b'B') => 2,
            _ => 0,
        };
        if radix != 0 {
            let mut v = 0.0_f64;
            for c in t.chars().skip(2) {
                match c.to_digit(radix) {
                    Some(d) => v = v * f64::from(radix) + f64::from(d),
                    None => return f64::NAN,
                }
            }
            return v;
        }
    }
    let (sign, rest) = match t.strip_prefix('-') {
        Some(r) => (-1.0, r),
        None => (1.0, t.strip_prefix('+').unwrap_or(t)),
    };
    if rest == "Infinity" {
        return sign * f64::INFINITY;
    }
    if !is_decimal_literal(rest) {
        return f64::NAN;
    }
    rest.parse::<f64>().map_or(f64::NAN, |v| sign * v)
}

/// `StrUnsignedDecimalLiteral`: digits with an optional fraction and exponent; ".5" and "5."
/// are allowed, "." alone is not.
fn is_decimal_literal(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    let int_start = i;
    while b.get(i).is_some_and(u8::is_ascii_digit) {
        i += 1;
    }
    let mut digits = i > int_start;
    if b.get(i) == Some(&b'.') {
        i += 1;
        let f = i;
        while b.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1;
        }
        digits |= i > f;
    }
    if !digits {
        return false;
    }
    if matches!(b.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(b.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        let e = i;
        while b.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1;
        }
        if i == e {
            return false;
        }
    }
    i == b.len()
}

// ---------------------------------------------------------------------------------------------
// Parse

/// `JSON.parse` of bytes. Fails above `limit` bytes, on bad UTF-8, bad JSON or a nesting deeper
/// than 128 levels. A duplicate key keeps its first place and its last value.
///
/// Difference from `JSON.parse`: a lone surrogate escape (`"\ud800"`) is refused, and a byte
/// order mark is refused (as `JSON.parse` does for `readFileSync(f, 'utf8')` text).
pub fn parse(bytes: &[u8], limit: usize, what: &str) -> BuildResult<JsValue> {
    if bytes.len() > limit {
        return Err(BuildError::fail(format!(
            "{what}: larger than {limit} bytes"
        )));
    }
    let mut de = serde_json::Deserializer::from_slice(bytes);
    let v = de
        .deserialize_any(JsVisitor)
        .and_then(|v| de.end().map(|()| v))
        .map_err(|e| BuildError::fail(format!("{what}: {e}")))?;
    Ok(v)
}

struct JsVisitor;

impl<'de> Visitor<'de> for JsVisitor {
    type Value = JsValue;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a JSON value")
    }
    fn visit_unit<E: de::Error>(self) -> Result<JsValue, E> {
        Ok(JsValue::Null)
    }
    fn visit_bool<E: de::Error>(self, v: bool) -> Result<JsValue, E> {
        Ok(JsValue::Bool(v))
    }
    // JSON number text to the nearest f64, as JavaScript reads it.
    #[allow(clippy::cast_precision_loss)]
    fn visit_u64<E: de::Error>(self, v: u64) -> Result<JsValue, E> {
        Ok(JsValue::Num(v as f64))
    }
    #[allow(clippy::cast_precision_loss)]
    fn visit_i64<E: de::Error>(self, v: i64) -> Result<JsValue, E> {
        Ok(JsValue::Num(v as f64))
    }
    fn visit_f64<E: de::Error>(self, v: f64) -> Result<JsValue, E> {
        Ok(JsValue::Num(v))
    }
    fn visit_str<E: de::Error>(self, v: &str) -> Result<JsValue, E> {
        Ok(JsValue::Str(v.to_owned()))
    }
    fn visit_string<E: de::Error>(self, v: String) -> Result<JsValue, E> {
        Ok(JsValue::Str(v))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<JsValue, A::Error> {
        let mut out = Vec::new();
        while let Some(v) = seq.next_element_seed(Seed)? {
            out.push(v);
        }
        Ok(JsValue::Arr(out))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<JsValue, A::Error> {
        let mut obj = JsObject::new();
        let mut index: HashMap<String, usize> = HashMap::new();
        while let Some(key) = map.next_key::<String>()? {
            let value = map.next_value_seed(Seed)?;
            if let Some(&i) = index.get(&key) {
                if let Some(slot) = obj.entries.get_mut(i) {
                    slot.1 = value;
                }
            } else {
                index.insert(key.clone(), obj.entries.len());
                obj.entries.push((key, value));
            }
        }
        Ok(JsValue::Obj(obj))
    }
}

struct Seed;

impl<'de> de::DeserializeSeed<'de> for Seed {
    type Value = JsValue;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<JsValue, D::Error> {
        d.deserialize_any(JsVisitor)
    }
}

// ---------------------------------------------------------------------------------------------
// Convert to and from the core tree

/// Converts a `turboux-core` JSON tree to a JavaScript value.
pub fn from_core(v: &turboux_core::json::Json) -> JsValue {
    use turboux_core::json::Json;
    match v {
        Json::Null => JsValue::Null,
        Json::Bool(b) => JsValue::Bool(*b),
        Json::Number(n) => JsValue::Num(n.as_f64().unwrap_or(f64::NAN)),
        Json::String(s) => JsValue::Str(s.to_string()),
        Json::Array(a) => JsValue::Arr(a.iter().map(from_core).collect()),
        Json::Object(m) => {
            let mut o = JsObject::new();
            for (k, v) in m.iter() {
                o.push(k, from_core(v));
            }
            JsValue::Obj(o)
        }
    }
}

/// Converts a JavaScript value to a `turboux-core` JSON tree (`undefined` keys left out, a
/// number that is not finite becomes `null`, as `JSON.stringify` does).
pub fn to_core(v: &JsValue) -> turboux_core::json::Json {
    use turboux_core::json::{Json, ObjectMap};
    match v {
        JsValue::Undefined | JsValue::Null => Json::Null,
        JsValue::Bool(b) => Json::Bool(*b),
        JsValue::Num(n) => serde_json::Number::from_f64(*n).map_or(Json::Null, Json::Number),
        JsValue::Str(s) => Json::String(s.as_str().into()),
        JsValue::Units(u) => Json::String(String::from_utf16_lossy(u).into()),
        JsValue::Arr(a) => Json::Array(a.iter().map(to_core).collect()),
        JsValue::Obj(o) => {
            let mut m = ObjectMap::with_capacity(o.len());
            for (k, v) in o.iter() {
                if !matches!(v, JsValue::Undefined) {
                    m.insert(k.into(), to_core(v));
                }
            }
            Json::Object(m)
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Write

/// How [`stringify()`] writes strings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Escape {
    /// As `JSON.stringify`.
    Plain,
    /// `jsonForScript` of the reference: every UTF-16 unit from U+007F up and every `<` is
    /// written as `\uXXXX`, so the text is ASCII and cannot close a `<script>` element or open
    /// a comment (`</script`, `<!--`), and U+2028 / U+2029 cannot end a line of the script.
    Script,
}

/// `JSON.stringify(v, null, indent)`. `indent` 0 is the compact form. A top-level `undefined`
/// gives an empty text.
pub fn stringify(v: &JsValue, indent: usize, escape: Escape) -> String {
    let mut out = String::with_capacity(256);
    write_value(v, indent, 0, escape, &mut out);
    out
}

/// Appends a string literal as `JSON.stringify` writes it.
pub fn write_str(s: &str, escape: Escape, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        write_char(c, escape, out);
    }
    out.push('"');
}

fn write_units(u: &[u16], escape: Escape, out: &mut String) {
    out.push('"');
    for r in char::decode_utf16(u.iter().copied()) {
        match r {
            Ok(c) => write_char(c, escape, out),
            // A lone surrogate: JSON.stringify writes it as an escape.
            Err(e) => {
                let _ = write!(out, "\\u{:04x}", e.unpaired_surrogate());
            }
        }
    }
    out.push('"');
}

fn write_char(c: char, escape: Escape, out: &mut String) {
    match c {
        '"' => out.push_str("\\\""),
        '\\' => out.push_str("\\\\"),
        '\u{8}' => out.push_str("\\b"),
        '\u{c}' => out.push_str("\\f"),
        '\n' => out.push_str("\\n"),
        '\r' => out.push_str("\\r"),
        '\t' => out.push_str("\\t"),
        c if (c as u32) < 0x20 => {
            let _ = write!(out, "\\u{:04x}", c as u32);
        }
        c if escape == Escape::Script && ((c as u32) >= 0x7f || c == '<') => {
            let mut units = [0u16; 2];
            for unit in c.encode_utf16(&mut units) {
                let _ = write!(out, "\\u{unit:04x}");
            }
        }
        c => out.push(c),
    }
}

/// An array index key ("0", "1", ... up to 2^32 - 2): `JSON.stringify` writes these first.
fn array_index(key: &str) -> Option<u32> {
    let b = key.as_bytes();
    if b.is_empty() || b.len() > 10 || (b.len() > 1 && b.first() == Some(&b'0')) {
        return None;
    }
    if !b.iter().all(u8::is_ascii_digit) {
        return None;
    }
    key.parse::<u64>()
        .ok()
        .filter(|n| *n < u64::from(u32::MAX))
        .and_then(|n| u32::try_from(n).ok())
}

/// The keys of an object in the order of `JSON.stringify`.
fn ordered(o: &JsObject) -> Vec<(&str, &JsValue)> {
    let mut idx: Vec<(u32, &str, &JsValue)> = Vec::new();
    let mut rest: Vec<(&str, &JsValue)> = Vec::with_capacity(o.len());
    for (k, v) in o.iter() {
        match array_index(k) {
            Some(n) => idx.push((n, k, v)),
            None => rest.push((k, v)),
        }
    }
    if idx.is_empty() {
        return rest;
    }
    idx.sort_by_key(|x| x.0);
    let mut out: Vec<(&str, &JsValue)> = idx.into_iter().map(|(_, k, v)| (k, v)).collect();
    out.extend(rest);
    out
}

fn newline(indent: usize, depth: usize, out: &mut String) {
    out.push('\n');
    for _ in 0..indent * depth {
        out.push(' ');
    }
}

fn write_value(v: &JsValue, indent: usize, depth: usize, escape: Escape, out: &mut String) {
    match v {
        JsValue::Undefined => {}
        JsValue::Null => out.push_str("null"),
        JsValue::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        JsValue::Num(n) => write_js_number(*n, out),
        JsValue::Str(s) => write_str(s, escape, out),
        JsValue::Units(u) => write_units(u, escape, out),
        JsValue::Arr(a) => {
            if a.is_empty() {
                out.push_str("[]");
                return;
            }
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if indent > 0 {
                    newline(indent, depth + 1, out);
                }
                if matches!(x, JsValue::Undefined) {
                    out.push_str("null");
                } else {
                    write_value(x, indent, depth + 1, escape, out);
                }
            }
            if indent > 0 {
                newline(indent, depth, out);
            }
            out.push(']');
        }
        JsValue::Obj(o) => {
            let entries: Vec<(&str, &JsValue)> = ordered(o)
                .into_iter()
                .filter(|(_, x)| !matches!(x, JsValue::Undefined))
                .collect();
            if entries.is_empty() {
                out.push_str("{}");
                return;
            }
            out.push('{');
            for (i, (k, x)) in entries.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if indent > 0 {
                    newline(indent, depth + 1, out);
                }
                write_str(k, escape, out);
                out.push(':');
                if indent > 0 {
                    out.push(' ');
                }
                write_value(x, indent, depth + 1, escape, out);
            }
            if indent > 0 {
                newline(indent, depth, out);
            }
            out.push('}');
        }
    }
}

/// True for a JavaScript white space character of the Latin-1 range (the `\s` class of a
/// regular expression run over a page read as Latin-1).
pub fn is_latin1_space(b: u8) -> bool {
    matches!(b, b'\t' | b'\n' | 0x0b | 0x0c | b'\r' | b' ' | 0xa0)
}

/// `str.trim()` of JavaScript.
pub fn trim(s: &str) -> &str {
    js_trim(s)
}

/// True for a character that `trim` removes.
pub fn is_space(c: char) -> bool {
    is_js_space(c)
}

#[cfg(test)]
#[allow(clippy::float_cmp)]
mod tests {
    use super::*;

    fn p(s: &str) -> JsValue {
        parse(s.as_bytes(), 1 << 20, "t").unwrap()
    }

    #[test]
    fn duplicate_keys_and_key_order() {
        let v = p(r#"{"b":1,"a":2,"b":3,"10":4,"2":5,"01":6}"#);
        assert_eq!(
            stringify(&v, 0, Escape::Plain),
            r#"{"2":5,"10":4,"b":3,"a":2,"01":6}"#
        );
    }

    #[test]
    fn script_escape() {
        let v = p("{\"x\":\"</script><!--\u{2028}\u{e9}\u{1f600}\"}");
        assert_eq!(
            stringify(&v, 0, Escape::Script),
            "{\"x\":\"\\u003c/script>\\u003c!--\\u2028\\u00e9\\ud83d\\ude00\"}"
        );
    }

    #[test]
    fn numbers_and_strings() {
        assert_eq!(string_to_number(" 12 "), 12.0);
        assert_eq!(string_to_number("0x10"), 16.0);
        assert!(string_to_number("1e").is_nan());
        assert_eq!(string_to_number("-Infinity"), f64::NEG_INFINITY);
        assert!(string_to_number("inf").is_nan());
        assert_eq!(string_to_number(".5"), 0.5);
        assert_eq!(string_to_number(""), 0.0);
        assert_eq!(p("[5]").to_number(), 5.0);
        assert!(p("[5,6]").to_number().is_nan());
        assert_eq!(p("[null]").to_js_string(), "");
        assert_eq!(
            stringify(&p("[1.0,1e2,-0,1e21,0.000001,1e-7]"), 0, Escape::Plain),
            "[1,100,0,1e+21,0.000001,1e-7]"
        );
    }

    #[test]
    fn slice_keeps_a_lone_surrogate() {
        let v = js_slice("a\u{1f600}", 2);
        assert_eq!(stringify(&v, 0, Escape::Plain), "\"a\\ud83d\"");
        assert_eq!(js_slice("abc", 2), JsValue::from("ab"));
    }

    #[test]
    fn indent_layout() {
        let v = p(r#"{"a":[1,{"b":[]}],"c":{}}"#);
        assert_eq!(
            stringify(&v, 1, Escape::Plain),
            "{\n \"a\": [\n  1,\n  {\n   \"b\": []\n  }\n ],\n \"c\": {}\n}"
        );
    }
}
