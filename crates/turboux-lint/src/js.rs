//! The JavaScript semantics that the outputs of the reference depend on.
//!
//! The reference tools are JavaScript. Their outputs depend on details of the language: string
//! order by UTF-16 code units, `Number()` and `parseFloat()` of a text, `Math.round`,
//! `toFixed(0)`, the key order of a plain object (integer keys first), `String(value)`, and
//! the whitespace class `\s`. This module gives each one as a small function, so that the rest
//! of the crate states the behavior once.

use std::cmp::Ordering;
use std::collections::HashMap;

use turboux_core::json::{self, Json, ObjectMap};

/// The characters of `\s` in a JavaScript regular expression, as the body of a character class
/// of the `regex` crate (Unicode mode). It differs from the `\s` of `regex`: U+0085 is out,
/// U+FEFF is in.
pub const JS_SPACE_CLASS: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// The characters of `\s` for a text read as latin1 (one character per byte), as the body of a
/// character class of a `regex::bytes` pattern with Unicode off.
pub const LATIN1_SPACE_CLASS: &str = r"\t\n\x0B\x0C\r \xA0";

/// True for a character of `\s` in JavaScript.
pub fn is_space(c: char) -> bool {
    json::is_js_space(c)
}

/// True for a byte of `\s` in a latin1 text.
pub fn is_latin1_space(b: u8) -> bool {
    matches!(b, b'\t' | b'\n' | 0x0B | 0x0C | b'\r' | b' ' | 0xA0)
}

/// `String.prototype.trim`.
pub fn trim(s: &str) -> &str {
    json::js_trim(s)
}

/// A latin1 text: each byte becomes the character of the same code (`readFileSync(f, 'latin1')`).
pub fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| char::from(b)).collect()
}

/// Order of two strings as JavaScript compares them: by UTF-16 code units.
pub fn cmp(a: &str, b: &str) -> Ordering {
    if a.is_ascii() && b.is_ascii() {
        return a.cmp(b);
    }
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Sorts strings as `Array.prototype.sort()` with no comparator does (UTF-16 order, stable).
pub fn sort_strings<S: AsRef<str>>(list: &mut [S]) {
    list.sort_by(|a, b| cmp(a.as_ref(), b.as_ref()));
}

/// Length of a string in UTF-16 code units (`s.length`).
pub fn len(s: &str) -> usize {
    json::js_len(s)
}

/// `s.padEnd(n)`.
pub fn pad_end(s: &str, n: usize) -> String {
    let l = len(s);
    let mut out = String::with_capacity(s.len() + n.saturating_sub(l));
    out.push_str(s);
    for _ in l..n {
        out.push(' ');
    }
    out
}

/// `s.padStart(n)`.
pub fn pad_start(s: &str, n: usize) -> String {
    let l = len(s);
    let mut out = String::with_capacity(s.len() + n.saturating_sub(l));
    for _ in l..n {
        out.push(' ');
    }
    out.push_str(s);
    out
}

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

/// The text of a number as `String(n)` gives it.
pub fn num_text(n: f64) -> String {
    json::js_number_text(n)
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

/// `Math.round`: halves go up (toward positive infinity).
pub fn round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// `Math.round(x * 100) / 100`.
pub fn round2(x: f64) -> f64 {
    round(x * 100.0) / 100.0
}

/// `x.toFixed(0)`: the nearest integer of the exact value, ties up, `-` kept for a negative
/// value that rounds to zero.
pub fn to_fixed0(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_owned();
    }
    if x.abs() >= 1e21 {
        return num_text(x);
    }
    let neg = x < 0.0;
    let a = x.abs();
    let f = a.floor();
    let n = if a - f >= 0.5 { f + 1.0 } else { f };
    let digits = format!("{n:.0}");
    if neg {
        format!("-{digits}")
    } else {
        digits
    }
}

fn decimal_prefix(s: &str) -> usize {
    let b = s.as_bytes();
    let mut i = 0;
    if matches!(b.first(), Some(b'+' | b'-')) {
        i = 1;
    }
    if s.get(i..).is_some_and(|r| r.starts_with("Infinity")) {
        return i + 8;
    }
    let digits = |from: usize| {
        let mut j = from;
        while b.get(j).is_some_and(u8::is_ascii_digit) {
            j += 1;
        }
        j
    };
    let int_end = digits(i);
    let mut end = int_end;
    let mut any = int_end > i;
    if b.get(end) == Some(&b'.') {
        let frac_end = digits(end + 1);
        if frac_end > end + 1 || any {
            any = any || frac_end > end + 1;
            end = frac_end;
        }
    }
    if !any {
        return 0;
    }
    if matches!(b.get(end), Some(b'e' | b'E')) {
        let mut k = end + 1;
        if matches!(b.get(k), Some(b'+' | b'-')) {
            k += 1;
        }
        let exp_end = digits(k);
        if exp_end > k {
            end = exp_end;
        }
    }
    end
}

fn parse_decimal(t: &str) -> f64 {
    let body = t.trim_start_matches(['+', '-']);
    let neg = t.starts_with('-');
    let v = if body == "Infinity" {
        f64::INFINITY
    } else {
        body.parse::<f64>().unwrap_or(f64::NAN)
    };
    if neg {
        -v
    } else {
        v
    }
}

/// `Number(text)`: white space trimmed, empty is 0, decimal or `0x`/`0o`/`0b` integer, else `NaN`.
pub fn number(text: &str) -> f64 {
    let t = trim(text);
    if t.is_empty() {
        return 0.0;
    }
    let lower = t.get(..2).map(str::to_ascii_lowercase);
    let radix = match lower.as_deref() {
        Some("0x") => Some(16),
        Some("0o") => Some(8),
        Some("0b") => Some(2),
        _ => None,
    };
    if let Some(radix) = radix {
        let digits = t.get(2..).unwrap_or("");
        if digits.is_empty() {
            return f64::NAN;
        }
        let mut v = 0.0_f64;
        for c in digits.chars() {
            match c.to_digit(radix) {
                Some(d) => v = v * f64::from(radix) + f64::from(d),
                None => return f64::NAN,
            }
        }
        return v;
    }
    if decimal_prefix(t) == t.len() {
        parse_decimal(t)
    } else {
        f64::NAN
    }
}

/// `parseFloat(text)`: the longest decimal prefix after leading white space, else `NaN`.
pub fn parse_float(text: &str) -> f64 {
    let t = text.trim_start_matches(is_space);
    let end = decimal_prefix(t);
    if end == 0 {
        return f64::NAN;
    }
    t.get(..end).map_or(f64::NAN, parse_decimal)
}

/// `String(value)` of a JSON value.
pub fn string_of(v: &Json) -> String {
    match v {
        Json::Null => "null".to_owned(),
        Json::Bool(b) => b.to_string(),
        Json::Number(n) => n.as_f64().map_or_else(|| n.to_string(), num_text),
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

/// Truthiness of a JSON value in JavaScript.
pub fn truthy(v: &Json) -> bool {
    match v {
        Json::Null => false,
        Json::Bool(b) => *b,
        Json::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Json::String(s) => !s.is_empty(),
        Json::Array(_) | Json::Object(_) => true,
    }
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
        [] => false,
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

/// Text for HTML: escapes `& < > "` and writes every UTF-16 unit from U+007F up as a numeric
/// entity (`escHtml` of the reference).
pub fn esc_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 16);
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c if u32::from(c) < 0x7f => out.push(c),
            c => {
                let mut units = [0u16; 2];
                for u in c.encode_utf16(&mut units) {
                    out.push_str("&#");
                    out.push_str(&u.to_string());
                    out.push(';');
                }
            }
        }
    }
    out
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

/// `JSON.stringify(value)` of a tree.
pub fn compact(v: &Json) -> String {
    json::to_string(v, json::JsonStyle::COMPACT)
}

#[cfg(test)]
mod tests {
    use super::*;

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
