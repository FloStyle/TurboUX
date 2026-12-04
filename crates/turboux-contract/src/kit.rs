//! One-shot kit (`kit.mjs` of the reference): ONE offline HTML file for a person who
//! prototypes a screen with a language model. It holds the stage with its fit code, the grid
//! overlay, the tokens as CSS variables, the fonts, the component templates with their CSS, an
//! empty example screen and a RULES FOR THE MODEL block. The file makes no network request.
//!
//! Every project string is escaped for its place: HTML text and attributes, the rules comment
//! (no `-->`), and the style elements (no `</style`).

use std::collections::HashMap;

use turboux_core::json::Json;

use crate::js::{self, static_re};
use crate::jsonv::{self, get_list, truthy};
use crate::project::{
    base64, embedded_reader, file_mime, latin1, mime_by_ext, restore_embedded, Project,
    MAX_SOURCE_FILE,
};
use crate::Result;

/// Largest asset that the kit inlines: 64 KiB.
pub const INLINE_MAX: usize = 64 * 1024;
/// 1 x 1 transparent GIF: stands in for an asset that is too large to inline.
pub const PLACEHOLDER: &str =
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
/// Token groups, in order.
pub const GROUPS: [&str; 4] = ["color", "fontSize", "radius", "fontFamily"];

/// `esc` of the kit: `& < > "`.
pub fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c => out.push(c),
        }
    }
    out
}

/// ASCII only: each UTF-16 unit from U+0080 up as a decimal entity.
pub fn ascii(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if (c as u32) < 0x80 {
            out.push(c);
        } else {
            let mut u = [0u16; 2];
            for x in c.encode_utf16(&mut u) {
                out.push_str(&format!("&#{x};"));
            }
        }
    }
    out
}

/// `--` and the name with runs of other characters as `-`.
pub fn css_var_name(name: &str) -> String {
    let mut out = String::from("--");
    let mut dash = false;
    for c in name.chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
            out.push(c);
            dash = false;
        } else if !dash {
            out.push('-');
            dash = true;
        }
    }
    out
}

/// Asset counts of a kit.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AssetStats {
    /// Files inlined as data URIs.
    pub inlined: usize,
    /// Bytes inlined.
    pub inlined_bytes: usize,
    /// Files above [`INLINE_MAX`].
    pub placeholders: usize,
    /// References to no project file.
    pub missing: usize,
    /// External references removed.
    pub external: usize,
}

/// `extname(p).slice(1).toLowerCase()`: the extension of the file name, none for a name
/// that starts with its only dot.
fn ext_of(p: &str) -> String {
    let name = p.rsplit(['/', '\\']).next().unwrap_or(p);
    match name.rfind('.') {
        Some(i) if i > 0 => name.get(i + 1..).unwrap_or("").to_ascii_lowercase(),
        _ => String::new(),
    }
}

const RESERVED: &str = ";/?:@&=+$,#";

/// `decodeURI`: escapes of reserved characters stay; `None` on a malformed escape.
fn decode_uri(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    while let Some(&c) = b.get(i) {
        if c == b'%' {
            let hex = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            let v = u8::from_str_radix(hex, 16).ok()?;
            if v < 0x80 && RESERVED.as_bytes().contains(&v) {
                out.extend_from_slice(b.get(i..i + 3)?);
            } else {
                out.push(v);
            }
            i += 3;
        } else {
            out.push(c);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

struct Resolver<'a> {
    project: &'a Project,
    cache: HashMap<String, String>,
    stats: AssetStats,
}

impl Resolver<'_> {
    /// Data URI (small file) or the placeholder for a project reference; `None` to keep it.
    fn resolve(&mut self, r: &str) -> Option<String> {
        let t = js::js_trim(r);
        let t = t.strip_prefix("./").unwrap_or(t);
        let t = t.find(['?', '#']).map_or(t, |i| t.get(..i).unwrap_or(""));
        let p = decode_uri(t).unwrap_or_else(|| t.to_owned());
        let lower = p.to_ascii_lowercase();
        if lower.starts_with("data:") || lower.starts_with("blob:") || p.starts_with('#') {
            return None;
        }
        let scheme = p.find(':').is_some_and(|i| {
            i > 0
                && p.get(..i)
                    .is_some_and(|x| x.bytes().all(|c| c.is_ascii_alphabetic()))
        });
        if scheme || p.starts_with("//") {
            self.stats.external += 1;
            return Some(PLACEHOLDER.to_owned());
        }
        if let Some(v) = self.cache.get(&p) {
            return Some(v.clone());
        }
        let top = p.split('/').next().unwrap_or("");
        let allowed = self.project.m().asset_dirs.iter().any(|d| d == top) && !p.contains("..");
        let bytes = if allowed {
            self.project.read(&p, MAX_SOURCE_FILE).ok().flatten()
        } else {
            None
        };
        let out = match bytes {
            Some(b) if b.len() <= INLINE_MAX => {
                let ext = ext_of(&p);
                self.stats.inlined += 1;
                self.stats.inlined_bytes += b.len();
                format!(
                    "data:{};base64,{}",
                    file_mime(&ext).unwrap_or("application/octet-stream"),
                    base64(&b)
                )
            }
            Some(_) => {
                self.stats.placeholders += 1;
                PLACEHOLDER.to_owned()
            }
            None => {
                self.stats.missing += 1;
                PLACEHOLDER.to_owned()
            }
        };
        self.cache.insert(p, out.clone());
        Some(out)
    }
}

static_re!(
    css_url_re,
    r#"url\(\s*(&quot;|["']?)([^"')&\s]+)(&quot;|["']?)\s*\)"#
);
static_re!(
    attr_url_re,
    r#"(?i)(\s(?:src|href|poster)\s*=\s*)(["'])([^"']*)(["'])"#
);
static_re!(font_url_re, r#"url\(\s*(["']?)([^"')\s]+)(["']?)\s*\)"#);

/// Replaces matches of `re` whose groups `a` and `b` are equal (a backreference of the
/// reference pattern) with `f(captures)`; `None` keeps the match.
fn replace_pairs(
    text: &str,
    re: &regex::Regex,
    a: usize,
    b: usize,
    f: &mut dyn FnMut(&regex::Captures<'_>) -> Option<String>,
) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for c in re.captures_iter(text) {
        let Some(all) = c.get(0) else { continue };
        if c.get(a).map(|m| m.as_str()) != c.get(b).map(|m| m.as_str()) {
            continue;
        }
        if let Some(rep) = f(&c) {
            out.push_str(text.get(last..all.start()).unwrap_or(""));
            out.push_str(&rep);
            last = all.end();
        }
    }
    out.push_str(text.get(last..).unwrap_or(""));
    out
}

fn rewrite_assets(text: &str, r: &mut Resolver<'_>) -> String {
    let step = replace_pairs(text, css_url_re(), 1, 3, &mut |c| {
        let q = c.get(1).map_or("", |m| m.as_str());
        let d = r.resolve(c.get(2).map_or("", |m| m.as_str()))?;
        Some(format!("url({q}{d}{q})"))
    });
    replace_pairs(&step, attr_url_re(), 2, 4, &mut |c| {
        let pre = c.get(1).map_or("", |m| m.as_str());
        let q = c.get(2).map_or("", |m| m.as_str());
        let d = r.resolve(c.get(3).map_or("", |m| m.as_str()))?;
        Some(format!("{pre}{q}{d}{q}"))
    })
}

static_re!(font_face_re, r"@font-face\s*\{[^}]*\}");
static_re!(font_family_re, r#"font-family\s*:\s*['"]?([^;'"]+)"#);
static_re!(italic_re, r"font-style\s*:\s*italic");

/// Font facts of a kit.
#[derive(Debug, Clone, Default)]
pub struct Fonts {
    /// The `@font-face` blocks with their files inlined.
    pub css: String,
    /// Faces kept.
    pub faces: usize,
    /// Italic faces left out.
    pub skipped: usize,
    /// Families kept.
    pub families: Vec<String>,
    /// Bytes of the font data.
    pub bytes: usize,
}

/// `@font-face` blocks of the styles with their files inlined (`fontFaces`). An italic face is
/// left out when the family has a normal face, unless `all_fonts`.
pub fn font_faces(
    project: &Project,
    styles: &[(String, String)],
    all_fonts: bool,
) -> Result<Fonts> {
    struct Face {
        body: String,
        fam: String,
        italic: bool,
    }
    let mut faces = Vec::new();
    for (_, text) in styles {
        for m in font_face_re().find_iter(text) {
            let body = m.as_str().to_owned();
            let fam = font_family_re()
                .captures(&body)
                .and_then(|c| c.get(1))
                .map_or("", |g| g.as_str())
                .trim()
                .to_owned();
            let italic = italic_re().is_match(&body);
            faces.push(Face { body, fam, italic });
        }
    }
    let normal: Vec<&str> = faces
        .iter()
        .filter(|f| !f.italic)
        .map(|f| f.fam.as_str())
        .collect();
    let keep: Vec<&Face> = faces
        .iter()
        .filter(|f| all_fonts || !f.italic || !normal.contains(&f.fam.as_str()))
        .collect();
    let read = embedded_reader(project);
    let mut bytes = 0usize;
    let mut css = Vec::with_capacity(keep.len());
    for f in &keep {
        let restored = restore_embedded(&f.body, &read)?;
        let mut err = None;
        let text = replace_pairs(&restored, font_url_re(), 1, 3, &mut |c| {
            let all = c.get(0).map_or("", |m| m.as_str());
            let r = c.get(2).map_or("", |m| m.as_str());
            if r.to_ascii_lowercase().starts_with("data:") {
                bytes += js::js_len(r) * 3 / 4;
                return Some(all.to_owned());
            }
            let p = r.strip_prefix("./").unwrap_or(r);
            let top = p.split('/').next().unwrap_or("");
            let allowed = project.m().asset_dirs.iter().any(|d| d == top) && !p.contains("..");
            let data = if allowed {
                match project.read(p, MAX_SOURCE_FILE) {
                    Ok(d) => d,
                    Err(e) => {
                        err = Some(e);
                        None
                    }
                }
            } else {
                None
            };
            let Some(data) = data else {
                return Some("url(data:,)".to_owned());
            };
            bytes += data.len();
            let ext = ext_of(p);
            Some(format!(
                "url(data:{};base64,{})",
                mime_by_ext(&ext).unwrap_or("font/ttf"),
                base64(&data)
            ))
        });
        if let Some(e) = err {
            return Err(e);
        }
        css.push(text);
    }
    let mut families: Vec<String> = Vec::new();
    for f in &keep {
        if !families.contains(&f.fam) {
            families.push(f.fam.clone());
        }
    }
    Ok(Fonts {
        css: css.join("\n"),
        faces: keep.len(),
        skipped: faces.len() - keep.len(),
        families,
        bytes,
    })
}

fn read_styles(project: &Project) -> Result<Vec<(String, String)>> {
    let mut out = Vec::new();
    for n in project.files("styles")? {
        if !n.ends_with(".css") {
            continue;
        }
        if let Some(b) = project.read(&format!("styles/{n}"), MAX_SOURCE_FILE)? {
            out.push((format!("styles/{n}"), latin1(&b)));
        }
    }
    Ok(out)
}

static_re!(class_attr_re, r#"\sclass\s*=\s*"([^"]*)""#);

fn classes_of(html: &str, out: &mut Vec<String>) {
    for c in class_attr_re().captures_iter(html) {
        for k in c.get(1).map_or("", |m| m.as_str()).split_whitespace() {
            let ok = k.starts_with(|ch: char| ch.is_ascii_alphabetic() || ch == '_')
                && k.chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-');
            if ok && !out.iter().any(|x| x == k) {
                out.push(k.to_owned());
            }
        }
    }
}

/// True when `text` names the class `c` (`\.c(?![A-Za-z0-9_-])`).
fn names_class(text: &str, c: &str) -> bool {
    let needle = format!(".{c}");
    let mut from = 0;
    while let Some(j) = text
        .get(from..)
        .and_then(|t| t.find(&needle))
        .map(|k| k + from)
    {
        let after = text.get(j + needle.len()..).and_then(|t| t.chars().next());
        if !after.is_some_and(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-') {
            return true;
        }
        from = j + 1;
    }
    false
}

static_re!(comment_re, r"/\*[\s\S]*?\*/");
static_re!(rule_re, r"([^{}@]+)\{([^{}]*)\}");

/// CSS rules whose selector names one of the classes (`cssRulesFor`).
pub fn css_rules_for(css: &str, classes: &[String]) -> String {
    if classes.is_empty() {
        return String::new();
    }
    let clean = comment_re().replace_all(css, "");
    let mut out = Vec::new();
    for m in rule_re().captures_iter(&clean) {
        let sel = m.get(1).map_or("", |g| g.as_str());
        let body = m.get(2).map_or("", |g| g.as_str());
        if classes.iter().any(|c| names_class(sel, c)) {
            out.push(format!("{}{{{}}}", js::js_trim(sel), js::js_trim(body)));
        }
    }
    out.join("\n")
}

static_re!(
    open_tag_re,
    r"(?i)<(script|iframe|object|embed|frame|frameset|noscript)\b"
);
static_re!(
    void_tag_re,
    r"(?i)<(?:script|iframe|object|embed|frame|frameset|base|meta|link)\b[^>]*>"
);
static_re!(
    on_attr_re,
    r#"(?i)\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)"#
);
static_re!(
    js_url_re,
    r#"(?i)\s+(href|src|xlink:href|action|formaction|poster)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]+)"#
);

/// Removes the elements with a body (script, iframe, ...) and their content.
fn strip_blocks(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut pos = 0;
    let mut copied = 0;
    while let Some(m) = html.get(pos..).and_then(|t| open_tag_re().captures(t)) {
        let (Some(all), Some(tag)) = (m.get(0), m.get(1)) else {
            break;
        };
        let start = pos + all.start();
        let after = pos + all.end();
        let tag = tag.as_str().to_ascii_lowercase();
        // The first `</tag\s*>` after the open tag (lazy body).
        let close = find_close(html, after, &tag);
        match close {
            Some(end) => {
                out.push_str(html.get(copied..start).unwrap_or(""));
                copied = end;
                pos = end;
            }
            None => {
                pos = start + 1;
                while !html.is_char_boundary(pos) {
                    pos += 1;
                }
            }
        }
    }
    out.push_str(html.get(copied..).unwrap_or(""));
    out
}

fn find_close(html: &str, from: usize, tag: &str) -> Option<usize> {
    let lower = html.get(from..)?.to_ascii_lowercase();
    let needle = format!("</{tag}");
    let mut at = 0;
    while let Some(k) = lower.get(at..).and_then(|t| t.find(&needle)) {
        let j = at + k + needle.len();
        let rest = lower.get(j..).unwrap_or("");
        let ws = rest.len() - rest.trim_start().len();
        if rest.get(ws..).is_some_and(|r| r.starts_with('>')) {
            return Some(from + j + ws + 1);
        }
        at += k + 1;
    }
    None
}

/// Text copy of the sanitize rules (`sanitizeHtml`): no script, iframe, object, embed, frame,
/// base, meta or link element, no `on*` attribute, no `javascript:` URL.
pub fn sanitize_html(html: &str) -> String {
    let a = strip_blocks(html);
    let b = void_tag_re().replace_all(&a, "");
    let c = on_attr_re().replace_all(&b, "");
    js_url_re().replace_all(&c, "").into_owned()
}

/// A normalized grid (`normalizeGrid`).
#[derive(Debug, Clone, PartialEq)]
pub struct Grid {
    /// Vertical lines (x).
    pub v: Vec<f64>,
    /// Horizontal lines (y).
    pub h: Vec<f64>,
    /// Tolerance.
    pub tolerance: f64,
}

fn finite_list(v: Option<&Json>) -> Vec<Json> {
    v.and_then(Json::as_array).cloned().unwrap_or_default()
}

/// `rules/grid.json` as lines (`normalizeGrid` and `gridLines`); `None` with no line.
pub fn normalize_grid(raw: Option<&Json>) -> Option<Grid> {
    let raw = raw.filter(|r| matches!(r, Json::Object(_)))?;
    let (v, h): (Vec<Json>, Vec<Json>) =
        if truthy(raw.get("vertical")) || truthy(raw.get("horizontal")) {
            let w = raw
                .get("design")
                .and_then(Json::as_array)
                .and_then(|d| d.first())
                .cloned()
                .unwrap_or_else(|| jsonv::num(1920.0));
            let vert = raw.get("vertical").filter(|v| truthy(Some(v)));
            let mut vs: Vec<Json> = vec![jsonv::num(0.0), w.clone()];
            vs.extend(finite_list(vert.and_then(|x| x.get("extra"))));
            let g = |k: &str| {
                vert.and_then(|x| x.get(k))
                    .and_then(Json::as_f64)
                    .unwrap_or(0.0)
            };
            let columns = g("columns");
            if columns != 0.0 {
                let (margin, cw, gutter) = (g("margin"), g("columnWidth"), g("gutter"));
                let wv = w.as_f64().unwrap_or(f64::NAN);
                vs.push(jsonv::num(margin));
                vs.push(jsonv::num(wv - margin));
                let mut i = 0.0;
                while i < columns && i < 10_000.0 {
                    let x = margin + i * (cw + gutter);
                    vs.push(jsonv::num(x));
                    vs.push(jsonv::num(x + cw));
                    i += 1.0;
                }
            }
            let hs = finite_list(raw.get("horizontal").and_then(|x| x.get("lines")));
            let dedupe = |list: Vec<Json>| {
                let mut out: Vec<Json> = Vec::new();
                for x in list {
                    let same = |y: &Json| match (x.as_f64(), y.as_f64()) {
                        (Some(a), Some(b)) => a == b,
                        _ => jsonv::compact(&x) == jsonv::compact(y),
                    };
                    if !out.iter().any(same) {
                        out.push(x);
                    }
                }
                out.sort_by(|a, b| {
                    let (x, y) = (
                        a.as_f64().unwrap_or(f64::NAN),
                        b.as_f64().unwrap_or(f64::NAN),
                    );
                    x.partial_cmp(&y).unwrap_or(std::cmp::Ordering::Equal)
                });
                out
            };
            (dedupe(vs), dedupe(hs))
        } else {
            (finite_list(raw.get("v")), finite_list(raw.get("h")))
        };
    let fin = |l: Vec<Json>| -> Vec<f64> {
        l.iter()
            .filter_map(Json::as_f64)
            .filter(|f| f.is_finite())
            .collect()
    };
    let (v, h) = (fin(v), fin(h));
    if v.is_empty() && h.is_empty() {
        return None;
    }
    let tolerance = jsonv::finite(raw.get("tolerance")).unwrap_or(0.5);
    Some(Grid { v, h, tolerance })
}

/// Text of the RULES FOR THE MODEL block (plain text, inside an HTML comment).
#[allow(clippy::too_many_lines)]
pub fn rules_text(
    title: &str,
    grid: Option<&Grid>,
    grid_raw: Option<&Json>,
    nav: Option<&Json>,
    tokens: Option<&Json>,
    components: &[&Json],
    design: (f64, f64),
) -> String {
    let n = js::num;
    let t = |v: Option<&Json>| jsonv::js_string(v);
    let mut l: Vec<String> = vec![
        "RULES FOR THE MODEL".to_owned(),
        String::new(),
        format!("This file is a kit for one screen of \"{title}\". Build the screen inside <section id=\"kit-screen\">."),
        "1. Do not invent a game name, a hero name, an item name or a currency name. Use the names that you are given, or write \"TBD\".".to_owned(),
        format!("2. The stage is {} x {} design pixels. Position in design pixels. Do not change the fit code or the stage size.", n(design.0), n(design.1)),
        "3. Use only the CSS variables of the token list for colors, font sizes, radii and font families. A value that is not a token is a request to the UI owner: write it in a comment \"NEW TOKEN\".".to_owned(),
        "4. Use the component templates (<template id=\"tpl-...\">) for each block that they cover. A new component is a request: write it in a comment \"NEW COMPONENT\".".to_owned(),
        "5. The page must work offline: no external font, script, picture or URL.".to_owned(),
        "6. Put each block edge on a grid line (key G shows the grid).".to_owned(),
        String::new(),
        "GRID".to_owned(),
    ];
    let join = |v: &[f64]| v.iter().map(|x| n(*x)).collect::<Vec<_>>().join(", ");
    match grid {
        Some(g) => {
            l.push(format!("- Vertical lines (x): {}.", join(&g.v)));
            l.push(format!("- Horizontal lines (y): {}.", join(&g.h)));
            l.push(format!("- Tolerance {} px.", n(g.tolerance)));
            if let Some(v) = grid_raw
                .and_then(|r| r.get("vertical"))
                .filter(|v| truthy(Some(v)))
            {
                l.push(format!(
                    "- Columns: {} of {} px, gutter {} px, side margin {} px.",
                    t(v.get("columns")),
                    t(v.get("columnWidth")),
                    t(v.get("gutter")),
                    t(v.get("margin"))
                ));
            }
            if let Some(note) = grid_raw
                .and_then(|r| r.get("note"))
                .filter(|v| truthy(Some(v)))
            {
                l.push(format!("- Note: {}", t(Some(note))));
            }
        }
        None => l.push("- No grid in the project (rules/grid.json).".to_owned()),
    }
    l.push(String::new());
    l.push("NAVIGATION".to_owned());
    match nav.filter(|v| truthy(Some(v))) {
        Some(nav) => {
            l.push("- A page has at most ONE tab-style navigation axis. A second level uses another pattern (rotating filter, scrollable tiles, ribbon).".to_owned());
            for a in get_list(nav, "axes") {
                let glyphs: Vec<String> =
                    get_list(a, "glyphs").iter().map(|x| t(Some(x))).collect();
                let pairs = get_list(a, "pairs");
                let keys = if pairs.is_empty() {
                    String::new()
                } else {
                    format!(
                        "; keyboard {}",
                        pairs
                            .iter()
                            .map(|p| match p {
                                Json::Array(x) => x
                                    .iter()
                                    .map(|y| match y {
                                        Json::Null => String::new(),
                                        o => t(Some(o)),
                                    })
                                    .collect::<Vec<_>>()
                                    .join(" / "),
                                other => t(Some(other)),
                            })
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                };
                let role = a.get("role").filter(|v| truthy(Some(v)));
                l.push(format!(
                    "- Axis {} ({}): gamepad {}{keys}.",
                    t(a.get("id")),
                    role.map_or_else(|| "tabs".to_owned(), |r| t(Some(r))),
                    glyphs.join(" + ")
                ));
            }
            let nn = get_list(nav, "notNavigation");
            if !nn.is_empty() {
                l.push(format!(
                    "- Labels that are not navigation on these keys: {}.",
                    nn.iter().map(|x| t(Some(x))).collect::<Vec<_>>().join(", ")
                ));
            }
            if let Some(note) = nav.get("note").filter(|v| truthy(Some(v))) {
                l.push(format!("- Note: {}", t(Some(note))));
            }
        }
        None => l.push("- No navigation rules in the project (rules/navigation.json).".to_owned()),
    }
    l.push(String::new());
    l.push("TOKENS (CSS variable = value)".to_owned());
    match tokens {
        None => l.push("- No token registry (tokens/tokens.json).".to_owned()),
        Some(tk) => {
            for g in GROUPS {
                let list = tk
                    .get("groups")
                    .and_then(|x| x.get(g))
                    .and_then(Json::as_array)
                    .map_or(&[][..], Vec::as_slice);
                if list.is_empty() {
                    continue;
                }
                l.push(format!("- {g}: {} tokens", list.len()));
                for x in list {
                    l.push(format!(
                        "  var({}) = {}",
                        css_var_name(&t(x.get("name"))),
                        t(x.get("value"))
                    ));
                }
            }
        }
    }
    l.push(String::new());
    l.push("COMPONENTS (template id, size in design pixels, props)".to_owned());
    if components.is_empty() {
        l.push("- No component template (components/components.json).".to_owned());
    }
    for c in components {
        let size = c
            .get("recipe")
            .filter(|v| truthy(Some(v)))
            .and_then(|r| r.get("size"))
            .filter(|v| truthy(Some(v)))
            .map_or_else(String::new, |sz| {
                let g = |i: usize| {
                    sz.as_array()
                        .and_then(|a| a.get(i))
                        .and_then(Json::as_f64)
                        .unwrap_or(f64::NAN)
                };
                format!(", {} x {}", n(js::js_round(g(0))), n(js::js_round(g(1))))
            });
        let props = get_list(c, "props");
        let props = if props.is_empty() {
            String::new()
        } else {
            format!(
                ", props {}",
                props
                    .iter()
                    .take(8)
                    .map(|p| format!("{} ({})", t(p.get("name")), t(p.get("kind"))))
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        };
        let cand = if jsonv::get_str(c, "status") == Some("candidate") {
            " [candidate]"
        } else {
            ""
        };
        l.push(format!(
            "- tpl-{}: {}{size}{props}{cand}",
            t(c.get("id")),
            t(c.get("title"))
        ));
    }
    comment_safe(&l.join("\n"))
}

/// `-->` must never appear inside the comment: `--` before `>` becomes `- -`, `<!--` becomes
/// `< !--`.
fn comment_safe(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        let rest = s.get(i..).unwrap_or("");
        if rest.starts_with("-->") {
            out.push_str("- -");
            i += 2;
            continue;
        }
        let Some(c) = rest.chars().next() else { break };
        out.push(c);
        i += c.len_utf8();
    }
    out.replace("<!--", "< !--")
}

/// Style element content: `</style` cannot end the element early.
fn style_safe(css: &str) -> String {
    let mut out = String::with_capacity(css.len());
    let lower = css.to_ascii_lowercase();
    let mut last = 0;
    let mut from = 0;
    while let Some(k) = lower.get(from..).and_then(|t| t.find("</style")) {
        let at = from + k;
        out.push_str(css.get(last..at).unwrap_or(""));
        out.push_str("<\\/");
        last = at + 2;
        from = at + 2;
    }
    out.push_str(css.get(last..).unwrap_or(""));
    out
}

/// A built kit.
#[derive(Debug, Clone)]
pub struct Kit {
    /// The page (ASCII).
    pub html: String,
    /// Fonts.
    pub fonts: Fonts,
    /// Token count.
    pub tokens: usize,
    /// Components used, mapped, candidates.
    pub components: (usize, usize, usize),
    /// Grid line counts.
    pub grid: Option<(usize, usize)>,
    /// Asset counts.
    pub assets: AssetStats,
}

/// Builds the kit (`buildKit`).
#[allow(clippy::too_many_lines)]
pub fn build_kit(project: &Project, all_fonts: bool, candidates: bool, date: &str) -> Result<Kit> {
    let stage = &project.m().stage;
    let dim = |v: Option<f64>, d: f64| v.filter(|x| *x != 0.0 && !x.is_nan()).unwrap_or(d);
    let design = (
        dim(stage.design_width, 1920.0),
        dim(stage.design_height, 1080.0),
    );
    let styles = read_styles(project)?;
    let tokens = project.read_json_quiet("tokens/tokens.json");
    let reg = project.read_json_quiet("components/components.json");
    let rules = project.rules_dir();
    let grid_raw = project.read_json_quiet(&format!("{rules}/grid.json"));
    let grid = normalize_grid(grid_raw.as_ref());
    let nav = project.read_json_quiet(&format!("{rules}/navigation.json"));
    let mut res = Resolver {
        project,
        cache: HashMap::new(),
        stats: AssetStats::default(),
    };
    let fonts = font_faces(project, &styles, all_fonts)?;
    let comps: Vec<&Json> = reg
        .as_ref()
        .map(|r| get_list(r, "components"))
        .unwrap_or(&[])
        .iter()
        .filter(|c| {
            truthy(c.get("template"))
                && (candidates || jsonv::get_str(c, "status") == Some("mapped"))
        })
        .collect();
    let mut tpls: Vec<(&Json, String)> = Vec::new();
    let mut classes: Vec<String> = Vec::new();
    for c in comps {
        let name = jsonv::js_string(c.get("template"));
        let Ok(Some(b)) = project.read(&format!("components/{name}"), MAX_SOURCE_FILE) else {
            continue;
        };
        let clean = sanitize_html(&latin1(&b));
        let html = rewrite_assets(js::js_trim(&clean), &mut res);
        classes_of(&html, &mut classes);
        tpls.push((c, html));
    }
    let used: Vec<&Json> = tpls.iter().map(|x| x.0).collect();
    let all_css: String = styles
        .iter()
        .map(|x| x.1.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let root_vars: String = js::re(r":root\s*\{[^}]*\}")
        .find_iter(&all_css)
        .map(|m| m.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let no_faces = font_face_re().replace_all(&all_css, "");
    let read = embedded_reader(project);
    let comp_css = rewrite_assets(
        &restore_embedded(
            &format!("{root_vars}\n{}", css_rules_for(&no_faces, &classes)),
            &read,
        )?,
        &mut res,
    );
    let token_count;
    let token_css = match &tokens {
        None => {
            token_count = 0;
            String::new()
        }
        Some(tk) => {
            let mut lines = Vec::new();
            let mut count = 0;
            for g in GROUPS {
                for x in tk
                    .get("groups")
                    .and_then(|y| y.get(g))
                    .and_then(Json::as_array)
                    .map_or(&[][..], Vec::as_slice)
                {
                    count += 1;
                    let value = jsonv::js_string(x.get("value"));
                    let value = if g == "fontFamily" {
                        value
                            .split(',')
                            .map(|p| {
                                let tp = p.trim();
                                if [
                                    "serif",
                                    "sans-serif",
                                    "monospace",
                                    "cursive",
                                    "fantasy",
                                    "system-ui",
                                ]
                                .contains(&tp)
                                {
                                    tp.to_owned()
                                } else {
                                    format!("'{tp}'")
                                }
                            })
                            .collect::<Vec<_>>()
                            .join(", ")
                    } else {
                        value
                    };
                    lines.push(format!(
                        "  {}: {value};",
                        css_var_name(&jsonv::js_string(x.get("name")))
                    ));
                }
            }
            token_count = count;
            format!(":root{{\n{}\n}}", lines.join("\n"))
        }
    };
    let rules_block = rules_text(
        project.title(),
        grid.as_ref(),
        grid_raw.as_ref(),
        nav.as_ref(),
        tokens.as_ref(),
        &used,
        design,
    );
    let n = js::num;
    let grid_html: String = grid.as_ref().map_or_else(String::new, |g| {
        g.v.iter()
            .map(|x| format!("<i class=\"kit-gv\" style=\"left:{}px\"></i>", n(*x)))
            .chain(
                g.h.iter()
                    .map(|y| format!("<i class=\"kit-gh\" style=\"top:{}px\"></i>", n(*y))),
            )
            .collect()
    });
    let t = |v: Option<&Json>| jsonv::js_string(v);
    let tpl_html = tpls
        .iter()
        .map(|(c, h)| {
            format!(
                "<template id=\"tpl-{}\" data-title=\"{}\" data-status=\"{}\">{h}</template>",
                esc(&t(c.get("id"))),
                esc(&t(c.get("title"))),
                esc(&t(c.get("status")))
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let first = grid.as_ref().map_or((0.0, 0.0), |g| {
        (
            g.v.iter().copied().find(|x| *x > 0.0).unwrap_or(0.0),
            g.h.iter().copied().find(|y| *y > 0.0).unwrap_or(0.0),
        )
    });
    let options: String = used
        .iter()
        .map(|c| {
            format!(
                "<option value=\"{}\">{}{}</option>",
                esc(&t(c.get("id"))),
                esc(&t(c.get("title"))),
                if jsonv::get_str(c, "status") == Some("candidate") {
                    " (candidate)"
                } else {
                    ""
                }
            )
        })
        .collect();
    let (dw, dh) = (n(design.0), n(design.1));
    let (fx, fy) = (n(first.0), n(first.1));
    let html = format!(
        r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<!--
{rules_block}
-->
<title>{}: one-shot kit</title>
<meta name="generator" content="tux kit">
<meta name="kit-date" content="{}">
<style id="kit-fonts">
{}
</style>
<style id="kit-tokens">
{}
</style>
<style id="kit-components">
{}
</style>
<style id="kit-chrome">
html,body{{margin:0;height:100%;background:#0b0b0b;overflow:hidden}}
.kit-wrap{{position:fixed;inset:0;display:flex;align-items:center;justify-content:center}}
#kit-stage{{position:relative;width:{dw}px;height:{dh}px;flex:none;overflow:hidden;transform-origin:center center;background:#151515}}
#kit-screen{{position:absolute;inset:0}}
#kit-grid{{position:absolute;inset:0;pointer-events:none;z-index:2147483000}}
#kit-grid[hidden]{{display:none}}
#kit-grid .kit-gv{{position:absolute;top:0;bottom:0;width:1px;background:rgba(0,200,255,.35)}}
#kit-grid .kit-gh{{position:absolute;left:0;right:0;height:1px;background:rgba(255,80,200,.35)}}
#kit-bar{{position:fixed;left:8px;bottom:8px;z-index:2147483001;font:12px/1.4 system-ui,sans-serif;color:#ccc;background:rgba(0,0,0,.7);padding:4px 8px;border-radius:4px}}
#kit-bar select,#kit-bar button{{font:inherit}}
</style>
</head>
<body>
<div class="kit-wrap"><div id="kit-stage" data-design="{dw}x{dh}">
<section id="kit-screen" data-screen="example">
<!-- Example screen: empty on purpose. Build the screen here, in design pixels. The first grid cell starts at ({fx}, {fy}). -->
</section>
<div id="kit-grid">{grid_html}</div>
</div></div>
<div id="kit-bar">G: grid on/off. <select id="kit-tpl">{options}</select> <button id="kit-insert" type="button">Insert component</button></div>
{tpl_html}
<script id="kit-fit">
(function(){{
  var S = document.getElementById('kit-stage'), W = {dw}, H = {dh};
  function fit(){{ var k = Math.min(window.innerWidth / W, window.innerHeight / H); S.style.transform = 'scale(' + k + ')'; document.documentElement.style.setProperty('--kit-k', k); }}
  window.addEventListener('resize', fit); fit();
  var G = document.getElementById('kit-grid');
  window.addEventListener('keydown', function(e){{ if ((e.key === 'g' || e.key === 'G') && !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) G.hidden = !G.hidden; }});
  document.getElementById('kit-insert').addEventListener('click', function(){{
    var t = document.getElementById('tpl-' + document.getElementById('kit-tpl').value); if (!t) return;
    var n = t.content.firstElementChild.cloneNode(true);
    var box = document.createElement('div'); box.style.cssText = 'position:absolute;left:{fx}px;top:{fy}px';
    box.appendChild(n); document.getElementById('kit-screen').appendChild(box);
  }});
}})();
</script>
</body></html>
"#,
        esc(project.title()),
        esc(date),
        style_safe(&fonts.css),
        style_safe(&token_css),
        style_safe(&comp_css),
    );
    let out = ascii(&html);
    let mapped = used
        .iter()
        .filter(|c| jsonv::get_str(c, "status") == Some("mapped"))
        .count();
    Ok(Kit {
        html: out,
        fonts,
        tokens: token_count,
        components: (used.len(), mapped, used.len() - mapped),
        grid: grid.as_ref().map(|g| (g.v.len(), g.h.len())),
        assets: res.stats,
    })
}

static_re!(net_url_re, r#"(?i)\b(?:https?|wss?|ftp)://[^\s"'<>)]+"#);

/// Text checks of a kit (`checkKit`): no network URL, ASCII only, required parts present.
pub fn check_kit(html: &str) -> Vec<String> {
    let mut problems = Vec::new();
    if html
        .bytes()
        .any(|b| !(b == 9 || b == 10 || b == 13 || (0x20..=0x7e).contains(&b)))
    {
        problems.push("non-ASCII byte".to_owned());
    }
    // An XML namespace (SVG, XLink) is a name, not a request.
    let urls: Vec<&str> = net_url_re()
        .find_iter(html)
        .map(|m| m.as_str())
        .filter(|u| {
            let l = u.to_ascii_lowercase();
            !(l.starts_with("http://www.w3.org/") || l.starts_with("https://www.w3.org/"))
        })
        .collect();
    if !urls.is_empty() {
        problems.push(format!(
            "network URL(s): {}",
            urls.iter().take(5).copied().collect::<Vec<_>>().join(", ")
        ));
    }
    for (k, needle) in [
        ("rules block", "RULES FOR THE MODEL"),
        ("stage", "id=\"kit-stage\""),
        ("grid", "id=\"kit-grid\""),
        ("example screen", "id=\"kit-screen\""),
        ("fit code", "id=\"kit-fit\""),
    ] {
        if !html.contains(needle) {
            problems.push(format!("missing {k}"));
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patterns_compile() {
        let _ = (
            css_url_re(),
            attr_url_re(),
            font_url_re(),
            font_face_re(),
            font_family_re(),
        );
        let _ = (
            italic_re(),
            class_attr_re(),
            comment_re(),
            rule_re(),
            open_tag_re(),
        );
        let _ = (void_tag_re(), on_attr_re(), js_url_re(), net_url_re());
    }

    #[test]
    fn sanitize_removes_active_content() {
        let h = "<div onclick=\"x()\"><script>alert(1)</SCRIPT ><img src=\"javascript:x\"><frameset></frameset><p>ok</p><link rel=x></div>";
        assert_eq!(sanitize_html(h), "<div><img><p>ok</p></div>");
        assert_eq!(sanitize_html("<script>never closed"), "never closed");
    }

    #[test]
    fn comment_and_style_cannot_be_closed() {
        assert_eq!(
            comment_safe("a --> b <!-- c --->"),
            "a - -> b < !-- c -- ->"
        );
        assert_eq!(style_safe("a{}</STYLE><script>"), "a{}<\\/STYLE><script>");
    }

    #[test]
    fn css_rules_by_class() {
        let css = "/* .a{} */ .a{color:red} .ab{x:1} @media (x){ .b > i { y: 2 } }";
        assert_eq!(
            css_rules_for(css, &["a".to_owned(), "b".to_owned()]),
            ".a{color:red}\n.b > i{y: 2}"
        );
    }

    #[test]
    fn names() {
        assert_eq!(css_var_name("color.gray 5"), "--color-gray-5");
        assert_eq!(ascii("a\u{e9}\u{1F600}"), "a&#233;&#55357;&#56832;");
        assert_eq!(decode_uri("a%20b%2F").as_deref(), Some("a b%2F"));
    }
}
