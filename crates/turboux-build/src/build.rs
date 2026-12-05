//! Build a project back into a page (`tux/commands/build.mjs`).
//!
//! - [`Mode::Exact`]: the page as split, no injection (byte parity with the source page);
//! - [`Mode::Dev`]: the page with the injected config and runtime scripts;
//! - [`Mode::Single`]: one HTML file with every asset inline, for `file://` use offline; with
//!   `lite`, videos are replaced by a small placeholder clip.
//!
//! The injected head is, in this order: the asset shim (single builds), the harness (when
//! asked), the config, the live bridge, the override style (when there are records and no
//! service), the overlay.

use std::collections::HashSet;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use turboux_core::storage::ProjectPath;

use crate::config::{self, Warn};
use crate::error::{static_bytes_re, BuildError, BuildResult};
use crate::js::{self, is_latin1_space, Escape, JsObject, JsValue};
use crate::legacy_html::{self, file_mime, latin1, scan_blocks, sha256_hex, Kind};
use crate::project::{self, read_limited, Project};
use crate::runtime::Runtime;

/// Largest page or part file that a build reads.
pub const MAX_PAGE: u64 = turboux_core::validate::MAX_SOURCE_PAGE as u64;
/// Largest asset file that a single-file build reads.
pub const MAX_ASSET: u64 = 1 << 30;

/// Build mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// The page as split.
    Exact,
    /// The page with the injected config and runtime.
    Dev,
    /// One file with every asset inline.
    Single,
}

impl Mode {
    /// The mode name of the reference.
    pub fn name(self) -> &'static str {
        match self {
            Mode::Exact => "exact",
            Mode::Dev => "dev",
            Mode::Single => "single",
        }
    }
}

/// Options of a build.
// The switches mirror the flags of the reference command line one to one.
#[allow(clippy::struct_excessive_bools)]
#[derive(Clone, Debug)]
pub struct BuildOptions<'a> {
    /// Build mode.
    pub mode: Mode,
    /// Inject the overlay.
    pub overlay: bool,
    /// Inject the capture harness.
    pub harness: bool,
    /// Single build: videos replaced by the placeholder clip.
    pub lite: bool,
    /// Read `overrides.json` (ignored when `service` is set: the page reads it from the service).
    pub overrides: bool,
    /// Base URL of the live service API (`/api/live/<id>`), put in the config.
    pub service: Option<String>,
    /// Golden folder whose `index.json` gives the state keys; `None`: `PROJ/golden`.
    pub golden: Option<PathBuf>,
    /// The runtime scripts.
    pub runtime: &'a Runtime,
    /// Build date (ISO 8601) written in the config. A documented difference from the reference.
    pub date: String,
    /// Tool name written in the config (`build.tool`).
    pub tool: String,
}

impl<'a> BuildOptions<'a> {
    /// Options with the defaults of the command line: overlay and overrides on.
    pub fn new(mode: Mode, runtime: &'a Runtime) -> Self {
        BuildOptions {
            mode,
            overlay: true,
            harness: false,
            lite: false,
            overrides: true,
            service: None,
            golden: None,
            runtime,
            date: turboux_core::validate::now_iso(),
            tool: tool_name(),
        }
    }
}

/// The tool name written in builds: `turboux <version>`.
pub fn tool_name() -> String {
    format!("turboux {}", env!("CARGO_PKG_VERSION"))
}

/// Facts of the single-file asset table.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AssetStat {
    /// Files in the table (videos of a lite build not counted).
    pub files: u64,
    /// Raw bytes of those files.
    pub bytes: u64,
    /// Files left out because a static reference already inlined them.
    pub skipped_static: Vec<String>,
    /// Videos found.
    pub videos: u64,
    /// Raw bytes of the videos.
    pub video_bytes: u64,
    /// Static references inlined.
    pub statics: usize,
    /// External scripts inlined.
    pub inlined_scripts: Vec<String>,
}

/// Facts of a build.
#[derive(Clone, Debug, Default)]
pub struct BuildInfo {
    /// sha256 of the exact page.
    pub exact_sha256: String,
    /// `project.json` `source.sha256` as JavaScript prints it (`undefined` when absent).
    pub source_sha256: String,
    /// The exact page equals the source page.
    pub same_as_source: bool,
    /// Single builds: the asset table.
    pub assets: Option<AssetStat>,
    /// Components in the config, `None` without a registry.
    pub components: Option<usize>,
    /// Tokens in the config, `None` without a token file.
    pub tokens: Option<usize>,
    /// Override records in the config, `None` when left out.
    pub overrides: Option<usize>,
    /// Warnings, in order.
    pub warnings: Vec<String>,
}

/// A built page.
#[derive(Clone, Debug)]
pub struct Built {
    /// The page bytes.
    pub html: Vec<u8>,
    /// Build facts.
    pub info: BuildInfo,
}

/// Reads a part file of the project. Fails with the message of the reference when absent.
fn read_part(project: &Project, file: &str) -> BuildResult<Vec<u8>> {
    let missing = || {
        BuildError::fail(format!(
            "missing part {file} (placeholder in {})",
            project.shell
        ))
    };
    let rel = ProjectPath::new(file).map_err(|_| missing())?;
    project::read_if_exists(&project.path(&rel)?, MAX_PAGE)?.ok_or_else(missing)
}

/// The page exactly as split (`assembleProject`). Fails on a missing part or embedded file.
/// A group file that several chunk manifests name is read once.
pub fn assemble_project(project: &Project) -> BuildResult<Vec<u8>> {
    let shell_path = project.path(&project.shell)?;
    let shell = read_limited(&shell_path, MAX_PAGE)?;
    let mut cache: std::collections::HashMap<String, Vec<u8>> = std::collections::HashMap::new();
    legacy_html::assemble(
        &shell,
        &mut |file, kind| {
            // Group files (read through a manifest, no kind) are shared between scripts.
            if kind.is_some() {
                return read_part(project, file);
            }
            if let Some(b) = cache.get(file) {
                return Ok(b.clone());
            }
            let b = read_part(project, file)?;
            cache.insert(file.to_owned(), b.clone());
            Ok(b)
        },
        &mut |name| {
            let missing = || BuildError::fail(format!("missing embedded file embedded/{name}"));
            let rel = ProjectPath::new(&format!("embedded/{name}")).map_err(|_| missing())?;
            project::read_if_exists(&project.path(&rel)?, MAX_PAGE)?.ok_or_else(missing)
        },
    )
}

/// `scriptSafe`: every `</script` (any case) becomes `<\/script`, so a text inside a
/// `<script>` element cannot close it.
pub fn script_safe(js: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(js.len() + 16);
    let mut i = 0;
    while let Some(k) = js.get(i..).and_then(|r| r.iter().position(|&b| b == b'<')) {
        let at = i + k;
        out.extend_from_slice(js.get(i..at).unwrap_or(&[]));
        if js
            .get(at + 1..at + 8)
            .is_some_and(|s| s.eq_ignore_ascii_case(b"/script"))
        {
            out.extend_from_slice(b"<\\/script");
            i = at + 8;
        } else {
            out.push(b'<');
            i = at + 1;
        }
    }
    out.extend_from_slice(js.get(i..).unwrap_or(&[]));
    out
}

/// `asciiJs`: every character from U+0080 up as `\uXXXX` (UTF-16 units), so the script can be
/// written as single bytes inside a UTF-8 page.
pub fn ascii_js(src: &str) -> String {
    let mut out = String::with_capacity(src.len() + 64);
    for c in src.chars() {
        if (c as u32) < 0x80 {
            out.push(c);
        } else {
            let mut units = [0u16; 2];
            for u in c.encode_utf16(&mut units) {
                let _ = write!(out, "\\u{u:04x}");
            }
        }
    }
    out
}

/// `jsonForScript`: JSON that is ASCII and has no `<`.
pub fn json_for_script(v: &JsValue) -> String {
    js::stringify(v, 0, Escape::Script)
}

/// Applies `build.single.patches` (`applyPatches`). Each patch must match exactly `count`
/// times (default 1).
pub fn apply_patches(html: Vec<u8>, patches: &[(String, String, f64)]) -> BuildResult<Vec<u8>> {
    let mut html = html;
    for (i, (find, replace, count)) in patches.iter().enumerate() {
        let f = find.as_bytes();
        if f.is_empty() {
            continue;
        }
        let mut hits = Vec::new();
        let mut at = 0;
        while let Some(k) = legacy_html::find(&html, at, f) {
            hits.push(k);
            at = k + f.len();
        }
        #[allow(clippy::cast_precision_loss)]
        let found = hits.len() as f64;
        if (found - count).abs() > f64::EPSILON {
            return Err(BuildError::fail(format!(
                "patch {i} (\"{}\") matches {} times, expected {}. Update build.single.patches in project.json.",
                js::js_slice(find, 60).to_js_string(),
                hits.len(),
                JsValue::Num(*count).to_js_string()
            )));
        }
        if hits.is_empty() {
            continue;
        }
        let mut out = Vec::with_capacity(html.len() + hits.len() * replace.len());
        let mut last = 0;
        for k in hits {
            out.extend_from_slice(html.get(last..k).unwrap_or(&[]));
            out.extend_from_slice(replace.as_bytes());
            last = k + f.len();
        }
        out.extend_from_slice(html.get(last..).unwrap_or(&[]));
        html = out;
    }
    Ok(html)
}

static_bytes_re!(head_re, r"(?i-u)<head\b[^>]*>");
static_bytes_re!(
    meta_charset_re,
    r"(?i-u)^[\t\n\x0B\x0C\r \xA0]*<meta\b[^>]*charset[^>]*>"
);

/// Where the head text goes (`injectHead`): after `<head ...>`, or after a `<meta charset>`
/// that opens the head, so the charset stays in the first 1024 bytes. `None`: before the page.
pub fn head_position(html: &[u8]) -> BuildResult<Option<usize>> {
    let Some(m) = head_re()?.find(html) else {
        return Ok(None);
    };
    let mut at = m.end();
    let window = html.get(at..(at + 512).min(html.len())).unwrap_or(&[]);
    if let Some(meta) = meta_charset_re()?.find(window) {
        at += meta.end();
    }
    Ok(Some(at))
}

/// Inserts a text in the head (`injectHead`).
pub fn inject_head(html: &[u8], text: &[u8]) -> BuildResult<Vec<u8>> {
    let at = head_position(html)?.unwrap_or(0);
    let mut out = Vec::with_capacity(html.len() + text.len());
    out.extend_from_slice(html.get(..at).unwrap_or(&[]));
    out.extend_from_slice(text);
    out.extend_from_slice(html.get(at..).unwrap_or(&[]));
    Ok(out)
}

/// Inserts a text before the last `</body` (`injectBodyEnd`), or at the end.
pub fn inject_body_end(html: &[u8], text: &[u8]) -> Vec<u8> {
    let mut at = html.len();
    let mut i = 0;
    while let Some(k) = legacy_html::find(html, i, b"</") {
        if html
            .get(k + 2..k + 6)
            .is_some_and(|s| s.eq_ignore_ascii_case(b"body"))
        {
            at = k;
        }
        i = k + 1;
    }
    let mut out = Vec::with_capacity(html.len() + text.len());
    out.extend_from_slice(html.get(..at).unwrap_or(&[]));
    out.extend_from_slice(text);
    out.extend_from_slice(html.get(at..).unwrap_or(&[]));
    out
}

// ---------------------------------------------------------------------------------------------
// Asset folders

/// True for operating system junk that must not travel (`Thumbs.db`, `desktop.ini`,
/// `.DS_Store`, `*.tmp`, `*.bak`).
pub fn is_junk(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    let ext = Path::new(&l)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    matches!(l.as_str(), "thumbs.db" | "desktop.ini" | ".ds_store") || matches!(ext, "tmp" | "bak")
}

/// Largest folder depth that a listing walks.
const MAX_DEPTH: usize = 32;
/// Most files that a listing returns.
const MAX_FILES: usize = 200_000;

/// Files under a folder, relative with `/`, junk left out, sorted as JavaScript sorts text
/// (`listFiles`). Links are not followed. An absent folder gives an empty list.
pub fn list_files(dir: &Path) -> BuildResult<Vec<String>> {
    let mut out = Vec::new();
    if !dir.is_dir() {
        return Ok(out);
    }
    let mut stack: Vec<(PathBuf, String, usize)> = vec![(dir.to_path_buf(), String::new(), 0)];
    while let Some((d, prefix, depth)) = stack.pop() {
        let rd = std::fs::read_dir(&d).map_err(|e| BuildError::io("read", &d, e))?;
        for e in rd {
            let e = e.map_err(|e| BuildError::io("read", &d, e))?;
            let Some(name) = e.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let ft = e
                .file_type()
                .map_err(|err| BuildError::io("read", &e.path(), err))?;
            let rel = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            if ft.is_dir() {
                if depth < MAX_DEPTH {
                    stack.push((e.path(), rel, depth + 1));
                }
            } else if ft.is_file() && !is_junk(&name) {
                out.push(rel);
                if out.len() > MAX_FILES {
                    return Err(BuildError::fail(format!(
                        "{}: more than {MAX_FILES} files",
                        dir.display()
                    )));
                }
            }
        }
    }
    project::js_sort(&mut out);
    Ok(out)
}

/// The path of a file listed under a project folder. The names come from the disk, not from
/// input; each part is still checked against the path rules where it can be.
fn listed(project: &Project, dir: &str, rel: &str) -> PathBuf {
    let mut p = project.root.join(dir);
    for seg in rel.split('/') {
        p.push(seg);
    }
    p
}

/// Facts of [`mirror_assets`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MirrorStat {
    /// Files copied.
    pub copied: u64,
    /// Stale files removed.
    pub removed: u64,
    /// Files in the asset folders.
    pub files: u64,
    /// Their bytes.
    pub bytes: u64,
}

/// Copies the asset folders next to a dev build (`mirrorAssets`): copies a file when the
/// target is absent, has another size, or is older; removes target files that the project no
/// longer has.
pub fn mirror_assets(project: &Project, out_dir: &Path) -> BuildResult<MirrorStat> {
    let mut r = MirrorStat::default();
    for d in &project.asset_dirs {
        let to_dir = out_dir.join(d);
        let mut have: HashSet<String> = list_files(&to_dir)?.into_iter().collect();
        for rel in list_files(&project.root.join(d))? {
            let a = listed(project, d, &rel);
            let mut b = to_dir.clone();
            for seg in rel.split('/') {
                b.push(seg);
            }
            let sa = std::fs::metadata(&a).map_err(|e| BuildError::io("read", &a, e))?;
            r.files += 1;
            r.bytes += sa.len();
            have.remove(&rel);
            if let Ok(sb) = std::fs::metadata(&b) {
                let newer = match (sb.modified(), sa.modified()) {
                    (Ok(tb), Ok(ta)) => tb >= ta,
                    _ => false,
                };
                if sb.len() == sa.len() && newer {
                    continue;
                }
            }
            if let Some(parent) = b.parent() {
                std::fs::create_dir_all(parent).map_err(|e| BuildError::io("write", parent, e))?;
            }
            std::fs::copy(&a, &b).map_err(|e| BuildError::io("copy", &a, e))?;
            r.copied += 1;
        }
        let mut stale: Vec<String> = have.into_iter().collect();
        stale.sort();
        for rel in stale {
            let mut b = to_dir.clone();
            for seg in rel.split('/') {
                b.push(seg);
            }
            std::fs::remove_file(&b).map_err(|e| BuildError::io("remove", &b, e))?;
            r.removed += 1;
        }
    }
    Ok(r)
}

// ---------------------------------------------------------------------------------------------
// Single file

/// `decodeURI` over a Latin-1 text. `None` on a malformed escape (the `URIError` of JavaScript).
#[allow(clippy::many_single_char_names)] // Byte scanner: i, j, k are offsets, b, c bytes.
fn decode_uri(s: &[u8]) -> Option<String> {
    const RESERVED: &[u8] = b";/?:@&=+$,#";
    let hex = |i: usize| -> Option<u8> {
        let h = s.get(i..i + 2)?;
        let t = std::str::from_utf8(h).ok()?;
        u8::from_str_radix(t, 16).ok()
    };
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while let Some(&c) = s.get(i) {
        if c != b'%' {
            out.push(char::from(c));
            i += 1;
            continue;
        }
        let b0 = hex(i + 1)?;
        if b0 < 0x80 {
            if RESERVED.contains(&b0) {
                out.push_str(&latin1(s.get(i..i + 3)?));
            } else {
                out.push(char::from(b0));
            }
            i += 3;
            continue;
        }
        let n = match b0 {
            0xc0..=0xdf => 2,
            0xe0..=0xef => 3,
            0xf0..=0xf7 => 4,
            _ => return None,
        };
        let mut bytes = vec![b0];
        let mut j = i + 3;
        for _ in 1..n {
            if s.get(j) != Some(&b'%') {
                return None;
            }
            let b = hex(j + 1)?;
            if b & 0xc0 != 0x80 {
                return None;
            }
            bytes.push(b);
            j += 3;
        }
        out.push_str(std::str::from_utf8(&bytes).ok()?);
        i = j;
    }
    Some(out)
}

/// Maps a reference found in the page to a project asset path (`assetPath`), or `None`.
/// Returns the path text as the page names it (decoded) and the file on disk.
fn asset_path(project: &Project, reference: &[u8]) -> Option<(String, PathBuf)> {
    // trim, then drop a query or a fragment that runs to the end of the text.
    let mut a = 0;
    let mut b = reference.len();
    while a < b && reference.get(a).is_some_and(|&c| is_latin1_space(c)) {
        a += 1;
    }
    while b > a && reference.get(b - 1).is_some_and(|&c| is_latin1_space(c)) {
        b -= 1;
    }
    let mut s = reference.get(a..b)?;
    let last_line = s
        .iter()
        .rposition(|&c| c == b'\n' || c == b'\r')
        .map_or(0, |i| i + 1);
    if let Some(q) = s
        .iter()
        .enumerate()
        .position(|(i, &c)| (c == b'?' || c == b'#') && i >= last_line)
    {
        s = s.get(..q)?;
    }
    while s.starts_with(b"./") {
        s = s.get(2..)?;
    }
    let decoded = decode_uri(s)?;
    let top = decoded.split('/').next().unwrap_or("");
    if !project.asset_dirs.iter().any(|d| d == top) || decoded.contains("..") {
        return None;
    }
    let clean: Vec<&str> = decoded
        .split('/')
        .filter(|x| !x.is_empty() && *x != ".")
        .collect();
    let rel = ProjectPath::new(&clean.join("/")).ok()?;
    let file = project.path(&rel).ok()?;
    file.is_file().then_some((decoded, file))
}

/// Appends `data:<mime>;base64,<bytes>` of a file.
fn push_data_uri(out: &mut Vec<u8>, name: &str, file: &Path) -> BuildResult<()> {
    let bytes = read_limited(file, MAX_ASSET)?;
    out.extend_from_slice(b"data:");
    out.extend_from_slice(file_mime(name).as_bytes());
    out.extend_from_slice(b";base64,");
    push_base64(out, &bytes)
}

fn push_base64(out: &mut Vec<u8>, bytes: &[u8]) -> BuildResult<()> {
    let start = out.len();
    out.resize(
        start + base64::encoded_len(bytes.len(), true).unwrap_or(0),
        0,
    );
    let n = base64::engine::general_purpose::STANDARD
        .encode_slice(bytes, out.get_mut(start..).unwrap_or(&mut []))
        .map_err(|e| BuildError::Internal(e.to_string()))?;
    out.truncate(start + n);
    Ok(())
}

static_bytes_re!(
    css_url_re,
    r#"(?-u)url\([\t\n\x0B\x0C\r \xA0]*(?:"([^"')\t\n\x0B\x0C\r \xA0]+)"|'([^"')\t\n\x0B\x0C\r \xA0]+)'|([^"')\t\n\x0B\x0C\r \xA0]+))[\t\n\x0B\x0C\r \xA0]*\)"#
);
static_bytes_re!(
    attr_url_re,
    r#"(?i-u)([\t\n\x0B\x0C\r \xA0](?:src|poster|href)[\t\n\x0B\x0C\r \xA0]*=[\t\n\x0B\x0C\r \xA0]*)(?:"([^"']*)"|'([^"']*)')"#
);
static_bytes_re!(
    script_src_re,
    r#"(?i-u)\bsrc[\t\n\x0B\x0C\r \xA0]*=[\t\n\x0B\x0C\r \xA0]*(?:"([^"'\t\n\x0B\x0C\r \xA0>]+)"|'([^"'\t\n\x0B\x0C\r \xA0>]+)'|([^"'\t\n\x0B\x0C\r \xA0>]+))"#
);
static_bytes_re!(
    script_src_remove_re,
    r#"(?i-u)[\t\n\x0B\x0C\r \xA0]*\bsrc[\t\n\x0B\x0C\r \xA0]*=[\t\n\x0B\x0C\r \xA0]*(?:"[^"'\t\n\x0B\x0C\r \xA0>]+"|'[^"'\t\n\x0B\x0C\r \xA0>]+'|[^"'\t\n\x0B\x0C\r \xA0>]+)"#
);

/// The result of [`inline_static`].
#[derive(Clone, Debug, Default)]
pub struct Inlined {
    /// The page with static references and external scripts inline.
    pub html: Vec<u8>,
    /// Asset paths inlined by a static reference.
    pub statics: HashSet<String>,
    /// Asset paths of the external scripts inlined, in page order, each once.
    pub inlined_scripts: Vec<String>,
}

/// Rewrites the static references of a text outside scripts: `url(...)` in CSS, then `src`,
/// `poster` and `href` attributes.
fn rewrite_text(
    project: &Project,
    text: &[u8],
    statics: &mut HashSet<String>,
    out: &mut Vec<u8>,
) -> BuildResult<()> {
    let mut first = Vec::with_capacity(text.len());
    let mut last = 0;
    for c in css_url_re()?.captures_iter(text) {
        let Some(all) = c.get(0) else { continue };
        let (q, r) = if let Some(r) = c.get(1) {
            (&b"\""[..], r)
        } else if let Some(r) = c.get(2) {
            (&b"'"[..], r)
        } else if let Some(r) = c.get(3) {
            (&b""[..], r)
        } else {
            continue;
        };
        let Some((p, file)) = asset_path(project, r.as_bytes()) else {
            continue;
        };
        first.extend_from_slice(text.get(last..all.start()).unwrap_or(&[]));
        first.extend_from_slice(b"url(");
        first.extend_from_slice(q);
        push_data_uri(&mut first, &p, &file)?;
        first.extend_from_slice(q);
        first.push(b')');
        statics.insert(p);
        last = all.end();
    }
    first.extend_from_slice(text.get(last..).unwrap_or(&[]));
    let mut last = 0;
    for c in attr_url_re()?.captures_iter(&first) {
        let (Some(all), Some(pre)) = (c.get(0), c.get(1)) else {
            continue;
        };
        let (q, r) = if let Some(r) = c.get(2) {
            (b'"', r)
        } else if let Some(r) = c.get(3) {
            (b'\'', r)
        } else {
            continue;
        };
        let Some((p, file)) = asset_path(project, r.as_bytes()) else {
            continue;
        };
        out.extend_from_slice(first.get(last..all.start()).unwrap_or(&[]));
        out.extend_from_slice(pre.as_bytes());
        out.push(q);
        push_data_uri(out, &p, &file)?;
        out.push(q);
        statics.insert(p);
        last = all.end();
    }
    out.extend_from_slice(first.get(last..).unwrap_or(&[]));
    Ok(())
}

/// Single file, step 1 (`inlineStatic`): inline the static references outside scripts and the
/// external scripts. Fails on an external script that is not a project asset.
pub fn inline_static(project: &Project, html: &[u8]) -> BuildResult<Inlined> {
    let blocks = scan_blocks(html)?;
    let mut r = Inlined {
        html: Vec::with_capacity(html.len() + html.len() / 2),
        ..Inlined::default()
    };
    let mut pos = 0;
    for b in blocks.iter().filter(|b| b.kind == Kind::Script) {
        if b.external {
            rewrite_text(
                project,
                html.get(pos..b.open_start).unwrap_or(&[]),
                &mut r.statics,
                &mut r.html,
            )?;
            let attrs = b.attrs(html);
            let src = script_src_re()?
                .captures(attrs)
                .and_then(|c| c.get(1).or_else(|| c.get(2)).or_else(|| c.get(3)))
                .map_or(&[][..], |m| m.as_bytes());
            let Some((p, file)) = asset_path(project, src) else {
                return Err(BuildError::fail(format!(
                    "external script \"{}\" is not a project file; a single file cannot load it offline",
                    latin1(src)
                )));
            };
            if !r.inlined_scripts.contains(&p) {
                r.inlined_scripts.push(p);
            }
            let kept = script_src_remove_re()?.replace(attrs, &b""[..]);
            r.html.extend_from_slice(b"<script");
            r.html.extend_from_slice(&kept);
            r.html.extend_from_slice(b" data-tux-src=\"");
            r.html.extend_from_slice(src);
            r.html.extend_from_slice(b"\">");
            r.html.extend(script_safe(&read_limited(&file, MAX_ASSET)?));
            r.html.extend_from_slice(b"</script>");
            pos = b.close_end;
        } else {
            rewrite_text(
                project,
                html.get(pos..b.body_start).unwrap_or(&[]),
                &mut r.statics,
                &mut r.html,
            )?;
            r.html.extend_from_slice(b.body(html));
            pos = b.body_end;
        }
    }
    rewrite_text(
        project,
        html.get(pos..).unwrap_or(&[]),
        &mut r.statics,
        &mut r.html,
    )?;
    Ok(r)
}

/// The placeholder clip of a lite build: 1 s, 16x16, black, H.264. It stands in for every video,
/// so a page that waits for "ended" or reads the size still runs.
pub const PLACEHOLDER_MP4: &str = include_str!("placeholder-mp4.b64");
/// Table key of the placeholder clip.
pub const PLACEHOLDER_KEY: &str = "__tux/placeholder.mp4";

/// Single file, step 2 (`buildAssetTable`): writes the asset table as JSON into `out`, one file
/// read at a time. Every file of the asset folders goes in, except inlined scripts and files
/// used only by an inlined static reference (unless a script path could name them).
pub fn write_asset_table(
    project: &Project,
    html: &[u8],
    inl: &Inlined,
    lite: bool,
    out: &mut Vec<u8>,
) -> BuildResult<AssetStat> {
    let alts: Vec<String> = project
        .asset_dirs
        .iter()
        .map(|d| regex::escape(d))
        .collect();
    let frag = regex::bytes::Regex::new(&format!("(?-u)(?:{})/[A-Za-z0-9_./-]*", alts.join("|")))
        .map_err(|e| BuildError::Internal(e.to_string()))?;
    let mut fragments: HashSet<Vec<u8>> = HashSet::new();
    for b in scan_blocks(html)? {
        if b.kind == Kind::Script && !b.external {
            for m in frag.find_iter(b.body(html)) {
                fragments.insert(m.as_bytes().to_vec());
            }
        }
    }
    let mut stat = AssetStat {
        statics: inl.statics.len(),
        inlined_scripts: inl.inlined_scripts.clone(),
        ..AssetStat::default()
    };
    out.push(b'{');
    let mut first = true;
    let mut sep = |out: &mut Vec<u8>| {
        if !first {
            out.push(b',');
        }
        first = false;
    };
    let mut key = String::new();
    if lite {
        sep(out);
        out.extend_from_slice(b"\"__tux/placeholder.mp4\":[\"video/mp4\",\"");
        out.extend_from_slice(PLACEHOLDER_MP4.trim().as_bytes());
        out.extend_from_slice(b"\"]");
    }
    for d in &project.asset_dirs {
        for rel in list_files(&project.root.join(d))? {
            let p = format!("{d}/{rel}");
            if inl.inlined_scripts.contains(&p) {
                continue;
            }
            if inl.statics.contains(&p) && !fragments.iter().any(|f| p.as_bytes().starts_with(f)) {
                stat.skipped_static.push(p);
                continue;
            }
            let file = listed(project, d, &rel);
            let mime = file_mime(&p);
            let size = std::fs::metadata(&file)
                .map_err(|e| BuildError::io("read", &file, e))?
                .len();
            key.clear();
            js::write_str(&p, Escape::Script, &mut key);
            if mime.starts_with("video/") {
                stat.videos += 1;
                stat.video_bytes += size;
                if lite {
                    sep(out);
                    out.extend_from_slice(key.as_bytes());
                    out.extend_from_slice(b":[\"=\",\"__tux/placeholder.mp4\"]");
                    continue;
                }
            }
            sep(out);
            out.extend_from_slice(key.as_bytes());
            out.extend_from_slice(b":[\"");
            out.extend_from_slice(mime.as_bytes());
            out.extend_from_slice(b"\",\"");
            push_base64(out, &read_limited(&file, MAX_ASSET)?)?;
            out.extend_from_slice(b"\"]");
            stat.files += 1;
            stat.bytes += size;
        }
    }
    out.push(b'}');
    Ok(stat)
}

// ---------------------------------------------------------------------------------------------
// The build

fn project_info(project: &Project) -> JsValue {
    let m = &project.manifest;
    let mut o = JsObject::new();
    for k in ["id", "title", "stage", "runtime", "viewport"] {
        o.push(k, m.get(k).clone());
    }
    JsValue::Obj(o)
}

/// The override style text, made safe for a `<style>` element: a `<` (possible only through
/// the stage selector of the manifest) becomes the CSS escape `\3c `.
fn style_safe(css: &str) -> String {
    css.replace('<', "\\3c ")
}

/// Builds a page in memory (`buildHtml`).
///
/// Fails on a missing part, a broken side file that the reference also refuses (an ID map, the
/// provenance or the grid file), a patch that matches a wrong number of times, an external
/// script outside the project (single builds), and on I/O errors.
// One function in the order of the reference, so a review can compare it step by step.
#[allow(clippy::too_many_lines)]
pub fn build_html(project: &Project, opts: &BuildOptions<'_>) -> BuildResult<Built> {
    let exact = assemble_project(project)?;
    let exact_sha = sha256_hex(&exact);
    let source = project.source_sha256();
    let mut info = BuildInfo {
        exact_sha256: exact_sha.clone(),
        source_sha256: source.to_js_string(),
        same_as_source: source.as_str() == Some(exact_sha.as_str()),
        ..BuildInfo::default()
    };
    if opts.mode == Mode::Exact {
        return Ok(Built { html: exact, info });
    }
    let mut warnings: Vec<String> = Vec::new();
    let side = project::load_side_data(project)?;
    // The output is written in one pass: the page up to the head position, the injected
    // head (the asset table streams into it one file at a time), the rest of the page.
    let mut out: Vec<u8>;
    let html: Vec<u8>;
    let at;
    if opts.mode == Mode::Single {
        let patched = apply_patches(exact, &project.patches())?;
        let inl = inline_static(project, &patched)?;
        drop(patched);
        at = head_position(&inl.html)?.unwrap_or(0);
        out = Vec::with_capacity(inl.html.len() * 2 + (1 << 20));
        out.extend_from_slice(inl.html.get(..at).unwrap_or(&[]));
        out.extend_from_slice(b"<script id=\"tux-shim\">window.__TUX_ASSETS__=");
        let stat = write_asset_table(project, &inl.html, &inl, opts.lite, &mut out)?;
        let mut conf = JsObject::new();
        conf.push(
            "dirs",
            JsValue::Arr(
                project
                    .asset_dirs
                    .iter()
                    .map(|d| d.as_str().into())
                    .collect(),
            ),
        );
        conf.push("lite", opts.lite.into());
        out.extend_from_slice(b";window.__TUX_SHIM_CONF__=");
        out.extend_from_slice(json_for_script(&JsValue::Obj(conf)).as_bytes());
        out.extend_from_slice(
            b";
",
        );
        out.extend_from_slice(opts.runtime.shim.as_bytes());
        out.extend_from_slice(b"</script>");
        info.assets = Some(stat);
        html = inl.html;
    } else {
        html = exact;
        at = head_position(&html)?.unwrap_or(0);
        out = Vec::with_capacity(html.len() + (1 << 20));
        out.extend_from_slice(html.get(..at).unwrap_or(&[]));
    }
    let head = &mut out;
    let mut build = JsObject::new();
    build.push(
        "mode",
        format!(
            "{}{}",
            opts.mode.name(),
            if opts.lite { "-lite" } else { "" }
        )
        .into(),
    );
    build.push("date", opts.date.as_str().into());
    build.push("sourceSha256", source.clone());
    build.push("exactSha256", exact_sha.as_str().into());
    build.push("tool", opts.tool.as_str().into());
    let proj_info = project_info(project);
    let mut warn = |m: String| warnings.push(m);
    if opts.harness {
        match &opts.runtime.harness {
            Some(h) => {
                head.extend_from_slice(b"<script id=\"tux-harness\">window.__TUX__=window.__TUX__||{};window.__TUX__.project=");
                head.extend_from_slice(json_for_script(&proj_info).as_bytes());
                head.extend_from_slice(b";\n");
                head.extend_from_slice(h.as_bytes());
                head.extend_from_slice(b"</script>");
            }
            None => warn(opts.runtime.missing("harness.js")),
        }
    }
    let flow = project::read_json_soft(&project.root.join("flow.json"));
    let (states, state_defaults) = config::live_states(project, flow.as_ref())?;
    let warn_ref: &mut Warn<'_> = &mut warn;
    let comps = config::load_components(project, warn_ref)?;
    let tokens = config::load_tokens(project, warn_ref)?;
    // With a service, the page reads the overrides from it at load: no per-request data in the
    // cached page (live-contract.md 10.1).
    let read_overrides = opts.overrides && opts.service.is_none();
    let ovr = if read_overrides {
        let ids = comps.as_ref().map(|c| c.ids.clone()).unwrap_or_default();
        let nonce = format!(
            "0.{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.subsec_nanos())
        );
        Some(config::load_overrides(
            project, warn_ref, &ids, &opts.date, &nonce,
        )?)
    } else {
        None
    };
    let golden_dir = opts
        .golden
        .clone()
        .unwrap_or_else(|| project.root.join("golden"));
    let screens = config::screen_table(flow.as_ref(), Some(&golden_dir), warn_ref)?;
    let mut cfg = JsObject::new();
    cfg.push("project", proj_info);
    cfg.push("ids", JsValue::Arr(side.ids.clone()));
    cfg.push("provenance", side.provenance.clone());
    cfg.push("build", JsValue::Obj(build));
    cfg.push("grid", config::normalize_grid(&side.grid)?);
    cfg.push("states", states);
    cfg.push("stateDefaults", state_defaults);
    cfg.push("screens", screens);
    let order = config::screen_order(flow.as_ref());
    if !order.is_empty() {
        cfg.push("screenOrder", JsValue::Arr(order));
    }
    if let Some(o) = &ovr {
        cfg.push("overrides", o.doc.clone());
    }
    if let Some(c) = &comps {
        cfg.push("components", JsValue::Arr(c.list.clone()));
    }
    if let Some(t) = &tokens {
        cfg.push("tokens", t.clone());
    }
    info.components = comps.as_ref().map(|c| c.list.len());
    info.tokens = tokens.as_ref().and_then(JsValue::as_object).map(|o| {
        o.iter()
            .map(|(_, l)| l.as_array().map_or(0, <[JsValue]>::len))
            .sum()
    });
    if let Some(base) = &opts.service {
        let mut s = JsObject::new();
        s.push("base", base.as_str().into());
        cfg.push("service", JsValue::Obj(s));
    }
    head.extend_from_slice(b"<script id=\"tux-config\">window.__TUX__ = ");
    head.extend_from_slice(json_for_script(&JsValue::Obj(cfg)).as_bytes());
    head.extend_from_slice(b";</script>");
    match &opts.runtime.bridge {
        Some(b) => {
            head.extend_from_slice(b"<script id=\"tux-live\">");
            head.extend_from_slice(b.as_bytes());
            head.extend_from_slice(b"</script>");
        }
        None => warn(opts.runtime.missing("live-bridge.js")),
    }
    // Empty list: no style element, so the page stays as without overrides (golden parity).
    if let Some(o) = &ovr {
        if !o.records.is_empty() {
            let css = config::overrides_css(&o.records, &side.ids, &project.stage_selector);
            if !css.is_empty() {
                head.extend_from_slice(b"<style id=\"tux-overrides\">");
                head.extend_from_slice(style_safe(&css).as_bytes());
                head.extend_from_slice(b"</style>");
            }
        }
    }
    info.overrides = ovr.as_ref().map(|o| o.records.len());
    if opts.overlay {
        match &opts.runtime.overlay {
            Some(o) => {
                head.extend_from_slice(b"<script id=\"tux-overlay\">");
                head.extend_from_slice(o.as_bytes());
                head.extend_from_slice(b"</script>");
            }
            None => warn(opts.runtime.missing("overlay.js")),
        }
    }
    out.extend_from_slice(html.get(at..).unwrap_or(&[]));
    info.warnings = warnings;
    Ok(Built { html: out, info })
}
