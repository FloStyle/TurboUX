//! Embedded files of a split page: the token, the media type table, base64 and the restore
//! of the data URIs (`EMBED_TOKEN`, `MIME_BY_EXT`, `FILE_MIME` and `restoreEmbedded` of
//! `tux/lib/legacy-html.mjs`).
//!
//! A split replaces each long data URI of the page by `tux-embedded:<hash>.<ext>` and writes
//! the bytes to `embedded/<hash>.<ext>`. The build, the asset index and the kit put the data
//! URIs back. The token and the table are a project file convention, so they live here, once.

/// The token that replaces an extracted data URI.
pub const EMBED_TOKEN: &str = "tux-embedded:";

/// One extension per media type, as `(media type, extension)`. A data URI is extracted only
/// when its media type maps both ways, so the build can rebuild the exact header.
pub const MIME_EXT: [(&str, &str); 18] = [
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

/// The media type of an embedded file extension (`MIME_BY_EXT`). The match is exact (case
/// sensitive), as in the reference.
pub fn mime_by_ext(ext: &str) -> Option<&'static str> {
    MIME_EXT.iter().find(|(_, e)| *e == ext).map(|(m, _)| *m)
}

/// The extension of an embedded file for a media type (`EXT_BY_MIME`).
pub fn ext_by_mime(mime: &str) -> Option<&'static str> {
    MIME_EXT.iter().find(|(m, _)| *m == mime).map(|(_, e)| *e)
}

/// The media type of a file of an asset folder by its extension (`FILE_MIME`): the embedded
/// table, then the other types of the reference. The caller gives the extension in lower case.
/// `None` for an unknown extension.
pub fn file_mime(ext: &str) -> Option<&'static str> {
    mime_by_ext(ext).or(match ext {
        "jpeg" => Some("image/jpeg"),
        "js" | "mjs" => Some("text/javascript"),
        "css" => Some("text/css"),
        "html" => Some("text/html"),
        "txt" | "md" => Some("text/plain"),
        "ogg" => Some("video/ogg"),
        "mov" => Some("video/quicktime"),
        "m4v" => Some("video/mp4"),
        _ => None,
    })
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Appends the standard base64 text of `bytes`, with padding (`Buffer.toString('base64')`).
pub fn push_base64(out: &mut Vec<u8>, bytes: &[u8]) {
    out.reserve(bytes.len().div_ceil(3) * 4);
    let sym = |i: u32| B64.get((i & 63) as usize).copied().unwrap_or(b'A');
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk.first().copied().unwrap_or(0));
        let b1 = u32::from(chunk.get(1).copied().unwrap_or(0));
        let b2 = u32::from(chunk.get(2).copied().unwrap_or(0));
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(sym(n >> 18));
        out.push(sym(n >> 12));
        out.push(if chunk.len() > 1 { sym(n >> 6) } else { b'=' });
        out.push(if chunk.len() > 2 { sym(n) } else { b'=' });
    }
}

/// The standard base64 text of `bytes`, with padding.
pub fn base64(bytes: &[u8]) -> String {
    let mut out = Vec::new();
    push_base64(&mut out, bytes);
    // The alphabet is ASCII, so the bytes are valid UTF-8.
    String::from_utf8(out).unwrap_or_default()
}

/// One token of a text: `tux-embedded:<12 lower hex>.<[a-z0-9]+>`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Token<'a> {
    /// Byte offset of the token in the text.
    pub start: usize,
    /// Byte offset after the token.
    pub end: usize,
    /// The file name `<hash>.<ext>`.
    pub name: &'a str,
    /// The extension.
    pub ext: &'a str,
}

/// The token that starts at `at` (the offset of `tux-embedded:`), or `None` when the text
/// there does not match the token pattern.
fn token_at(text: &[u8], at: usize) -> Option<Token<'_>> {
    let head = at + EMBED_TOKEN.len();
    let hash = text.get(head..head + 12)?;
    if !hash.iter().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return None;
    }
    if text.get(head + 12) != Some(&b'.') {
        return None;
    }
    let ext_start = head + 13;
    let ext_len = text
        .get(ext_start..)
        .unwrap_or(&[])
        .iter()
        .take_while(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9'))
        .count();
    if ext_len == 0 {
        return None;
    }
    let end = ext_start + ext_len;
    // The matched bytes are ASCII.
    let name = std::str::from_utf8(text.get(head..end)?).ok()?;
    let ext = std::str::from_utf8(text.get(ext_start..end)?).ok()?;
    Some(Token {
        start: at,
        end,
        name,
        ext,
    })
}

/// The tokens of a text in order, as the global pattern
/// `/tux-embedded:([0-9a-f]{12})\.([a-z0-9]+)/g` finds them. Linear in the text length.
pub fn tokens(text: &[u8]) -> Vec<Token<'_>> {
    let needle = EMBED_TOKEN.as_bytes();
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(off) = text
        .get(from..)
        .and_then(|t| t.windows(needle.len()).position(|w| w == needle))
    {
        let at = from + off;
        if let Some(t) = token_at(text, at) {
            from = t.end;
            out.push(t);
        } else {
            from = at + 1;
        }
    }
    out
}

/// The failure of [`restore`].
#[derive(Debug, PartialEq, Eq)]
pub enum RestoreError<E> {
    /// A token has an extension with no media type. The text is the token.
    UnknownExtension(String),
    /// The reader of a file failed.
    Read(E),
}

impl<E: std::fmt::Display> std::fmt::Display for RestoreError<E> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RestoreError::UnknownExtension(t) => {
                write!(f, "embedded token with unknown extension: {t}")
            }
            RestoreError::Read(e) => e.fmt(f),
        }
    }
}

/// Replaces each token by its data URI (`restoreEmbedded`). `get(name)` gives the bytes of
/// `embedded/<name>`. Fails on the first token with an unknown extension (checked before the
/// read, as in the reference) and on the first read failure. A text with no token comes back
/// unchanged, with no copy.
pub fn restore<E>(
    text: Vec<u8>,
    get: &mut dyn FnMut(&str) -> Result<Vec<u8>, E>,
) -> Result<Vec<u8>, RestoreError<E>> {
    let found = tokens(&text);
    if found.is_empty() {
        return Ok(text);
    }
    let mut out = Vec::with_capacity(text.len() + text.len() / 2);
    let mut last = 0;
    for t in &found {
        out.extend_from_slice(text.get(last..t.start).unwrap_or(&[]));
        let Some(mime) = mime_by_ext(t.ext) else {
            let all = String::from_utf8_lossy(text.get(t.start..t.end).unwrap_or(&[]));
            return Err(RestoreError::UnknownExtension(all.into_owned()));
        };
        let bytes = get(t.name).map_err(RestoreError::Read)?;
        out.extend_from_slice(b"data:");
        out.extend_from_slice(mime.as_bytes());
        out.extend_from_slice(b";base64,");
        push_base64(&mut out, &bytes);
        last = t.end;
    }
    out.extend_from_slice(text.get(last..).unwrap_or(&[]));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_known_values() {
        // The cases of the two former copies (contract and lint).
        for (input, b64) in [
            (&b""[..], ""),
            (b"f", "Zg=="),
            (b"fo", "Zm8="),
            (b"foo", "Zm9v"),
            (b"foobar", "Zm9vYmFy"),
            (b"Man", "TWFu"),
            (b"Ma", "TWE="),
            (b"M", "TQ=="),
            (b"\xff\xfe\x00", "//4A"),
        ] {
            assert_eq!(base64(input), b64);
        }
    }

    #[test]
    fn tables_map_both_ways() {
        for (m, e) in MIME_EXT {
            assert_eq!(mime_by_ext(e), Some(m));
            assert_eq!(ext_by_mime(m), Some(e));
        }
        assert_eq!(mime_by_ext("PNG"), None);
        assert_eq!(file_mime("jpeg"), Some("image/jpeg"));
        assert_eq!(file_mime("m4v"), Some("video/mp4"));
        assert_eq!(file_mime("exe"), None);
    }

    fn read(name: &str) -> Result<Vec<u8>, String> {
        match name {
            "0123456789ab.png" => Ok(b"Man".to_vec()),
            other => Err(format!("embedded file not found: {other}")),
        }
    }

    #[test]
    fn restore_follows_the_global_pattern() {
        let text = b"a tux-embedded:0123456789ab.png) tux-embedded:0123456789AB.png \
tux-embedded:0123456789ab. tux-embedded:tux-embedded:0123456789ab.pngX"
            .to_vec();
        let out = restore(text, &mut read).unwrap();
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "a data:image/png;base64,TWFu) tux-embedded:0123456789AB.png \
tux-embedded:0123456789ab. tux-embedded:data:image/png;base64,TWFuX"
        );
        // The extension is greedy: `.pngx` is an unknown extension, checked before the read.
        let bad = restore(b"tux-embedded:0123456789ab.pngx".to_vec(), &mut read);
        assert_eq!(
            bad.unwrap_err().to_string(),
            "embedded token with unknown extension: tux-embedded:0123456789ab.pngx"
        );
        let missing = restore(b"tux-embedded:ffffffffffff.png".to_vec(), &mut read);
        assert_eq!(
            missing.unwrap_err(),
            RestoreError::Read("embedded file not found: ffffffffffff.png".to_owned())
        );
        let plain = b"no token here".to_vec();
        assert_eq!(restore(plain.clone(), &mut read).unwrap(), plain);
    }
}
