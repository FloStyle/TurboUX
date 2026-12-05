//! The JavaScript semantics that the outputs of the reference depend on.
//!
//! The reference tools are JavaScript. Their outputs depend on details of the language: string
//! order by UTF-16 code units, `Number()` and `parseFloat()` of a text, `Math.round`,
//! `toFixed(0)`, the key order of a plain object (integer keys first), `String(value)`, and
//! the whitespace class `\s`. The rules that other crates share live in `turboux-text` and are
//! re-exported here under the names this crate uses; this module adds the JSON tree helpers of
//! the lint tools.

use std::collections::HashMap;

use turboux_core::json::{Json, ObjectMap};

pub use turboux_text::js::{
    cmp, esc_html, is_latin1_space, is_space, latin1, len, pad_end, pad_start, parse_float, round,
    round2, sort_strings, to_fixed0, trim, JS_SPACE_CLASS, LATIN1_SPACE_CLASS,
};
pub use turboux_text::js::{number_text as num_text, to_number as number};
pub use turboux_text::value::{compact, string_of, truthy};

/// `s.slice(0, n)` by UTF-16 units. A cut inside a surrogate pair keeps the whole character.
pub fn prefix(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        if units >= n {
            return s.get(..i).unwrap_or(s);
        }
        units += c.len_utf16();
    }
    s
}

/// A JSON number with the JavaScript text of `n`; `NaN` and infinities give `null`, as
/// `JSON.stringify` does.
pub fn num(n: f64) -> Json {
    serde_json::Number::from_f64(n).map_or(Json::Null, |v| {
        // An integer value is stored as an integer, so the tree reads back as the reference wrote it.
        if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
            #[allow(clippy::cast_possible_truncation)] // Guarded: |n| < 2^53 and integral.
            let i = n as i64;
            if n == 0.0 && n.is_sign_negative() {
                return Json::Number(serde_json::Number::from(0));
            }
            return Json::Number(serde_json::Number::from(i));
        }
        Json::Number(v)
    })
}

/// A count as a JSON number.
pub fn count(n: usize) -> Json {
    Json::Number(serde_json::Number::from(n as u64))
}

/// A count as a float, for arithmetic of the reference (shares, sizes).
#[allow(clippy::cast_precision_loss)] // Counts of elements and files stay far below 2^52.
pub fn countf(n: usize) -> f64 {
    n as f64
}

/// A truthy member of an object (`o.k` used as a condition), or `None`.
pub fn get<'a>(o: &'a Json, key: &str) -> Option<&'a Json> {
    o.get(key).filter(|v| truthy(v))
}

/// A member that is present and not `null` (`o.k ?? default`).
pub fn get_some<'a>(o: &'a Json, key: &str) -> Option<&'a Json> {
    o.get(key).filter(|v| !v.is_null())
}

/// A member as a number with `??` semantics: absent or `null` gives `default`; a text is read
/// with `Number()`; any other kind gives `NaN`.
pub fn get_num(o: &Json, key: &str, default: f64) -> f64 {
    match o.get(key) {
        None | Some(Json::Null) => default,
        Some(v) => to_number(v),
    }
}

/// `Number(value)` of a JSON value.
pub fn to_number(v: &Json) -> f64 {
    match v {
        Json::Null => 0.0,
        Json::Bool(b) => f64::from(u8::from(*b)),
        Json::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Json::String(s) => number(s),
        Json::Array(_) => number(&string_of(v)),
        Json::Object(_) => f64::NAN,
    }
}

/// A member as an array, when it is one.
pub fn get_arr<'a>(o: &'a Json, key: &str) -> Option<&'a Vec<Json>> {
    o.get(key).and_then(Json::as_array)
}

/// A truthy member as text (`String(o.k)`), or `None` when it is falsy.
pub fn get_text(o: &Json, key: &str) -> Option<String> {
    get(o, key).map(string_of)
}

/// True for a canonical array index (`"0"`, `"17"`): JavaScript puts such keys first in an
/// object, in numeric order.
pub fn is_index_key(k: &str) -> bool {
    let b = k.as_bytes();
    match b {
        [b'0'] => true,
        [b'1'..=b'9', rest @ ..] => {
            rest.iter().all(u8::is_ascii_digit) && k.parse::<u64>().is_ok_and(|v| v < 4_294_967_295)
        }
        _ => false,
    }
}

/// A plain JavaScript object under construction: insertion order, a set of an existing key keeps
/// its place, and integer keys come first on output.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct JsObject {
    entries: Vec<(String, Json)>,
    index: HashMap<String, usize>,
}

impl JsObject {
    /// An empty object.
    pub fn new() -> Self {
        JsObject::default()
    }

    /// `o[k] = v`.
    pub fn set(&mut self, k: &str, v: Json) {
        if let Some(&i) = self.index.get(k) {
            if let Some(slot) = self.entries.get_mut(i) {
                slot.1 = v;
            }
        } else {
            self.index.insert(k.to_owned(), self.entries.len());
            self.entries.push((k.to_owned(), v));
        }
    }

    /// `o[k]`.
    pub fn get(&self, k: &str) -> Option<&Json> {
        self.index
            .get(k)
            .and_then(|&i| self.entries.get(i))
            .map(|e| &e.1)
    }

    /// Count of keys.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// True with no key.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// The entries in the order of `Object.entries`.
    pub fn into_entries(self) -> Vec<(String, Json)> {
        let mut entries = self.entries;
        if entries.iter().any(|(k, _)| is_index_key(k)) {
            let (mut ints, rest): (Vec<_>, Vec<_>) =
                entries.into_iter().partition(|(k, _)| is_index_key(k));
            ints.sort_by_key(|(k, _)| k.parse::<u64>().unwrap_or(0));
            ints.extend(rest);
            entries = ints;
        }
        entries
    }

    /// The object as a JSON tree, in the key order of `JSON.stringify`.
    pub fn into_json(self) -> Json {
        let mut map = ObjectMap::with_capacity(self.entries.len());
        for (k, v) in self.into_entries() {
            map.insert(k.into_boxed_str(), v);
        }
        Json::Object(map)
    }
}

/// Order of keys of `Object.keys` for a list of distinct keys in insertion order.
pub fn object_key_order(keys: &mut Vec<String>) {
    if keys.iter().any(|k| is_index_key(k)) {
        let (mut ints, rest): (Vec<_>, Vec<_>) = keys.drain(..).partition(|k| is_index_key(k));
        ints.sort_by_key(|k| k.parse::<u64>().unwrap_or(0));
        ints.extend(rest);
        *keys = ints;
    }
}

/// Builder of a JSON object with a fixed key order (the literal of the reference).
#[derive(Debug, Default)]
pub struct Obj(ObjectMap);

impl Obj {
    /// An empty object.
    pub fn new() -> Self {
        Obj(ObjectMap::new())
    }

    /// Adds a key.
    #[must_use]
    pub fn with(mut self, k: &str, v: impl Into<Json>) -> Self {
        self.0.insert(k.into(), v.into());
        self
    }

    /// Adds a key in place.
    pub fn put(&mut self, k: &str, v: impl Into<Json>) {
        self.0.insert(k.into(), v.into());
    }

    /// The tree.
    pub fn build(self) -> Json {
        Json::Object(self.0)
    }
}

/// A JSON string.
pub fn s(v: &str) -> Json {
    Json::from(v)
}

/// A JSON array of strings.
pub fn str_list<S: AsRef<str>>(items: &[S]) -> Json {
    Json::Array(items.iter().map(|x| Json::from(x.as_ref())).collect())
}

/// Every UTF-16 unit from U+0080 up as a numeric entity (component templates).
pub fn entities_from_0x80(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if u32::from(c) < 0x80 {
            out.push(c);
        } else {
            let mut units = [0u16; 2];
            for u in c.encode_utf16(&mut units) {
                out.push_str("&#");
                out.push_str(&u.to_string());
                out.push(';');
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cmp::Ordering;

    #[test]
    fn numbers_read_as_javascript_does() {
        assert_eq!(number(" 12.5 "), 12.5);
        assert_eq!(number(""), 0.0);
        assert!(number("12px").is_nan());
        assert!(number("inf").is_nan());
        assert_eq!(number("0x10"), 16.0);
        assert_eq!(number("1."), 1.0);
        assert_eq!(number(".5"), 0.5);
        assert_eq!(number("-Infinity"), f64::NEG_INFINITY);
        assert_eq!(parse_float("50%"), 50.0);
        assert_eq!(parse_float("1e3x"), 1000.0);
        assert_eq!(parse_float("1ex"), 1.0);
        assert!(parse_float("px").is_nan());
        assert!(parse_float(".").is_nan());
    }

    #[test]
    fn rounding_matches_math_round_and_to_fixed() {
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(0.499_999_999_999_999_94), 0.0);
        assert_eq!(to_fixed0(0.5), "1");
        assert_eq!(to_fixed0(55.5), "56");
        assert_eq!(to_fixed0(-0.4), "-0");
        assert_eq!(to_fixed0(41.6), "42");
        assert_eq!(round2(1.005), 1.0);
    }

    #[test]
    fn object_order_puts_integer_keys_first() {
        let mut o = JsObject::new();
        o.set("b", Json::from(1u64));
        o.set("10", Json::from(2u64));
        o.set("2", Json::from(3u64));
        o.set("b", Json::from(4u64));
        let keys: Vec<String> = o.into_entries().into_iter().map(|e| e.0).collect();
        assert_eq!(keys, ["2", "10", "b"]);
        assert!(!is_index_key("01"));
        assert!(!is_index_key("4294967295"));
    }

    #[test]
    fn strings_compare_by_utf16_units() {
        // U+FF61 is above U+1F600 in UTF-8 order but below it in UTF-16 order.
        assert_eq!(cmp("\u{1F600}", "\u{FF61}"), Ordering::Less);
        assert_eq!(
            esc_html("<a \"x\">\u{e9}\u{1F600}"),
            "&lt;a &quot;x&quot;&gt;&#233;&#55357;&#56832;"
        );
    }
}
