//! Split a single-file HTML page into a shell, style files, script modules and embedded files,
//! and assemble it back (`tux/lib/legacy-html.mjs`). The contract is byte equality:
//! `assemble(split(page)) == page`.
//!
//! The page is handled as BYTES, never decoded as UTF-8: the reference reads it as a Latin-1
//! string (one character per byte), so any byte sequence (UTF-8, CRLF, stray bytes) survives.
//! Every pattern of the reference is ported over bytes with the Latin-1 meaning of its classes:
//! the `\s` class of JavaScript is `[\t\n\v\f\r \xA0]` in that range.

use std::collections::HashSet;

use base64::Engine as _;
use sha2::{Digest, Sha256};

use crate::chunks::{self, ChunkRules, MARKER_TEXT};
use crate::error::{static_bytes_re, BuildError, BuildResult};
use crate::js::is_latin1_space;

/// Data URIs of this many characters or more are extracted to `embedded/`.
pub const EMBED_MIN: usize = 512;
/// The token that replaces an extracted data URI.
pub const EMBED_TOKEN: &str = "tux-embedded:";

/// One extension per mime type. A data URI is extracted only when its mime maps both ways, so
/// the build can rebuild the exact header from the file name.
pub const EXT_BY_MIME: [(&str, &str); 18] = [
    ("image/png", "png"),
    ("image/jpeg", "jpg"),
    ("image/gif", "gif"),
    ("image/webp", "webp"),
    ("image/avif", "avif"),
    ("image/svg+xml", "svg"),
    ("image/x-icon", "ico"),
    ("font/otf", "otf"),
    ("font/ttf", "ttf"),
    ("font/woff", "woff"),
    ("font/woff2", "woff2"),
    ("audio/mpeg", "mp3"),
    ("audio/wav", "wav"),
    ("audio/ogg", "oga"),
    ("video/mp4", "mp4"),
    ("video/webm", "webm"),
    ("application/octet-stream", "bin"),
    ("application/json", "json"),
];

/// The extension of an embedded file for a mime type.
pub fn ext_by_mime(mime: &[u8]) -> Option<&'static str> {
    EXT_BY_MIME
        .iter()
        .find(|(m, _)| m.as_bytes() == mime)
        .map(|(_, e)| *e)
}

/// The mime type of an embedded file extension.
pub fn mime_by_ext(ext: &[u8]) -> Option<&'static str> {
    EXT_BY_MIME
        .iter()
        .find(|(_, e)| e.as_bytes() == ext)
        .map(|(m, _)| *m)
}

/// The mime type of a file on disk (asset folders) by its extension, lower case
/// (`FILE_MIME` of the reference); `application/octet-stream` when unknown.
pub fn file_mime(file: &str) -> &'static str {
    let base = file.rsplit('/').next().unwrap_or(file);
    // extname(): the text from the last "." of the base name, unless the name starts with it.
    let ext = match base.rfind('.') {
        Some(i) if i > 0 => base.get(i + 1..).unwrap_or(""),
        _ => "",
    }
    .to_ascii_lowercase();
    if let Some(m) = mime_by_ext(ext.as_bytes()) {
        return m;
    }
    match ext.as_str() {
        "jpeg" => "image/jpeg",
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "html" => "text/html",
        "txt" | "md" => "text/plain",
        "ogg" => "video/ogg",
        "mov" => "video/quicktime",
        "m4v" => "video/mp4",
        _ => "application/octet-stream",
    }
}

/// Lower case hex sha256 of bytes.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut s = String::with_capacity(64);
    for b in digest {
        for nibble in [b >> 4, b & 15] {
            s.push(char::from(
                HEX.get(usize::from(nibble)).copied().unwrap_or(b'0'),
            ));
        }
    }
    s
}

const HEX: [u8; 16] = *b"0123456789abcdef";

/// Bytes read as Latin-1 (one character per byte), for messages and names.
pub fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| char::from(b)).collect()
}

/// The kind of a part.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    /// An inline `<style>` element.
    Style,
    /// An inline `<script>` element.
    Script,
}

impl Kind {
    /// The tag name.
    pub fn tag(self) -> &'static str {
        match self {
            Kind::Style => "style",
            Kind::Script => "script",
        }
    }
}

/// A `<style>` or `<script>` element of a page. Offsets are byte offsets into the page.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Block {
    /// Style or script.
    pub kind: Kind,
    /// Start of the attribute text (after the tag name).
    pub attrs_start: usize,
    /// End of the attribute text (the `>` of the start tag).
    pub attrs_end: usize,
    /// Offset of the `<` of the start tag.
    pub open_start: usize,
    /// First byte of the body.
    pub body_start: usize,
    /// End of the body (the `<` of the end tag).
    pub body_end: usize,
    /// Offset after the `>` of the end tag.
    pub close_end: usize,
    /// A script with a `src` attribute.
    pub external: bool,
}

impl Block {
    /// The attribute text of the start tag.
    pub fn attrs<'a>(&self, html: &'a [u8]) -> &'a [u8] {
        html.get(self.attrs_start..self.attrs_end).unwrap_or(&[])
    }
    /// The body.
    pub fn body<'a>(&self, html: &'a [u8]) -> &'a [u8] {
        html.get(self.body_start..self.body_end).unwrap_or(&[])
    }
}

fn eq_ci(h: &[u8], at: usize, lower: &[u8]) -> bool {
    h.get(at..at + lower.len())
        .is_some_and(|s| s.eq_ignore_ascii_case(lower))
}

/// `(?=[\s>\/])`: the byte after a tag name ends it.
fn tag_end_at(h: &[u8], at: usize) -> bool {
    h.get(at)
        .is_some_and(|&b| is_latin1_space(b) || b == b'>' || b == b'/')
}

/// First offset of `needle` in `h` at or after `from`.
pub fn find(h: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    let first = *needle.first()?;
    let mut i = from;
    while i + needle.len() <= h.len() {
        let rest = h.get(i..)?;
        let k = rest.iter().position(|&b| b == first)?;
        i += k;
        if h.get(i..i + needle.len()) == Some(needle) {
            return Some(i);
        }
        i += 1;
    }
    None
}

static_bytes_re!(src_attr_re, r"(?i-u)\bsrc[\t\n\x0B\x0C\r \xA0]*=");

/// Finds the `<style>` and `<script>` elements outside HTML comments (`scanBlocks`).
///
/// Fails on an element with no end tag (`unclosed <script> at offset N`). Difference from the
/// reference: an end tag with no `>` after it is the same error; the reference loops forever.
#[allow(clippy::many_single_char_names)] // Byte scanner: i, j, k are offsets, b, c bytes.
pub fn scan_blocks(html: &[u8]) -> BuildResult<Vec<Block>> {
    let mut out = Vec::new();
    let mut p = 0usize;
    let src_re = src_attr_re()?;
    loop {
        // Next "<!--" or "<script" / "<style" followed by a space, ">" or "/".
        let mut found: Option<(usize, Option<Kind>)> = None;
        let mut i = p;
        while let Some(k) = html
            .get(i..)
            .and_then(|r| r.iter().position(|&b| b == b'<'))
        {
            let at = i + k;
            if html.get(at + 1..at + 4) == Some(b"!--") {
                found = Some((at, None));
                break;
            }
            if eq_ci(html, at + 1, b"script") && tag_end_at(html, at + 7) {
                found = Some((at, Some(Kind::Script)));
                break;
            }
            if eq_ci(html, at + 1, b"style") && tag_end_at(html, at + 6) {
                found = Some((at, Some(Kind::Style)));
                break;
            }
            i = at + 1;
        }
        let Some((m, kind)) = found else { break };
        let Some(kind) = kind else {
            p = find(html, m + 4, b"-->").map_or(html.len(), |e| e + 3);
            continue;
        };
        let tag = kind.tag().as_bytes();
        let Some(gt) = find(html, m, b">") else { break };
        // End tag "</tag" followed by a space, ">" or "/".
        let mut c = None;
        let mut j = gt + 1;
        while let Some(at) = find(html, j, b"</") {
            if eq_ci(html, at + 2, tag) && tag_end_at(html, at + 2 + tag.len()) {
                c = Some(at);
                break;
            }
            j = at + 1;
        }
        let unclosed = || BuildError::fail(format!("unclosed <{}> at offset {m}", kind.tag()));
        let c = c.ok_or_else(unclosed)?;
        let close_end = find(html, c, b">").ok_or_else(unclosed)? + 1;
        let attrs_start = m + 1 + tag.len();
        let attrs = html.get(attrs_start..gt).unwrap_or(&[]);
        out.push(Block {
            kind,
            attrs_start,
            attrs_end: gt,
            open_start: m,
            body_start: gt + 1,
            body_end: c,
            close_end,
            external: kind == Kind::Script && src_re.is_match(attrs),
        });
        p = close_end;
    }
    Ok(out)
}

static_bytes_re!(
    banner_re,
    r"(?-u)(?://|/\*)[\t\n\x0B\x0C\r \xA0]*={3,}[\t\n\x0B\x0C\r \xA0]*([^\n\r]+?)[\t\n\x0B\x0C\r \xA0]*={3,}"
);
static_bytes_re!(paren_re, r"(?-u)\([^)]*\)?");
static_bytes_re!(quoted_re, r#"(?-u)"[^"]*""#);
static_bytes_re!(
    id_attr_re,
    r#"(?i-u)\bid[\t\n\x0B\x0C\r \xA0]*=[\t\n\x0B\x0C\r \xA0]*["']?([^"'\t\n\x0B\x0C\r \xA0>]+)"#
);
static_bytes_re!(js_comment_re, r"(?s-u)/\*.*?\*/|//[^\n]*");
static_bytes_re!(first_word_re, r"(?-u)[A-Za-z][A-Za-z0-9-]*");

/// The banner regular expression of the reference (`// ===== TITLE =====`), group 1 = title.
pub(crate) fn banner_regex() -> BuildResult<&'static regex::bytes::Regex> {
    banner_re()
}

/// File slug of a block (`slugFor`): the first banner comment ("// ===== TITLE (...) =====" or
/// "/* ===== TITLE ===== */"), else the `id` attribute, else the first word of the body, else the
/// tag name.
pub fn slug_for(body: &[u8], attrs: &[u8], tag: &str) -> BuildResult<String> {
    let head = body.get(..body.len().min(2000)).unwrap_or(body);
    let mut raw: Vec<u8> = banner_re()?
        .captures(head)
        .and_then(|c| c.get(1))
        .map(|m| m.as_bytes().to_vec())
        .unwrap_or_default();
    if !raw.is_empty() {
        let no_paren = paren_re()?.replace_all(&raw, &b" "[..]).into_owned();
        raw = quoted_re()?
            .replace_all(&no_paren, |c: &regex::bytes::Captures<'_>| {
                let all = c.get(0).map_or(&[][..], |m| m.as_bytes());
                all.get(1..all.len().saturating_sub(1))
                    .unwrap_or(&[])
                    .to_vec()
            })
            .into_owned();
    }
    if raw.is_empty() {
        if let Some(m) = id_attr_re()?.captures(attrs).and_then(|c| c.get(1)) {
            raw = m.as_bytes().to_vec();
        }
    }
    if raw.is_empty() {
        let plain = js_comment_re()?.replace_all(head, &b""[..]);
        raw = first_word_re()?
            .find(&plain)
            .map_or_else(|| tag.as_bytes().to_vec(), |m| m.as_bytes().to_vec());
    }
    // toLowerCase, then every run of other characters becomes one "-", trimmed.
    let mut s = String::with_capacity(raw.len());
    let mut dash = false;
    for &b in &raw {
        let c = b.to_ascii_lowercase();
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            if dash && !s.is_empty() {
                s.push('-');
            }
            dash = false;
            s.push(char::from(c));
        } else {
            dash = true;
        }
    }
    if s.len() > 40 {
        s.truncate(40);
        if let Some(i) = s.rfind('-') {
            s.truncate(i);
        }
    }
    Ok(if s.is_empty() { tag.to_owned() } else { s })
}

/// Embedded files of a split, in insertion order, each name once.
#[derive(Clone, Debug, Default)]
pub struct Embedded {
    files: Vec<(String, Vec<u8>)>,
    names: HashSet<String>,
}

impl Embedded {
    /// The files in insertion order.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &[u8])> {
        self.files.iter().map(|(n, b)| (n.as_str(), b.as_slice()))
    }
    /// The bytes of a file.
    pub fn get(&self, name: &str) -> Option<&[u8]> {
        self.files
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, b)| b.as_slice())
    }
    /// Count of files.
    pub fn len(&self) -> usize {
        self.files.len()
    }
    /// True when there is no file.
    pub fn is_empty(&self) -> bool {
        self.files.is_empty()
    }
    /// The names, sorted.
    pub fn sorted_names(&self) -> Vec<String> {
        let mut v: Vec<String> = self.files.iter().map(|(n, _)| n.clone()).collect();
        v.sort();
        v
    }
    fn insert(&mut self, name: String, bytes: Vec<u8>) {
        if self.names.insert(name.clone()) {
            self.files.push((name, bytes));
        }
    }
}

static_bytes_re!(
    data_uri_re,
    r"(?-u)data:([a-z0-9.+-]+/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})"
);
static_bytes_re!(token_re, r"(?-u)tux-embedded:([0-9a-f]{12})\.([a-z0-9]+)");

/// Replaces each long canonical base64 data URI by a token (`extractEmbedded`). A URI shorter
/// than [`EMBED_MIN`], with an unknown mime type or with a non-canonical base64 text stays
/// inline: the build could not rebuild it byte for byte.
pub fn extract_embedded(text: &[u8], files: &mut Embedded) -> BuildResult<Vec<u8>> {
    let re = data_uri_re()?;
    let engine = base64::engine::general_purpose::STANDARD;
    let out = re.replace_all(text, |c: &regex::bytes::Captures<'_>| -> Vec<u8> {
        let all = c.get(0).map_or(&[][..], |m| m.as_bytes());
        let mime = c.get(1).map_or(&[][..], |m| m.as_bytes());
        let b64 = c.get(2).map_or(&[][..], |m| m.as_bytes());
        if all.len() < EMBED_MIN {
            return all.to_vec();
        }
        let Some(ext) = ext_by_mime(mime) else {
            return all.to_vec();
        };
        // Canonical: the strict decoder accepts it and the encoder writes it back the same.
        let Ok(bytes) = engine.decode(b64) else {
            return all.to_vec();
        };
        if engine.encode(&bytes).as_bytes() != b64 {
            return all.to_vec();
        }
        let hash = sha256_hex(&bytes);
        let name = format!("{}.{ext}", hash.get(..12).unwrap_or(&hash));
        let token = format!("{EMBED_TOKEN}{name}");
        files.insert(name, bytes);
        token.into_bytes()
    });
    Ok(out.into_owned())
}

/// Replaces each token by its data URI (`restoreEmbedded`). `get(name)` returns the bytes of
/// `embedded/<name>` or fails. Fails on a token with an unknown extension.
pub fn restore_embedded(
    text: Vec<u8>,
    get: &mut dyn FnMut(&str) -> BuildResult<Vec<u8>>,
) -> BuildResult<Vec<u8>> {
    let re = token_re()?;
    if find(&text, 0, EMBED_TOKEN.as_bytes()).is_none() {
        return Ok(text);
    }
    let text = text.as_slice();
    let engine = base64::engine::general_purpose::STANDARD;
    let mut out = Vec::with_capacity(text.len() + text.len() / 2);
    let mut last = 0;
    for c in re.captures_iter(text) {
        let (Some(all), Some(hash), Some(ext)) = (c.get(0), c.get(1), c.get(2)) else {
            continue;
        };
        out.extend_from_slice(text.get(last..all.start()).unwrap_or(&[]));
        let Some(mime) = mime_by_ext(ext.as_bytes()) else {
            return Err(BuildError::fail(format!(
                "embedded token with unknown extension: {}",
                latin1(all.as_bytes())
            )));
        };
        let name = format!("{}.{}", latin1(hash.as_bytes()), latin1(ext.as_bytes()));
        let bytes = get(&name)?;
        out.extend_from_slice(b"data:");
        out.extend_from_slice(mime.as_bytes());
        out.extend_from_slice(b";base64,");
        let start = out.len();
        out.resize(
            start + base64::encoded_len(bytes.len(), true).unwrap_or(0),
            0,
        );
        let written = engine
            .encode_slice(&bytes, out.get_mut(start..).unwrap_or(&mut []))
            .map_err(|e| BuildError::Internal(e.to_string()))?;
        out.truncate(start + written);
        last = all.end();
    }
    out.extend_from_slice(text.get(last..).unwrap_or(&[]));
    Ok(out)
}

/// One text file of a split: a style, a module, a chunk manifest or a group file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Part {
    /// Style or script.
    pub kind: Kind,
    /// Project-relative file name (`styles/01_main.css`).
    pub file: String,
    /// The bytes of the file.
    pub content: Vec<u8>,
}

/// The result of a split.
#[derive(Clone, Debug, Default)]
pub struct Split {
    /// The page with a placeholder per part and a token per embedded file.
    pub shell: Vec<u8>,
    /// The parts in page order (group files of a declaration split last).
    pub parts: Vec<Part>,
    /// The embedded files.
    pub embedded: Embedded,
}

static_bytes_re!(
    placeholder_re,
    r"(?-u)<!--tux:(style|script) ([^\t\n\x0B\x0C\r \xA0>]+)-->"
);

/// The placeholder text of a part.
pub fn placeholder(kind: Kind, file: &str) -> String {
    format!("<!--tux:{} {file}-->", kind.tag())
}

/// Splits a page (`splitHtml`). Numbers count every element of the same tag, external scripts
/// included, so a file name says where the block sits in the page. External scripts and empty
/// bodies stay in the shell.
///
/// Fails when the page already holds a token, a placeholder or a chunk marker (the split could
/// not be undone without loss), on an unclosed element, and on two parts with one name.
pub fn split_html(html: &[u8]) -> BuildResult<Split> {
    if find(html, 0, EMBED_TOKEN.as_bytes()).is_some() {
        return Err(BuildError::fail(format!(
            "the page already contains the text \"{EMBED_TOKEN}\": cannot split it without loss"
        )));
    }
    if placeholder_re()?.is_match(html) {
        return Err(BuildError::fail(
            "the page already contains a <!--tux:...--> placeholder: cannot split it without loss",
        ));
    }
    if find(html, 0, MARKER_TEXT.as_bytes()).is_some() {
        return Err(BuildError::fail(format!(
            "the page already contains the text \"{MARKER_TEXT}\": cannot split it without loss"
        )));
    }
    let blocks = scan_blocks(html)?;
    let mut embedded = Embedded::default();
    let mut parts = Vec::new();
    let (mut n_style, mut n_script) = (0u32, 0u32);
    let mut used: HashSet<String> = HashSet::new();
    let mut shell = Vec::with_capacity(html.len() / 4);
    let mut p = 0usize;
    for b in &blocks {
        let n = match b.kind {
            Kind::Style => {
                n_style += 1;
                n_style
            }
            Kind::Script => {
                n_script += 1;
                n_script
            }
        };
        if b.external || b.body_end == b.body_start {
            continue;
        }
        let body = b.body(html);
        let (folder, ext) = match b.kind {
            Kind::Style => ("styles", "css"),
            Kind::Script => ("modules", "js"),
        };
        let slug = slug_for(body, b.attrs(html), b.kind.tag())?;
        let file = format!("{folder}/{n:02}_{slug}.{ext}");
        if !used.insert(file.clone()) {
            return Err(BuildError::fail(format!("duplicate part name {file}")));
        }
        shell.extend(extract_embedded(
            html.get(p..b.body_start).unwrap_or(&[]),
            &mut embedded,
        )?);
        shell.extend_from_slice(placeholder(b.kind, &file).as_bytes());
        let content = extract_embedded(body, &mut embedded)?;
        parts.push(Part {
            kind: b.kind,
            file,
            content,
        });
        p = b.body_end;
    }
    shell.extend(extract_embedded(
        html.get(p..).unwrap_or(&[]),
        &mut embedded,
    )?);
    Ok(Split {
        shell,
        parts,
        embedded,
    })
}

/// Split by declaration (`splitHtmlByDeclaration`): [`split_html`], then each inline script
/// becomes a chunk manifest plus group files ([`chunks::chunk_parts`]).
pub fn split_html_by_declaration(html: &[u8], rules: &ChunkRules) -> BuildResult<Split> {
    let s = split_html(html)?;
    let c = chunks::chunk_parts(s.parts, rules)?;
    let mut shell = s.shell;
    for (file, manifest_file) in &c.placeholders {
        let ph = placeholder(Kind::Script, file);
        let Some(at) = find(&shell, 0, ph.as_bytes()) else {
            return Err(BuildError::fail(format!(
                "placeholder of {file} is not unique in the shell"
            )));
        };
        if find(&shell, at + 1, ph.as_bytes()).is_some() {
            return Err(BuildError::fail(format!(
                "placeholder of {file} is not unique in the shell"
            )));
        }
        let with = placeholder(Kind::Script, manifest_file);
        let mut next = Vec::with_capacity(shell.len() + with.len());
        next.extend_from_slice(shell.get(..at).unwrap_or(&[]));
        next.extend_from_slice(with.as_bytes());
        next.extend_from_slice(shell.get(at + ph.len()..).unwrap_or(&[]));
        shell = next;
    }
    Ok(Split {
        shell,
        parts: c.parts,
        embedded: s.embedded,
    })
}

/// Reads a part: `(file, kind)` -> bytes, or a failure.
pub type ReadPart<'a> = dyn FnMut(&str, Option<Kind>) -> BuildResult<Vec<u8>> + 'a;

/// Builds the page back (`assemble`). `read_part` returns the bytes of a style or module file;
/// `read_embedded` the bytes of an embedded file. A placeholder that names a chunk manifest
/// gives the script joined from its group files.
pub fn assemble(
    shell: &[u8],
    read_part: &mut ReadPart<'_>,
    read_embedded: &mut dyn FnMut(&str) -> BuildResult<Vec<u8>>,
) -> BuildResult<Vec<u8>> {
    let re = placeholder_re()?;
    let mut out = Vec::with_capacity(shell.len() * 4);
    let mut last = 0;
    for c in re.captures_iter(shell) {
        let (Some(all), Some(kind), Some(file)) = (c.get(0), c.get(1), c.get(2)) else {
            continue;
        };
        out.extend_from_slice(shell.get(last..all.start()).unwrap_or(&[]));
        let kind = if kind.as_bytes() == b"style" {
            Kind::Style
        } else {
            Kind::Script
        };
        let file = latin1(file.as_bytes());
        if chunks::is_chunk_manifest(&file) {
            let manifest = read_part(&file, Some(kind))?;
            let joined = chunks::join_chunks(&manifest, &mut |f| read_part(f, None), &file)?;
            out.extend(joined);
        } else {
            out.extend(read_part(&file, Some(kind))?);
        }
        last = all.end();
    }
    out.extend_from_slice(shell.get(last..).unwrap_or(&[]));
    restore_embedded(out, read_embedded)
}

/// Placeholders of a shell, in order: `(kind, file)`.
pub fn list_placeholders(shell: &[u8]) -> BuildResult<Vec<(Kind, String)>> {
    let re = placeholder_re()?;
    Ok(re
        .captures_iter(shell)
        .filter_map(|c| {
            let kind = if c.get(1)?.as_bytes() == b"style" {
                Kind::Style
            } else {
                Kind::Script
            };
            Some((kind, latin1(c.get(2)?.as_bytes())))
        })
        .collect())
}

/// The in-memory round trip of a split: assemble from its own parts and files.
pub fn assemble_split(s: &Split) -> BuildResult<Vec<u8>> {
    let parts = &s.parts;
    assemble(
        &s.shell,
        &mut |f, _| {
            parts
                .iter()
                .find(|p| p.file == f)
                .map(|p| p.content.clone())
                .ok_or_else(|| BuildError::fail(format!("missing part {f}")))
        },
        &mut |n| {
            s.embedded
                .get(n)
                .map(<[u8]>::to_vec)
                .ok_or_else(|| BuildError::fail(format!("missing embedded file embedded/{n}")))
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scanner_skips_comments_and_keeps_odd_bytes() {
        let odd =
            b"<p>\xff\r</p><!-- <style>x</style> --><SCRIPT type=\"x\">a</SCRIPT ><style>b</style>";
        let blocks = scan_blocks(odd).unwrap();
        assert_eq!(
            blocks.iter().map(|b| b.kind).collect::<Vec<_>>(),
            vec![Kind::Script, Kind::Style]
        );
    }

    #[test]
    fn non_canonical_base64_stays_inline() {
        let non = format!("data:image/png;base64,{}B=", "A".repeat(599));
        let page = format!("<script>const x='{non}';</script>");
        let s = split_html(page.as_bytes()).unwrap();
        assert!(s.embedded.is_empty());
        assert_eq!(assemble_split(&s).unwrap(), page.as_bytes());
    }

    #[test]
    fn slugs() {
        assert_eq!(
            slug_for(
                b"// ===== MAIN \"WELCOME\" + PASS (notes) =====\n",
                b"",
                "script"
            )
            .unwrap(),
            "main-welcome-pass"
        );
        assert_eq!(
            slug_for(b"body{}", b" id=\"loopcss\"", "style").unwrap(),
            "loopcss"
        );
        assert_eq!(
            slug_for(b"/* x */ 9 // y\n", b"", "script").unwrap(),
            "script"
        );
        assert_eq!(
            slug_for(
                b"aaaaaaaaaa-bbbbbbbbbb-cccccccccc-dddddddddd-eeee",
                b"",
                "s"
            )
            .unwrap(),
            "aaaaaaaaaa-bbbbbbbbbb-cccccccccc"
        );
    }

    #[test]
    fn refuses_tokens() {
        assert!(split_html(b"<script>\"tux-embedded:000000000000.png\"</script>").is_err());
        assert!(split_html(b"<!--tux:script modules/01_a.js-->").is_err());
        assert!(split_html(b"<script>/*tux:chunk 1*/x</script>").is_err());
    }

    #[test]
    fn end_tag_without_gt_is_an_error() {
        assert!(scan_blocks(b"<script>x</script ").is_err());
        assert!(scan_blocks(b"<script>x").is_err());
    }
}
