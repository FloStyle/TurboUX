//! Asset facts of a project: which file a geometry value points to, and its provenance record.
//!
//! The golden geometry writes long values (data URIs) as `hash:<fnv1a>:<length>`. The
//! [`AssetIndex`] rebuilds the data URIs of the project sources, hashes them the same way, and
//! so traces such a value back to an embedded file and to the source key that holds it.

use std::collections::{HashMap, HashSet};

use regex::bytes::Regex as BytesRegex;
use regex::{Regex, RegexBuilder};
use turboux_core::json::Json;
use turboux_core::model::capture::GeomElement;
use turboux_core::storage::FolderStore;
use turboux_core::validate::MAX_TOOL_FILE;

use crate::error::{LintError, LintResult};
use crate::js;
use crate::project::{list_dir, read_bytes, MAX_SOURCE_FILE};

/// Values longer than this are hashed by the capture harness.
pub const HASH_MIN: usize = 120;
/// Size limit of a compiled pattern (globs, project patterns).
pub const REGEX_SIZE_LIMIT: usize = 1 << 20;

/// FNV-1a over UTF-16 code units; here each byte is one unit (the texts are latin1 or ASCII).
pub fn fnv1a(units: &[u8]) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for &u in units {
        h ^= u32::from(u);
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

/// The geometry form of a value: the value itself up to 120 units, else `hash:<fnv1a>:<length>`.
pub fn hash_value(units: &[u8]) -> String {
    if units.len() > HASH_MIN {
        format!("hash:{:08x}:{}", fnv1a(units), units.len())
    } else {
        js::latin1(units)
    }
}

/// One entry of the asset index.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AssetRecord {
    /// `embedded/<hash>.<ext>` when the value comes from an extracted file.
    pub file: Option<String>,
    /// Source keys before the value (`name: "data:..."`), first seen first.
    pub names: Vec<String>,
    /// Source files that hold the value, first seen first.
    pub sources: Vec<String>,
}

fn push_unique(list: &mut Vec<String>, v: &str) {
    if !list.iter().any(|x| x == v) {
        list.push(v.to_owned());
    }
}

/// Value (as in the geometry) to record, in insertion order.
#[derive(Clone, Debug, Default)]
pub struct AssetIndex {
    records: Vec<(String, AssetRecord)>,
    by_key: HashMap<String, usize>,
}

const MIME_BY_EXT: [(&str, &str); 18] = [
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("avif", "image/avif"),
    ("svg", "image/svg+xml"),
    ("ico", "image/x-icon"),
    ("otf", "font/otf"),
    ("ttf", "font/ttf"),
    ("woff", "font/woff"),
    ("woff2", "font/woff2"),
    ("mp3", "audio/mpeg"),
    ("wav", "audio/wav"),
    ("oga", "audio/ogg"),
    ("mp4", "video/mp4"),
    ("webm", "video/webm"),
    ("bin", "application/octet-stream"),
    ("json", "application/json"),
];

fn mime_of(ext: &str) -> Option<&'static str> {
    MIME_BY_EXT.iter().find(|(e, _)| *e == ext).map(|(_, m)| *m)
}

/// Standard base64 with padding.
pub fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    let sym = |i: u32| char::from(T.get((i & 63) as usize).copied().unwrap_or(b'A'));
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk.first().copied().unwrap_or(0));
        let b1 = u32::from(chunk.get(1).copied().unwrap_or(0));
        let b2 = u32::from(chunk.get(2).copied().unwrap_or(0));
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(sym(n >> 18));
        out.push(sym(n >> 12));
        out.push(if chunk.len() > 1 { sym(n >> 6) } else { '=' });
        out.push(if chunk.len() > 2 { sym(n) } else { '=' });
    }
    out
}

/// `restoreEmbedded(raw)` for one `tux-embedded:` token: the data URI, the token unchanged when
/// the case-sensitive token pattern does not match, or `None` when the extension has no media
/// type or the file cannot be read (the reference skips the value).
fn restore_token(store: &FolderStore, raw: &[u8]) -> Option<Vec<u8>> {
    const HEAD: &[u8] = b"tux-embedded:";
    let rest = raw.get(HEAD.len()..)?;
    let hash = rest.get(..12)?;
    if !hash.iter().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Some(raw.to_vec());
    }
    let after = rest.get(13..).unwrap_or(&[]);
    let ext_len = after
        .iter()
        .take_while(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9'))
        .count();
    if rest.get(12) != Some(&b'.') || ext_len == 0 {
        return Some(raw.to_vec());
    }
    let ext = std::str::from_utf8(after.get(..ext_len)?).ok()?;
    let mime = mime_of(ext)?;
    let hash_text = std::str::from_utf8(hash).ok()?;
    let file = format!("embedded/{hash_text}.{ext}");
    let bytes = read_bytes(store, &file, MAX_TOOL_FILE).ok()??;
    let mut uri = format!("data:{mime};base64,{}", base64(&bytes)).into_bytes();
    uri.extend_from_slice(after.get(ext_len..).unwrap_or(&[]));
    Some(uri)
}

fn src_regex() -> &'static BytesRegex {
    static RE: std::sync::OnceLock<BytesRegex> = std::sync::OnceLock::new();
    RE.get_or_init(|| {
        BytesRegex::new(&format!(
            r#"(?i-u)(?:data:[a-z0-9.+\-]+/[a-z0-9.+\-]+(?:;[a-z0-9=.+\-]+)*,[^"'`){sp}]+|tux-embedded:[0-9a-f]{{12}}\.[a-z0-9]+)"#,
            sp = js::LATIN1_SPACE_CLASS
        ))
        .unwrap_or_else(|_| unreachable_regex())
    })
}

fn name_before_regex() -> &'static BytesRegex {
    static RE: std::sync::OnceLock<BytesRegex> = std::sync::OnceLock::new();
    RE.get_or_init(|| {
        BytesRegex::new(&format!(
            r#"(?-u)["']?([A-Za-z0-9_$\-]+)["']?[{sp}]*:[{sp}]*["'`]$"#,
            sp = js::LATIN1_SPACE_CLASS
        ))
        .unwrap_or_else(|_| unreachable_regex())
    })
}

/// A pattern that never matches. The constant patterns of this crate are tested; this is the
/// fallback that keeps the code free of a panic path.
fn unreachable_regex() -> BytesRegex {
    #[allow(clippy::unwrap_used)] // A constant empty-class pattern always compiles.
    BytesRegex::new("[^\\x00-\\xFF]").unwrap()
}

impl AssetIndex {
    /// Builds the index from the direct files of `folders` (`modules`, then `styles` by
    /// default). Fails on a read error of a source file.
    pub fn build(store: &FolderStore, folders: &[&str]) -> LintResult<AssetIndex> {
        let mut names = Vec::new();
        for folder in folders {
            for (name, is_dir) in list_dir(store, folder)? {
                if !is_dir {
                    names.push(format!("{folder}/{name}"));
                }
            }
        }
        // The reads are independent: they run on a few threads, the scan keeps the file order.
        let texts = parallel_map(&names, |n| read_bytes(store, n, MAX_SOURCE_FILE));
        let texts: Vec<Option<Vec<u8>>> = texts.into_iter().collect::<LintResult<_>>()?;
        let mut tokens: Vec<Vec<u8>> = Vec::new();
        let mut seen: HashSet<&[u8]> = HashSet::new();
        for text in texts.iter().flatten() {
            for m in src_regex().find_iter(text) {
                if m.as_bytes().starts_with(b"tux-embedded:") && seen.insert(m.as_bytes()) {
                    tokens.push(m.as_bytes().to_vec());
                }
            }
        }
        let keys = parallel_map(&tokens, |t| {
            restore_token(store, t).map(|uri| keys_of(&uri))
        });
        let mut restored: HashMap<Vec<u8>, Option<[String; 2]>> =
            tokens.into_iter().zip(keys).collect();
        let mut index = AssetIndex::default();
        for (source, text) in names.iter().zip(&texts) {
            if let Some(text) = text {
                index.scan(store, text, source, &mut restored);
            }
        }
        Ok(index)
    }

    fn scan(
        &mut self,
        store: &FolderStore,
        text: &[u8],
        source: &str,
        restored: &mut HashMap<Vec<u8>, Option<[String; 2]>>,
    ) {
        for m in src_regex().find_iter(text) {
            let raw = m.as_bytes();
            let (keys, file) = if raw.starts_with(b"tux-embedded:") {
                let file = format!("embedded/{}", js::latin1(raw.get(13..).unwrap_or(&[])));
                let keys = restored
                    .entry(raw.to_vec())
                    .or_insert_with(|| restore_token(store, raw).map(|uri| keys_of(&uri)))
                    .clone();
                let Some(keys) = keys else { continue };
                (keys, Some(file))
            } else {
                (keys_of(raw), None)
            };
            let from = m.start().saturating_sub(80);
            let before = text.get(from..m.start()).unwrap_or(&[]);
            let name = name_before_regex()
                .captures(before)
                .and_then(|c| c.get(1))
                .map(|g| js::latin1(g.as_bytes()));
            for k in keys {
                let i = match self.by_key.get(&k) {
                    Some(&i) => i,
                    None => {
                        self.by_key.insert(k.clone(), self.records.len());
                        self.records.push((
                            k,
                            AssetRecord {
                                file: file.clone(),
                                ..AssetRecord::default()
                            },
                        ));
                        self.records.len() - 1
                    }
                };
                if let Some((_, rec)) = self.records.get_mut(i) {
                    if let Some(n) = &name {
                        push_unique(&mut rec.names, n);
                    }
                    push_unique(&mut rec.sources, source);
                }
            }
        }
    }

    /// The record of a geometry value.
    pub fn get(&self, key: &str) -> Option<&AssetRecord> {
        self.by_key
            .get(key)
            .and_then(|&i| self.records.get(i))
            .map(|r| &r.1)
    }

    /// The records in insertion order.
    pub fn records(&self) -> impl Iterator<Item = &AssetRecord> {
        self.records.iter().map(|r| &r.1)
    }

    /// Count of keys.
    pub fn len(&self) -> usize {
        self.records.len()
    }

    /// True with no key.
    pub fn is_empty(&self) -> bool {
        self.records.is_empty()
    }

    /// Adds a record by hand (tests and callers that know a value).
    pub fn insert(&mut self, key: &str, rec: AssetRecord) {
        if let Some(&i) = self.by_key.get(key) {
            if let Some(slot) = self.records.get_mut(i) {
                slot.1 = rec;
            }
        } else {
            self.by_key.insert(key.to_owned(), self.records.len());
            self.records.push((key.to_owned(), rec));
        }
    }
}

/// `f` over the items on up to 8 threads, results in item order.
fn parallel_map<T: Sync, R: Send>(items: &[T], f: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let threads = std::thread::available_parallelism()
        .map_or(4, std::num::NonZeroUsize::get)
        .clamp(1, 8);
    if items.len() < 4 || threads == 1 {
        return items.iter().map(&f).collect();
    }
    let chunk = items.len().div_ceil(threads);
    std::thread::scope(|scope| {
        let handles: Vec<_> = items
            .chunks(chunk)
            .map(|part| scope.spawn(|| part.iter().map(&f).collect::<Vec<R>>()))
            .collect();
        let mut out = Vec::with_capacity(items.len());
        for h in handles {
            match h.join() {
                Ok(part) => out.extend(part),
                // A worker that failed leaves a hole: do the whole list again on this thread,
                // so the results stay in item order.
                Err(_) => return None,
            }
        }
        Some(out)
    })
    .unwrap_or_else(|| items.iter().map(&f).collect())
}

fn keys_of(uri: &[u8]) -> [String; 2] {
    let mut wrapped = Vec::with_capacity(uri.len() + 7);
    wrapped.extend_from_slice(b"url(\"");
    wrapped.extend_from_slice(uri);
    wrapped.extend_from_slice(b"\")");
    [hash_value(uri), hash_value(&wrapped)]
}

fn url_regex() -> &'static Regex {
    static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"url\("?([^")]*)"?\)"#).unwrap_or_else(|_| never_regex()))
}

fn never_regex() -> Regex {
    #[allow(clippy::unwrap_used)] // A constant pattern always compiles.
    Regex::new("[^\\s\\S]").unwrap()
}

/// Asset references of one geometry element: `src`, then each `url()` of `backgroundImage`
/// (or the hash of a long value).
pub fn element_asset_refs(e: &GeomElement) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(src) = e.src.as_deref().filter(|s| !s.is_empty()) {
        out.push(src.to_owned());
    }
    if let Some(bg) = e.style.background_image.as_deref() {
        if !bg.is_empty() && bg != "none" {
            if bg.starts_with("hash:") {
                out.push(bg.to_owned());
            } else {
                for c in url_regex().captures_iter(bg) {
                    out.push(c.get(1).map_or("", |g| g.as_str()).to_owned());
                }
            }
        }
    }
    out
}

/// Kind of a resolved asset reference.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefKind {
    /// A file of the project.
    File,
    /// An extracted data URI (`embedded/...`).
    Embedded,
    /// A short data URI with no file.
    Inline,
    /// A hash that no source value gives.
    Unresolved,
    /// `blob:`, `http:`, `https:` or `about:`.
    External,
}

/// A resolved asset reference.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedRef {
    /// Project path, or the reference itself.
    pub path: String,
    /// Kind.
    pub kind: RefKind,
    /// Source keys (embedded and inline values).
    pub names: Vec<String>,
}

/// `decodeURIComponent`, or `None` for a malformed escape or bad UTF-8.
pub fn decode_uri_component(s: &str) -> Option<String> {
    if !s.contains('%') {
        return Some(s.to_owned());
    }
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while let Some(&c) = b.get(i) {
        if c == b'%' {
            let hex = b.get(i + 1..i + 3)?;
            let v = u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?;
            out.push(v);
            i += 3;
        } else {
            out.push(c);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Resolves one reference of [`element_asset_refs`].
pub fn resolve_asset_ref(r: &str, index: &AssetIndex) -> ResolvedRef {
    if r.starts_with("hash:") {
        return match index.get(r) {
            None => ResolvedRef {
                path: r.to_owned(),
                kind: RefKind::Unresolved,
                names: Vec::new(),
            },
            Some(rec) => match &rec.file {
                Some(f) => ResolvedRef {
                    path: f.clone(),
                    kind: RefKind::Embedded,
                    names: rec.names.clone(),
                },
                None => ResolvedRef {
                    path: format!("inline:{}", rec.names.first().map_or(r, String::as_str)),
                    kind: RefKind::Inline,
                    names: rec.names.clone(),
                },
            },
        };
    }
    if r.starts_with("data:") {
        return ResolvedRef {
            path: format!("inline:{}", js::prefix(r, 40)),
            kind: RefKind::Inline,
            names: Vec::new(),
        };
    }
    if ["blob:", "http:", "https:", "about:"]
        .iter()
        .any(|p| r.starts_with(p))
    {
        return ResolvedRef {
            path: r.to_owned(),
            kind: RefKind::External,
            names: Vec::new(),
        };
    }
    let p = r.split('#').next().unwrap_or("");
    let p = p.split('?').next().unwrap_or("");
    let decoded = decode_uri_component(p).unwrap_or_else(|| p.to_owned());
    let path = decoded
        .strip_prefix("./")
        .map_or(decoded.clone(), str::to_owned);
    ResolvedRef {
        path,
        kind: RefKind::File,
        names: Vec::new(),
    }
}

/// Compiles a glob of the project files: `**` any characters (a `/` after it is part of it),
/// `*` any characters except `/`, `?` one character except `/`, everything else literal. The
/// whole path must match. Fails only for a pattern above the size limit.
pub fn glob(pattern: &str) -> LintResult<Regex> {
    let mut re = String::with_capacity(pattern.len() * 2 + 2);
    re.push('^');
    let mut chars = pattern.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' => {
                if chars.peek() == Some(&'*') {
                    chars.next();
                    re.push_str("[^\\n\\r\\x{2028}\\x{2029}]*");
                    if chars.peek() == Some(&'/') {
                        chars.next();
                    }
                } else {
                    re.push_str("[^/]*");
                }
            }
            '?' => re.push_str("[^/]"),
            c => re.push_str(&regex::escape(&c.to_string())),
        }
    }
    re.push('$');
    RegexBuilder::new(&re)
        .size_limit(REGEX_SIZE_LIMIT)
        .build()
        .map_err(|e| LintError::data(format!("glob \"{pattern}\": {e}")))
}

/// The provenance records of `provenance.json` `assets`, with their compiled globs. A record
/// whose `match` is not a text never matches.
#[derive(Debug)]
pub struct ProvenanceRules<'a> {
    rules: Vec<(&'a Json, Option<Regex>)>,
}

impl<'a> ProvenanceRules<'a> {
    /// Compiles the globs of a list of records.
    pub fn new(assets: &'a [Json]) -> LintResult<Self> {
        let mut rules = Vec::with_capacity(assets.len());
        for r in assets {
            let re = match r.get("match").and_then(Json::as_str) {
                Some(m) => Some(glob(m)?),
                None => None,
            };
            rules.push((r, re));
        }
        Ok(ProvenanceRules { rules })
    }

    /// The first record that matches a path (`provenanceOf`).
    pub fn of(&self, path: &str) -> Option<&'a Json> {
        self.rules
            .iter()
            .find(|(_, re)| re.as_ref().is_some_and(|re| re.is_match(path)))
            .map(|(r, _)| *r)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_rule_of_the_harness() {
        assert_eq!(hash_value(b"short"), "short");
        let long = vec![b'x'; 121];
        let h = hash_value(&long);
        assert!(h.starts_with("hash:") && h.ends_with(":121"), "{h}");
        assert_eq!(fnv1a(b""), 0x811c_9dc5);
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"M"), "TQ==");
    }

    #[test]
    fn globs_match_like_the_reference() {
        assert!(glob("img/mm/**").unwrap().is_match("img/mm/a/b.png"));
        assert!(!glob("img/mm/*.svg").unwrap().is_match("img/mm/a/b.svg"));
        assert!(glob("a/**/b").unwrap().is_match("a/b"));
        assert!(glob("a/**/b").unwrap().is_match("a/xb"));
        assert!(glob("img/(x)+.png").unwrap().is_match("img/(x)+.png"));
        assert!(glob("img/?.png").unwrap().is_match("img/a.png"));
    }

    #[test]
    fn references_resolve() {
        let idx = AssetIndex::default();
        let r = resolve_asset_ref("./img/a%20b.png?x=1#y", &idx);
        assert_eq!((r.path.as_str(), r.kind), ("img/a b.png", RefKind::File));
        let r = resolve_asset_ref("img/%zz.png", &idx);
        assert_eq!(r.path, "img/%zz.png");
        assert_eq!(
            resolve_asset_ref("https://x/y", &idx).kind,
            RefKind::External
        );
        assert_eq!(
            resolve_asset_ref("hash:1:2", &idx).kind,
            RefKind::Unresolved
        );
    }
}
