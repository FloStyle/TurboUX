//! Lossless JSON for project files.
//!
//! The project files are read and written by several tools. Two rules of the reference
//! implementation drive this module:
//!
//! - Key order is data. A file keeps the order of its keys, so that a diff of a write shows only
//!   the change. [`Json`] and [`OrderedMap`] keep the order of the source, and
//!   [`reorder_like`] applies the order of a loaded file to a value before it is written again.
//! - The writers of the reference use `JSON.stringify`. [`JsonStyle`] reproduces each writer
//!   byte for byte: number text, escapes, indentation, and the one-record-per-line layout of
//!   the live service (`formatJson` of `server/live-files.js`).
//!
//! Every parse has a byte limit and the depth limit of `serde_json` (128 levels). A duplicate key
//! in an object is an error, never a silent "last one wins".

use std::collections::HashSet;
use std::fmt::{self, Write as _};
use std::marker::PhantomData;

use serde::de::{self, DeserializeOwned, IntoDeserializer, MapAccess, SeqAccess, Visitor};
use serde::ser::{SerializeMap, SerializeSeq};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::error::{CoreError, CoreResult};

// ---------------------------------------------------------------------------------------------
// JavaScript string and number rules

/// Length of a string as JavaScript counts it (UTF-16 code units).
///
/// The bounds of the reference (`value.length <= max`) count UTF-16 units. A character outside
/// the Basic Multilingual Plane counts as 2.
pub fn js_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// True for the characters that `String.prototype.trim` removes (`WhiteSpace` and
/// `LineTerminator` of ECMAScript).
pub fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\u{9}' | '\u{a}' | '\u{b}' | '\u{c}' | '\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

/// `String.prototype.trim` of JavaScript.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// Appends the text that JavaScript gives for a number (`String(n)`, `JSON.stringify(n)`).
///
/// The digits are the shortest that read back to the same `f64`; the layout follows
/// `Number::toString` of ECMAScript: plain digits for exponents up to 21, exponent form with a
/// sign outside that range, `0` for negative zero. A value that is not finite gives `null`, as
/// `JSON.stringify` does.
pub fn write_js_number(value: f64, out: &mut String) {
    if !value.is_finite() {
        out.push_str("null");
        return;
    }
    if value == 0.0 {
        out.push('0');
        return;
    }
    if value < 0.0 {
        out.push('-');
    }
    // `{:e}` gives the shortest round-trip digits: "1.2345e-7", "5e0".
    let sci = format!("{:e}", value.abs());
    let (mantissa, exponent) = sci.split_once('e').unwrap_or((sci.as_str(), "0"));
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    let exponent: i64 = exponent.parse().unwrap_or(0);
    let k = i64::try_from(digits.len()).unwrap_or(i64::MAX);
    let n = exponent + 1;
    if k <= n && n <= 21 {
        out.push_str(&digits);
        for _ in 0..(n - k) {
            out.push('0');
        }
    } else if 0 < n && n <= 21 {
        let split = usize::try_from(n).unwrap_or(0).min(digits.len());
        let (a, b) = digits.split_at(split);
        out.push_str(a);
        out.push('.');
        out.push_str(b);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        for _ in 0..(-n) {
            out.push('0');
        }
        out.push_str(&digits);
    } else {
        let mut chars = digits.chars();
        if let Some(first) = chars.next() {
            out.push(first);
        }
        let rest: String = chars.collect();
        if !rest.is_empty() {
            out.push('.');
            out.push_str(&rest);
        }
        out.push('e');
        out.push(if n >= 1 { '+' } else { '-' });
        let _ = write!(out, "{}", (n - 1).abs());
    }
}

/// The JavaScript text of a number, see [`write_js_number`].
pub fn js_number_text(value: f64) -> String {
    let mut s = String::new();
    write_js_number(value, &mut s);
    s
}

/// Appends a JSON string literal as `JSON.stringify` writes it. With `ascii`, every UTF-16 unit
/// from U+007F up is written as `\uXXXX` (lower case), as `ascii()` of the reference does.
pub fn write_js_string(s: &str, ascii: bool, out: &mut String) {
    out.push('"');
    for c in s.chars() {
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
            c if ascii && (c as u32) >= 0x7f => {
                let mut units = [0u16; 2];
                for unit in c.encode_utf16(&mut units) {
                    let _ = write!(out, "\\u{unit:04x}");
                }
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

// ---------------------------------------------------------------------------------------------
// Ordered map

/// A key type of an [`OrderedMap`]: plain text or a validated identifier.
pub trait MapKey: Sized + Clone + Eq + std::hash::Hash {
    /// Checks and converts a key read from a file. The error text names the rule.
    fn from_key(key: String) -> Result<Self, String>;
    /// The key text.
    fn key_str(&self) -> &str;
}

impl MapKey for Box<str> {
    fn from_key(key: String) -> Result<Self, String> {
        Ok(key.into_boxed_str())
    }
    fn key_str(&self) -> &str {
        self
    }
}

impl MapKey for String {
    fn from_key(key: String) -> Result<Self, String> {
        Ok(key)
    }
    fn key_str(&self) -> &str {
        self
    }
}

/// A JSON object that keeps the order of its keys and refuses duplicate keys.
///
/// Lookups are linear. The maps of the project files are small (a few hundred entries); a
/// caller that does many lookups in a large map builds an index once ([`OrderedMap::index`]).
#[derive(Clone, PartialEq)]
pub struct OrderedMap<K, V> {
    entries: Vec<(K, V)>,
}

impl<K, V> Default for OrderedMap<K, V> {
    fn default() -> Self {
        OrderedMap {
            entries: Vec::new(),
        }
    }
}

impl<K: fmt::Debug, V: fmt::Debug> fmt::Debug for OrderedMap<K, V> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_map()
            .entries(self.entries.iter().map(|(k, v)| (k, v)))
            .finish()
    }
}

impl<K: MapKey, V> OrderedMap<K, V> {
    /// An empty map.
    pub fn new() -> Self {
        OrderedMap::default()
    }

    /// An empty map with room for `n` entries.
    pub fn with_capacity(n: usize) -> Self {
        OrderedMap {
            entries: Vec::with_capacity(n),
        }
    }

    /// Number of entries.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// True when the map has no entry.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// The value of a key.
    pub fn get(&self, key: &str) -> Option<&V> {
        self.entries
            .iter()
            .find(|(k, _)| k.key_str() == key)
            .map(|(_, v)| v)
    }

    /// The value of a key, for a change.
    pub fn get_mut(&mut self, key: &str) -> Option<&mut V> {
        self.entries
            .iter_mut()
            .find(|(k, _)| k.key_str() == key)
            .map(|(_, v)| v)
    }

    /// True when the key is in the map.
    pub fn contains_key(&self, key: &str) -> bool {
        self.get(key).is_some()
    }

    /// Sets a value. An existing key keeps its position (as a JavaScript object property does);
    /// a new key goes at the end. Returns the previous value.
    pub fn insert(&mut self, key: K, value: V) -> Option<V> {
        if let Some(slot) = self
            .entries
            .iter_mut()
            .find(|(k, _)| k.key_str() == key.key_str())
        {
            return Some(std::mem::replace(&mut slot.1, value));
        }
        self.entries.push((key, value));
        None
    }

    /// Removes a key and keeps the order of the other entries.
    pub fn remove(&mut self, key: &str) -> Option<V> {
        let pos = self.entries.iter().position(|(k, _)| k.key_str() == key)?;
        Some(self.entries.remove(pos).1)
    }

    /// Entries in order.
    pub fn iter(&self) -> impl Iterator<Item = (&K, &V)> {
        self.entries.iter().map(|(k, v)| (k, v))
    }

    /// Entries in order, values for a change.
    pub fn iter_mut(&mut self) -> impl Iterator<Item = (&K, &mut V)> {
        self.entries.iter_mut().map(|(k, v)| (&*k, v))
    }

    /// Keys in order.
    pub fn keys(&self) -> impl Iterator<Item = &K> {
        self.entries.iter().map(|(k, _)| k)
    }

    /// Values in order.
    pub fn values(&self) -> impl Iterator<Item = &V> {
        self.entries.iter().map(|(_, v)| v)
    }

    /// A hash index of the keys, for many lookups in a large map.
    pub fn index(&self) -> std::collections::HashMap<&str, &V> {
        self.entries.iter().map(|(k, v)| (k.key_str(), v)).collect()
    }

    /// Keeps only the entries for which `keep` is true, in order.
    pub fn retain(&mut self, mut keep: impl FnMut(&K, &V) -> bool) {
        self.entries.retain(|(k, v)| keep(k, v));
    }

    /// Moves the entries out, in order.
    pub fn into_entries(self) -> Vec<(K, V)> {
        self.entries
    }
}

impl<K: MapKey, V> FromIterator<(K, V)> for OrderedMap<K, V> {
    /// Builds a map in linear time; a repeated key keeps its first position and its last value.
    fn from_iter<I: IntoIterator<Item = (K, V)>>(iter: I) -> Self {
        let mut entries: Vec<(K, V)> = Vec::new();
        let mut index: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        for (k, v) in iter {
            if let Some(slot) = index.get(k.key_str()).and_then(|&i| entries.get_mut(i)) {
                slot.1 = v;
            } else {
                index.insert(k.key_str().to_owned(), entries.len());
                entries.push((k, v));
            }
        }
        OrderedMap { entries }
    }
}

impl<K: MapKey, V: Serialize> Serialize for OrderedMap<K, V> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.entries.len()))?;
        for (k, v) in &self.entries {
            map.serialize_entry(k.key_str(), v)?;
        }
        map.end()
    }
}

/// Small maps check duplicates with a scan; larger ones with a hash set of the keys.
const DUP_SCAN_LIMIT: usize = 16;

impl<'de, K: MapKey, V: Deserialize<'de>> Deserialize<'de> for OrderedMap<K, V> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct MapVisitor<K, V>(PhantomData<(K, V)>);
        impl<'de, K: MapKey, V: Deserialize<'de>> Visitor<'de> for MapVisitor<K, V> {
            type Value = OrderedMap<K, V>;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a JSON object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut access: A) -> Result<Self::Value, A::Error> {
                let mut entries: Vec<(K, V)> =
                    Vec::with_capacity(access.size_hint().unwrap_or(0).min(4096));
                let mut seen: Option<HashSet<String>> = None;
                while let Some(raw) = access.next_key::<String>()? {
                    if seen.is_none() && entries.len() >= DUP_SCAN_LIMIT {
                        seen = Some(
                            entries
                                .iter()
                                .map(|(k, _)| k.key_str().to_owned())
                                .collect(),
                        );
                    }
                    let duplicate = match seen.as_mut() {
                        Some(set) => !set.insert(raw.clone()),
                        None => entries.iter().any(|(k, _)| k.key_str() == raw),
                    };
                    if duplicate {
                        return Err(de::Error::custom(format!(
                            "duplicate key {}",
                            truncate_for_message(&raw)
                        )));
                    }
                    let key = K::from_key(raw).map_err(de::Error::custom)?;
                    let value = access.next_value::<V>()?;
                    entries.push((key, value));
                }
                Ok(OrderedMap { entries })
            }
        }
        deserializer.deserialize_map(MapVisitor(PhantomData))
    }
}

fn truncate_for_message(s: &str) -> String {
    let mut out: String = s.chars().take(60).collect();
    if out.len() < s.len() {
        out.push_str("...");
    }
    format!("{out:?}")
}

impl<K: MapKey, V: ts_rs::TS> ts_rs::TS for OrderedMap<K, V> {
    type WithoutGenerics = OrderedMap<Box<str>, ts_rs::Dummy>;
    type OptionInnerType = Self;
    fn ident(_: &ts_rs::Config) -> String {
        "Record".to_owned()
    }
    fn name(cfg: &ts_rs::Config) -> String {
        format!("{{ [key: string]: {} }}", V::name(cfg))
    }
    fn inline(cfg: &ts_rs::Config) -> String {
        format!("{{ [key: string]: {} }}", V::inline(cfg))
    }
    fn visit_dependencies(v: &mut impl ts_rs::TypeVisitor)
    where
        Self: 'static,
    {
        V::visit_dependencies(v);
    }
    fn visit_generics(v: &mut impl ts_rs::TypeVisitor)
    where
        Self: 'static,
    {
        V::visit_generics(v);
        v.visit::<V>();
    }
}

// ---------------------------------------------------------------------------------------------
// Json value

/// A JSON object with ordered keys.
pub type ObjectMap = OrderedMap<Box<str>, Json>;

/// A JSON value that keeps the key order of its objects and the exact number kind.
///
/// Use it for the parts of a file that the model does not type (owner notes, forward
/// compatible fields, opaque documents of other tools).
#[derive(Clone, PartialEq, Default)]
pub enum Json {
    /// `null`.
    #[default]
    Null,
    /// `true` or `false`.
    Bool(bool),
    /// A number, as `serde_json` read it (unsigned, signed or float).
    Number(serde_json::Number),
    /// A string.
    String(Box<str>),
    /// An array.
    Array(Vec<Json>),
    /// An object with ordered keys.
    Object(ObjectMap),
}

impl fmt::Debug for Json {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&to_string(self, JsonStyle::COMPACT))
    }
}

impl Json {
    /// The object map, when the value is an object.
    pub fn as_object(&self) -> Option<&ObjectMap> {
        match self {
            Json::Object(m) => Some(m),
            _ => None,
        }
    }
    /// The object map for a change, when the value is an object.
    pub fn as_object_mut(&mut self) -> Option<&mut ObjectMap> {
        match self {
            Json::Object(m) => Some(m),
            _ => None,
        }
    }
    /// The array, when the value is an array.
    pub fn as_array(&self) -> Option<&Vec<Json>> {
        match self {
            Json::Array(a) => Some(a),
            _ => None,
        }
    }
    /// The text, when the value is a string.
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::String(s) => Some(s),
            _ => None,
        }
    }
    /// The value as `f64`, when the value is a number.
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Json::Number(n) => n.as_f64(),
            _ => None,
        }
    }
    /// The value as a non-negative integer, when it is one (`Number.isInteger(v) && v >= 0`).
    pub fn as_u64(&self) -> Option<u64> {
        match self {
            Json::Number(n) => n.as_u64().or_else(|| {
                n.as_f64().and_then(|f| {
                    if f >= 0.0 && f.fract() == 0.0 && f <= 9_007_199_254_740_991.0 {
                        // The guard above keeps the value in the exact integer range of f64.
                        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                        Some(f as u64)
                    } else {
                        None
                    }
                })
            }),
            _ => None,
        }
    }
    /// The value of a key, when the value is an object.
    pub fn get(&self, key: &str) -> Option<&Json> {
        self.as_object().and_then(|m| m.get(key))
    }
    /// True for `null`.
    pub fn is_null(&self) -> bool {
        matches!(self, Json::Null)
    }
    /// The JavaScript `typeof` class of the value, for error messages.
    pub fn kind(&self) -> &'static str {
        match self {
            Json::Null => "null",
            Json::Bool(_) => "boolean",
            Json::Number(_) => "number",
            Json::String(_) => "string",
            Json::Array(_) => "array",
            Json::Object(_) => "object",
        }
    }
}

impl From<&str> for Json {
    fn from(s: &str) -> Self {
        Json::String(s.into())
    }
}
impl From<String> for Json {
    fn from(s: String) -> Self {
        Json::String(s.into_boxed_str())
    }
}
impl From<u64> for Json {
    fn from(n: u64) -> Self {
        Json::Number(n.into())
    }
}
impl From<bool> for Json {
    fn from(b: bool) -> Self {
        Json::Bool(b)
    }
}

impl Serialize for Json {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Json::Null => serializer.serialize_unit(),
            Json::Bool(b) => serializer.serialize_bool(*b),
            Json::Number(n) => n.serialize(serializer),
            Json::String(s) => serializer.serialize_str(s),
            Json::Array(a) => {
                let mut seq = serializer.serialize_seq(Some(a.len()))?;
                for v in a {
                    seq.serialize_element(v)?;
                }
                seq.end()
            }
            Json::Object(m) => m.serialize(serializer),
        }
    }
}

impl<'de> Deserialize<'de> for Json {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct JsonVisitor;
        impl<'de> Visitor<'de> for JsonVisitor {
            type Value = Json;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_unit<E: de::Error>(self) -> Result<Json, E> {
                Ok(Json::Null)
            }
            fn visit_none<E: de::Error>(self) -> Result<Json, E> {
                Ok(Json::Null)
            }
            fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<Json, D::Error> {
                Json::deserialize(d)
            }
            fn visit_bool<E: de::Error>(self, v: bool) -> Result<Json, E> {
                Ok(Json::Bool(v))
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Json, E> {
                Ok(Json::Number(v.into()))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Json, E> {
                Ok(Json::Number(v.into()))
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Json, E> {
                serde_json::Number::from_f64(v)
                    .map(Json::Number)
                    .ok_or_else(|| E::custom("a number is not finite"))
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Json, E> {
                Ok(Json::String(v.into()))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Json, E> {
                Ok(Json::String(v.into_boxed_str()))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Json, A::Error> {
                let mut out = Vec::with_capacity(seq.size_hint().unwrap_or(0).min(4096));
                while let Some(v) = seq.next_element::<Json>()? {
                    out.push(v);
                }
                Ok(Json::Array(out))
            }
            fn visit_map<A: MapAccess<'de>>(self, access: A) -> Result<Json, A::Error> {
                let map = OrderedMap::<Box<str>, Json>::deserialize(
                    de::value::MapAccessDeserializer::new(access),
                )?;
                Ok(Json::Object(map))
            }
        }
        deserializer.deserialize_any(JsonVisitor)
    }
}

impl ts_rs::TS for Json {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;
    fn name(_: &ts_rs::Config) -> String {
        "JsonValue".to_owned()
    }
    fn inline(_: &ts_rs::Config) -> String {
        "null | boolean | number | string | Array<JsonValue> | { [key: string]: JsonValue }"
            .to_owned()
    }
    fn decl(cfg: &ts_rs::Config) -> String {
        format!("type JsonValue = {};", Self::inline(cfg))
    }
    fn decl_concrete(cfg: &ts_rs::Config) -> String {
        Self::decl(cfg)
    }
    fn docs() -> Option<String> {
        Some("Any JSON value. Used for parts that the model keeps as they are.".to_owned())
    }
}

// ---------------------------------------------------------------------------------------------
// Deserializer over a Json tree (typed views with no second text parse)

/// Error of a typed read from a [`Json`] tree.
pub type TreeError = de::value::Error;

impl<'de> IntoDeserializer<'de, TreeError> for &'de Json {
    type Deserializer = Self;
    fn into_deserializer(self) -> Self {
        self
    }
}

impl<'de> Deserializer<'de> for &'de Json {
    type Error = TreeError;

    fn deserialize_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, TreeError> {
        match self {
            Json::Null => visitor.visit_unit(),
            Json::Bool(b) => visitor.visit_bool(*b),
            Json::Number(n) => {
                if let Some(u) = n.as_u64() {
                    visitor.visit_u64(u)
                } else if let Some(i) = n.as_i64() {
                    visitor.visit_i64(i)
                } else {
                    visitor.visit_f64(n.as_f64().unwrap_or(0.0))
                }
            }
            Json::String(s) => visitor.visit_borrowed_str(s),
            Json::Array(a) => {
                let mut seq = de::value::SeqDeserializer::new(a.iter());
                let value = visitor.visit_seq(&mut seq)?;
                seq.end()?;
                Ok(value)
            }
            Json::Object(m) => {
                let mut map =
                    de::value::MapDeserializer::new(m.iter().map(|(k, v)| (k.as_ref(), v)));
                let value = visitor.visit_map(&mut map)?;
                map.end()?;
                Ok(value)
            }
        }
    }

    fn deserialize_option<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, TreeError> {
        match self {
            Json::Null => visitor.visit_none(),
            other => visitor.visit_some(other),
        }
    }

    fn deserialize_newtype_struct<V: Visitor<'de>>(
        self,
        _name: &'static str,
        visitor: V,
    ) -> Result<V::Value, TreeError> {
        visitor.visit_newtype_struct(self)
    }

    fn deserialize_enum<V: Visitor<'de>>(
        self,
        _name: &'static str,
        _variants: &'static [&'static str],
        visitor: V,
    ) -> Result<V::Value, TreeError> {
        match self {
            Json::String(s) => visitor.visit_enum(s.as_ref().into_deserializer()),
            Json::Object(m) if m.len() == 1 => {
                let mut it = m.iter();
                match it.next() {
                    Some((k, v)) => visitor.visit_enum(TreeEnum {
                        variant: k.as_ref(),
                        value: v,
                    }),
                    None => Err(de::Error::custom("empty enum object")),
                }
            }
            other => Err(de::Error::invalid_type(
                de::Unexpected::Other(other.kind()),
                &"a string or an object with one key",
            )),
        }
    }

    serde::forward_to_deserialize_any! {
        bool i8 i16 i32 i64 i128 u8 u16 u32 u64 u128 f32 f64 char str string
        bytes byte_buf unit unit_struct seq tuple
        tuple_struct map struct identifier ignored_any
    }
}

struct TreeEnum<'de> {
    variant: &'de str,
    value: &'de Json,
}

impl<'de> de::EnumAccess<'de> for TreeEnum<'de> {
    type Error = TreeError;
    type Variant = &'de Json;
    fn variant_seed<V: de::DeserializeSeed<'de>>(
        self,
        seed: V,
    ) -> Result<(V::Value, &'de Json), TreeError> {
        let v = seed.deserialize(de::value::BorrowedStrDeserializer::<TreeError>::new(
            self.variant,
        ))?;
        Ok((v, self.value))
    }
}

impl<'de> de::VariantAccess<'de> for &'de Json {
    type Error = TreeError;
    fn unit_variant(self) -> Result<(), TreeError> {
        Ok(())
    }
    fn newtype_variant_seed<T: de::DeserializeSeed<'de>>(
        self,
        seed: T,
    ) -> Result<T::Value, TreeError> {
        seed.deserialize(self)
    }
    fn tuple_variant<V: Visitor<'de>>(
        self,
        _len: usize,
        visitor: V,
    ) -> Result<V::Value, TreeError> {
        self.deserialize_any(visitor)
    }
    fn struct_variant<V: Visitor<'de>>(
        self,
        _fields: &'static [&'static str],
        visitor: V,
    ) -> Result<V::Value, TreeError> {
        self.deserialize_any(visitor)
    }
}

// ---------------------------------------------------------------------------------------------
// Parse

/// Parses bytes into a [`Json`] tree.
///
/// Fails with [`CoreError::TooLarge`] above `limit` bytes, and with [`CoreError::Malformed`] on
/// bad UTF-8, bad JSON, a duplicate key, a nesting deeper than 128 levels or trailing data.
/// `what` names the file or body in the message.
pub fn parse(bytes: &[u8], limit: usize, what: &str) -> CoreResult<Json> {
    parse_typed(bytes, limit, what)
}

/// Parses bytes straight into a typed value, with the same checks as [`parse`].
///
/// Use it for large files whose layout the tool owns (golden geometry): there is no tree and no
/// key order to keep. Unknown keys of a lenient type are not checked for duplicates here.
pub fn parse_typed<T: DeserializeOwned>(bytes: &[u8], limit: usize, what: &str) -> CoreResult<T> {
    if bytes.len() > limit {
        return Err(CoreError::TooLarge {
            what: what.to_owned(),
            limit: limit as u64,
            unit: "bytes",
        });
    }
    // A UTF-8 byte order mark is not JSON; the reference refuses it too (JSON.parse).
    serde_json::from_slice(bytes).map_err(|e| CoreError::malformed(what, e))
}

/// Reads a typed value from a [`Json`] tree. `what` names the file or body in the message.
pub fn from_tree<'a, T: Deserialize<'a>>(tree: &'a Json, what: &str) -> CoreResult<T> {
    T::deserialize(tree).map_err(|e| CoreError::malformed(what, e))
}

/// Converts a typed value to a [`Json`] tree, with JavaScript number text.
///
/// Fails only when the value cannot be written as JSON (a map with a key that is not text).
pub fn to_tree<T: Serialize + ?Sized>(value: &T) -> CoreResult<Json> {
    let mut bytes = Vec::with_capacity(256);
    let mut ser = serde_json::Serializer::with_formatter(&mut bytes, JsFormatter);
    value
        .serialize(&mut ser)
        .map_err(|e| CoreError::malformed("value", e))?;
    serde_json::from_slice(&bytes).map_err(|e| CoreError::malformed("value", e))
}

/// `serde_json` formatter that writes floats as JavaScript does.
struct JsFormatter;

impl serde_json::ser::Formatter for JsFormatter {
    fn write_f64<W: ?Sized + std::io::Write>(
        &mut self,
        writer: &mut W,
        value: f64,
    ) -> std::io::Result<()> {
        writer.write_all(js_number_text(value).as_bytes())
    }
    fn write_f32<W: ?Sized + std::io::Write>(
        &mut self,
        writer: &mut W,
        value: f32,
    ) -> std::io::Result<()> {
        writer.write_all(js_number_text(f64::from(value)).as_bytes())
    }
}

// ---------------------------------------------------------------------------------------------
// Write

/// Indentation and line layout of a JSON text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layout {
    /// One line, no space (`JSON.stringify(v)`).
    Compact,
    /// `JSON.stringify(v, null, n)`.
    Indent(u8),
    /// `formatJson` of the live service: one top-level key per line; a list of objects or a
    /// map of objects gets one compact record per line.
    Records,
}

/// The exact text form of one writer of the reference.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct JsonStyle {
    /// Indentation and line layout.
    pub layout: Layout,
    /// Escape every character from U+007F up as `\uXXXX`.
    pub ascii: bool,
    /// End the text with one line feed.
    pub newline: bool,
}

impl JsonStyle {
    /// Writes of the live service (`ascii(formatJson(doc))`).
    pub const SERVICE: JsonStyle = JsonStyle {
        layout: Layout::Records,
        ascii: true,
        newline: true,
    };
    /// Writes of the command line tools (`asciiJson(doc, 2) + "\n"`, `writeRevisioned`).
    pub const TOOL: JsonStyle = JsonStyle {
        layout: Layout::Indent(2),
        ascii: true,
        newline: true,
    };
    /// Contract files and `latest.json` (`writeAsciiJson(file, doc)`: one space, ASCII).
    pub const CONTRACT: JsonStyle = JsonStyle {
        layout: Layout::Indent(1),
        ascii: true,
        newline: true,
    };
    /// Golden geometry and index files (`JSON.stringify(doc, null, 1)`, no final line feed).
    pub const GOLDEN: JsonStyle = JsonStyle {
        layout: Layout::Indent(1),
        ascii: false,
        newline: false,
    };
    /// Hand-written files and fixtures (`JSON.stringify(doc, null, 2) + "\n"`).
    pub const AUTHORED: JsonStyle = JsonStyle {
        layout: Layout::Indent(2),
        ascii: false,
        newline: true,
    };
    /// One journal line (no line feed: the journal adds it).
    pub const JOURNAL: JsonStyle = JsonStyle {
        layout: Layout::Compact,
        ascii: true,
        newline: false,
    };
    /// `JSON.stringify(v)`.
    pub const COMPACT: JsonStyle = JsonStyle {
        layout: Layout::Compact,
        ascii: false,
        newline: false,
    };
    /// Every style above, in the order a detector tries them.
    pub const ALL: [JsonStyle; 7] = [
        JsonStyle::SERVICE,
        JsonStyle::TOOL,
        JsonStyle::CONTRACT,
        JsonStyle::GOLDEN,
        JsonStyle::AUTHORED,
        JsonStyle::JOURNAL,
        JsonStyle::COMPACT,
    ];
}

/// Writes a tree as text in a style.
pub fn to_string(value: &Json, style: JsonStyle) -> String {
    let mut out = String::with_capacity(256);
    match style.layout {
        Layout::Compact => write_value(value, None, 0, style.ascii, &mut out),
        Layout::Indent(n) => write_value(value, Some(usize::from(n)), 0, style.ascii, &mut out),
        Layout::Records => write_records(value, style.ascii, &mut out),
    }
    if style.newline && !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

/// Writes a typed value as text in a style (see [`to_tree`] and [`to_string`]).
pub fn to_text<T: Serialize + ?Sized>(value: &T, style: JsonStyle) -> CoreResult<String> {
    Ok(to_string(&to_tree(value)?, style))
}

/// The style whose text equals `bytes` for the tree `value`, if one does.
pub fn detect_style(bytes: &[u8], value: &Json) -> Option<JsonStyle> {
    JsonStyle::ALL
        .into_iter()
        .find(|s| to_string(value, *s).as_bytes() == bytes)
}

fn write_number(n: &serde_json::Number, out: &mut String) {
    if let Some(u) = n.as_u64() {
        let _ = write!(out, "{u}");
    } else if let Some(i) = n.as_i64() {
        let _ = write!(out, "{i}");
    } else {
        write_js_number(n.as_f64().unwrap_or(0.0), out);
    }
}

fn newline_indent(indent: usize, depth: usize, out: &mut String) {
    out.push('\n');
    for _ in 0..indent * depth {
        out.push(' ');
    }
}

fn write_value(value: &Json, indent: Option<usize>, depth: usize, ascii: bool, out: &mut String) {
    match value {
        Json::Null => out.push_str("null"),
        Json::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Json::Number(n) => write_number(n, out),
        Json::String(s) => write_js_string(s, ascii, out),
        Json::Array(items) => {
            if items.is_empty() {
                out.push_str("[]");
                return;
            }
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if let Some(n) = indent {
                    newline_indent(n, depth + 1, out);
                }
                write_value(item, indent, depth + 1, ascii, out);
            }
            if let Some(n) = indent {
                newline_indent(n, depth, out);
            }
            out.push(']');
        }
        Json::Object(map) => {
            if map.is_empty() {
                out.push_str("{}");
                return;
            }
            out.push('{');
            for (i, (k, v)) in map.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if let Some(n) = indent {
                    newline_indent(n, depth + 1, out);
                }
                write_js_string(k, ascii, out);
                out.push(':');
                if indent.is_some() {
                    out.push(' ');
                }
                write_value(v, indent, depth + 1, ascii, out);
            }
            if let Some(n) = indent {
                newline_indent(n, depth, out);
            }
            out.push('}');
        }
    }
}

fn is_plain_object(v: &Json) -> bool {
    matches!(v, Json::Object(_))
}

/// `formatJson` of `server/live-files.js`.
fn write_records(doc: &Json, ascii: bool, out: &mut String) {
    let Json::Object(map) = doc else {
        write_value(doc, Some(2), 0, ascii, out);
        out.push('\n');
        return;
    };
    out.push_str("{\n");
    for (i, (k, v)) in map.iter().enumerate() {
        if i > 0 {
            out.push_str(",\n");
        }
        out.push_str("  ");
        write_js_string(k, ascii, out);
        out.push_str(": ");
        match v {
            Json::Array(items) if !items.is_empty() && items.iter().all(is_plain_object) => {
                out.push_str("[\n");
                for (j, item) in items.iter().enumerate() {
                    if j > 0 {
                        out.push_str(",\n");
                    }
                    out.push_str("    ");
                    write_value(item, None, 0, ascii, out);
                }
                out.push_str("\n  ]");
            }
            Json::Object(inner) if !inner.is_empty() && inner.values().all(is_plain_object) => {
                out.push_str("{\n");
                for (j, (a, b)) in inner.iter().enumerate() {
                    if j > 0 {
                        out.push_str(",\n");
                    }
                    out.push_str("    ");
                    write_js_string(a, ascii, out);
                    out.push_str(": ");
                    write_value(b, None, 0, ascii, out);
                }
                out.push_str("\n  }");
            }
            other => write_value(other, None, 0, ascii, out),
        }
    }
    out.push_str("\n}\n");
}

// ---------------------------------------------------------------------------------------------
// Key order

/// Gives the objects of `value` the key order of the matching objects of `template`.
///
/// Objects match by key, arrays by index. A key of `value` that the template does not have keeps
/// its relative order after the known keys, as a new property of a JavaScript object does. Keys
/// of the template that `value` lost are ignored. Cost: linear in the size of both trees, with
/// one hash index per object of more than 16 keys.
pub fn reorder_like(value: &mut Json, template: &Json) {
    match (value, template) {
        (Json::Object(map), Json::Object(tpl)) => {
            let entries = std::mem::take(&mut map.entries);
            let index: std::collections::HashMap<Box<str>, usize> = entries
                .iter()
                .enumerate()
                .map(|(i, (k, _))| (k.clone(), i))
                .collect();
            let mut slots: Vec<Option<(Box<str>, Json)>> = entries.into_iter().map(Some).collect();
            let mut ordered: Vec<(Box<str>, Json)> = Vec::with_capacity(slots.len());
            for (tk, tv) in tpl.iter() {
                if let Some(&i) = index.get(tk.as_ref()) {
                    if let Some((k, mut v)) = slots.get_mut(i).and_then(Option::take) {
                        reorder_like(&mut v, tv);
                        ordered.push((k, v));
                    }
                }
            }
            ordered.extend(slots.into_iter().flatten());
            map.entries = ordered;
        }
        (Json::Array(items), Json::Array(tpl)) => {
            for (v, t) in items.iter_mut().zip(tpl.iter()) {
                reorder_like(v, t);
            }
        }
        _ => {}
    }
}

/// Puts `revision` after `format` and `version`, as `withRevision` of the live service does.
/// The other keys keep their order. A value that is not an object is left as it is.
pub fn with_revision(doc: &mut Json, revision: u64) {
    let Json::Object(map) = doc else { return };
    let entries = std::mem::take(&mut map.entries);
    let mut head: Vec<(Box<str>, Json)> = Vec::with_capacity(entries.len() + 1);
    let mut rest: Vec<(Box<str>, Json)> = Vec::with_capacity(entries.len());
    let mut format = None;
    let mut version = None;
    for (k, v) in entries {
        match k.as_ref() {
            "format" => format = Some((k, v)),
            "version" => version = Some((k, v)),
            "revision" => {}
            _ => rest.push((k, v)),
        }
    }
    head.extend(format);
    head.extend(version);
    head.push(("revision".into(), Json::from(revision)));
    head.extend(rest);
    map.entries = head;
}

/// The `revision` of a document: a non-negative integer at the top level, else 0
/// (`revisionOf` of the reference).
pub fn revision_of(doc: &Json) -> u64 {
    doc.get("revision").and_then(Json::as_u64).unwrap_or(0)
}

// ---------------------------------------------------------------------------------------------
// Field helpers for serde

/// Serde helpers for a field that can be absent, `null` or a value (`Option<Option<T>>`).
///
/// Use with `#[serde(default, skip_serializing_if = "Option::is_none", with = "crate::json::nullable")]`.
/// Absent stays absent and `null` stays `null` on write, so a round trip keeps the file.
pub mod nullable {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    /// Writes `Some(None)` as `null` and `Some(Some(v))` as `v`.
    #[allow(clippy::ref_option, clippy::option_option)]
    pub fn serialize<T: Serialize, S: Serializer>(
        value: &Option<Option<T>>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        match value {
            Some(Some(v)) => v.serialize(serializer),
            _ => serializer.serialize_none(),
        }
    }

    /// Reads a present key: `null` gives `Some(None)`.
    #[allow(clippy::option_option)]
    pub fn deserialize<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<Option<T>>, D::Error> {
        Option::<T>::deserialize(deserializer).map(Some)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        // Values from `String(n)` of Node 24.
        for (v, want) in [
            (0.0, "0"),
            (-0.0, "0"),
            (-1.0, "-1"),
            (0.1, "0.1"),
            (19.5, "19.5"),
            (100.0, "100"),
            (1e21, "1e+21"),
            (1e-7, "1e-7"),
            (123_456_789_012_345_680_000.0, "123456789012345680000"),
            (f64::MAX, "1.7976931348623157e+308"),
            (5e-324, "5e-324"),
            (-2.5e-8, "-2.5e-8"),
            (0.000_001, "0.000001"),
            (123.456, "123.456"),
            (4.35, "4.35"),
            (1.0 / 3.0, "0.3333333333333333"),
            (9_007_199_254_740_992.0, "9007199254740992"),
            (-1e100, "-1e+100"),
        ] {
            assert_eq!(js_number_text(v), want, "{v:e}");
        }
        assert_eq!(js_number_text(f64::NAN), "null");
    }

    #[test]
    fn records_layout_matches_format_json() {
        // Texts of `ascii(formatJson(doc))` of the reference.
        for (doc, want) in [
            ("{}", "{\n\n}\n"),
            (r#"{"a":[]}"#, "{\n  \"a\": []\n}\n"),
            (r#"{"a":{}}"#, "{\n  \"a\": {}\n}\n"),
            (r#"{"a":[1,{"b":2}]}"#, "{\n  \"a\": [1,{\"b\":2}]\n}\n"),
            (
                r#"{"a":{"x":{},"y":1}}"#,
                "{\n  \"a\": {\"x\":{},\"y\":1}\n}\n",
            ),
            (r#"{"a":[{}]}"#, "{\n  \"a\": [\n    {}\n  ]\n}\n"),
            (
                r#"{"m":{"k":{}}}"#,
                "{\n  \"m\": {\n    \"k\": {}\n  }\n}\n",
            ),
            ("[1,2]", "[\n  1,\n  2\n]\n"),
            (
                r#"{"s":"\u0001\u007f\u00e9\ud83d\ude00\"\\/"}"#,
                "{\n  \"s\": \"\\u0001\\u007f\\u00e9\\ud83d\\ude00\\\"\\\\/\"\n}\n",
            ),
        ] {
            let tree = parse(doc.as_bytes(), 1024, "t").unwrap();
            assert_eq!(to_string(&tree, JsonStyle::SERVICE), want, "{doc}");
        }
    }

    #[test]
    fn key_order_is_kept_and_reapplied() {
        let source = parse(
            br#"{"b":1,"a":{"y":1,"x":2},"c":[{"q":1,"p":2}]}"#,
            1024,
            "t",
        )
        .unwrap();
        let mut value = parse(
            br#"{"a":{"x":3,"y":1,"z":0},"new":true,"c":[{"p":2,"q":1}],"b":1}"#,
            1024,
            "t",
        )
        .unwrap();
        reorder_like(&mut value, &source);
        assert_eq!(
            to_string(&value, JsonStyle::COMPACT),
            r#"{"b":1,"a":{"y":1,"x":3,"z":0},"c":[{"q":1,"p":2}],"new":true}"#
        );
        let mut doc = parse(
            br#"{"note":"n","version":1,"format":"f","revision":3}"#,
            1024,
            "t",
        )
        .unwrap();
        with_revision(&mut doc, 4);
        assert_eq!(
            to_string(&doc, JsonStyle::COMPACT),
            r#"{"format":"f","version":1,"revision":4,"note":"n"}"#
        );
    }

    #[test]
    fn utf16_lengths_and_trim() {
        assert_eq!(js_len("abc"), 3);
        assert_eq!(js_len("\u{e9}"), 1);
        assert_eq!(js_len("\u{1F600}"), 2);
        assert_eq!(js_trim("\u{feff}\u{a0} a \u{3000}"), "a");
    }

    #[test]
    fn large_maps_are_linear() {
        let n = 50_000_u64;
        let body: Vec<String> = (0..n).map(|i| format!("\"k{i}\":{i}")).collect();
        let text = format!("{{{}}}", body.join(","));
        let started = std::time::Instant::now();
        let tree = parse(text.as_bytes(), 1 << 24, "t").unwrap();
        assert_eq!(tree.as_object().map(OrderedMap::len), Some(50_000));
        let built: OrderedMap<String, u64> = (0..n).map(|i| (format!("k{i}"), i)).collect();
        assert_eq!(built.len(), 50_000);
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
    }
}
