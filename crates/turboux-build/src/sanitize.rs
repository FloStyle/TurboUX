//! Cleaner of component templates (`sanitizeTemplate` of `tux/lib/overrides.mjs`).
//!
//! A template is HTML that the page clones into the stage in Edit mode (`live-contract.md` 9.2).
//! The reference cleans it with regular expressions that remove what is known to be bad (a
//! deny list). This port is an ALLOW list over a small tokenizer of its own:
//!
//! - an element is kept only when its name is a known presentational HTML or SVG element;
//!   `script`, `style`, `iframe`, `object`, `embed`, `template`, `noscript`, `textarea`,
//!   `title`, `math` and the frame elements go with their content; any other element loses its
//!   tags and keeps its content;
//! - an attribute is kept only when its name is in a known list (or `data-*`, `aria-*`), it is
//!   not an event handler, and its value is not a script URL (`javascript:`, `vbscript:`,
//!   `data:text/html`, `expression(`, entity tricks included); a URL attribute accepts only
//!   `http`, `https`, `mailto`, `tel`, relative URLs and image, font, audio and video `data:`;
//! - comments, `<!...>` and `<?...>` are removed;
//! - the passes repeat until the text is stable, so a removal cannot join two pieces into a new
//!   tag; when it is not stable after 8 passes, every `<` becomes `&lt;`.
//!
//! A tokenizer of our own instead of a parser crate: it is small and bounded, and it keeps the
//! source text of what it keeps, so a clean template comes out with the bytes of the reference
//! (the reference also writes `<br/>` as `<br />` and removes the space before `>`). A tree
//! parser and serializer (`html5ever`) would rewrite every template and add a large dependency.

/// Elements that are kept (lower case).
const ELEMENTS: &[&str] = &[
    // HTML
    "a",
    "abbr",
    "address",
    "article",
    "aside",
    "audio",
    "b",
    "bdi",
    "bdo",
    "blockquote",
    "br",
    "button",
    "canvas",
    "caption",
    "center",
    "cite",
    "code",
    "col",
    "colgroup",
    "data",
    "dd",
    "del",
    "details",
    "dfn",
    "div",
    "dl",
    "dt",
    "em",
    "fieldset",
    "figcaption",
    "figure",
    "font",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hgroup",
    "hr",
    "i",
    "img",
    "input",
    "ins",
    "kbd",
    "label",
    "legend",
    "li",
    "main",
    "mark",
    "meter",
    "nav",
    "ol",
    "optgroup",
    "option",
    "output",
    "p",
    "picture",
    "pre",
    "progress",
    "q",
    "rp",
    "rt",
    "ruby",
    "s",
    "samp",
    "section",
    "small",
    "source",
    "span",
    "strike",
    "strong",
    "sub",
    "summary",
    "sup",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "time",
    "tr",
    "track",
    "u",
    "ul",
    "var",
    "video",
    "wbr",
    // SVG
    "svg",
    "g",
    "defs",
    "symbol",
    "path",
    "rect",
    "circle",
    "ellipse",
    "line",
    "polyline",
    "polygon",
    "text",
    "tspan",
    "lineargradient",
    "radialgradient",
    "stop",
    "clippath",
    "mask",
    "pattern",
    "image",
    "desc",
    "filter",
    "fegaussianblur",
    "feoffset",
    "feblend",
    "fecolormatrix",
    "feflood",
    "fecomposite",
    "femerge",
    "femergenode",
    "fedropshadow",
];

/// Elements removed with their content.
const DROP_WITH_CONTENT: &[&str] = &[
    "script",
    "style",
    "iframe",
    "object",
    "embed",
    "applet",
    "frame",
    "frameset",
    "noembed",
    "noframes",
    "noscript",
    "template",
    "textarea",
    "title",
    "xmp",
    "plaintext",
    "math",
    "select",
];

/// Attributes that are kept (lower case), besides `data-*` and `aria-*`.
const ATTRIBUTES: &[&str] = &[
    // global
    "id",
    "class",
    "style",
    "title",
    "lang",
    "dir",
    "role",
    "hidden",
    "tabindex",
    "translate",
    "draggable",
    // links and media
    "href",
    "target",
    "rel",
    "download",
    "hreflang",
    "type",
    "name",
    "src",
    "srcset",
    "sizes",
    "alt",
    "width",
    "height",
    "loading",
    "decoding",
    "poster",
    "controls",
    "autoplay",
    "loop",
    "muted",
    "playsinline",
    "preload",
    "media",
    "kind",
    "srclang",
    "label",
    "default",
    // tables, lists, text
    "colspan",
    "rowspan",
    "headers",
    "scope",
    "span",
    "datetime",
    "cite",
    "start",
    "reversed",
    "value",
    "open",
    "align",
    "valign",
    "color",
    "face",
    "size",
    // forms (display only: no action attribute is kept)
    "placeholder",
    "checked",
    "disabled",
    "readonly",
    "min",
    "max",
    "step",
    "for",
    "multiple",
    "selected",
    "low",
    "high",
    "optimum",
    // SVG
    "viewbox",
    "preserveaspectratio",
    "xmlns",
    "xmlns:xlink",
    "xlink:href",
    "version",
    "x",
    "y",
    "x1",
    "x2",
    "y1",
    "y2",
    "cx",
    "cy",
    "r",
    "rx",
    "ry",
    "d",
    "points",
    "fill",
    "fill-opacity",
    "fill-rule",
    "stroke",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "stroke-dasharray",
    "stroke-dashoffset",
    "stroke-opacity",
    "stroke-miterlimit",
    "opacity",
    "transform",
    "clip-path",
    "clip-rule",
    "mask",
    "filter",
    "offset",
    "stop-color",
    "stop-opacity",
    "gradientunits",
    "gradienttransform",
    "spreadmethod",
    "fx",
    "fy",
    "fr",
    "font-size",
    "font-family",
    "font-weight",
    "font-style",
    "text-anchor",
    "dominant-baseline",
    "alignment-baseline",
    "letter-spacing",
    "word-spacing",
    "text-decoration",
    "vector-effect",
    "patternunits",
    "patterncontentunits",
    "patterntransform",
    "maskunits",
    "maskcontentunits",
    "clippathunits",
    "visibility",
    "display",
    "overflow",
    "stddeviation",
    "dx",
    "dy",
    "in",
    "in2",
    "result",
    "mode",
    "values",
    "flood-color",
    "flood-opacity",
    "operator",
    "k1",
    "k2",
    "k3",
    "k4",
    "paint-order",
    "shape-rendering",
    "image-rendering",
    "color-interpolation-filters",
    "textlength",
    "lengthadjust",
    "pathlength",
    "focusable",
];

/// Attributes whose value is a URL.
const URL_ATTRIBUTES: &[&str] = &["href", "src", "srcset", "poster", "xlink:href", "cite"];

/// Passes before the cleaner gives up and escapes every `<`.
const MAX_PASSES: usize = 8;

fn is_ws(b: u8) -> bool {
    matches!(b, b'\t' | b'\n' | 0x0c | b'\r' | b' ')
}

/// `decodeEntities` of the reference: numeric character references and the named forms of
/// `:`, tab and line feed that hide a scheme.
#[allow(clippy::many_single_char_names)] // Byte scanner: i, j, k are offsets, b, c bytes.
fn decode_entities(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < b.len() {
        if b.get(i) == Some(&b'&') {
            if b.get(i + 1) == Some(&b'#') {
                let hex = matches!(b.get(i + 2), Some(b'x' | b'X'));
                let start = if hex { i + 3 } else { i + 2 };
                let mut j = start;
                let mut v: u32 = 0;
                while let Some(&c) = b.get(j) {
                    let d = if hex {
                        char::from(c).to_digit(16)
                    } else {
                        char::from(c).to_digit(10)
                    };
                    let Some(d) = d else { break };
                    v = (v.wrapping_mul(if hex { 16 } else { 10 }).wrapping_add(d)) & 0xffff;
                    j += 1;
                }
                if j > start {
                    out.push(char::from_u32(v).unwrap_or('\u{fffd}'));
                    i = if b.get(j) == Some(&b';') { j + 1 } else { j };
                    continue;
                }
            }
            let rest = s.get(i..).unwrap_or("").to_ascii_lowercase();
            for (name, rep) in [("&colon;", ":"), ("&tab;", ""), ("&newline;", "")] {
                if rest.starts_with(name) {
                    out.push_str(rep);
                    i += name.len();
                    break;
                }
            }
            if rest.starts_with("&colon;")
                || rest.starts_with("&tab;")
                || rest.starts_with("&newline;")
            {
                continue;
            }
        }
        let ch = s
            .get(i..)
            .and_then(|r| r.chars().next())
            .unwrap_or('\u{fffd}');
        out.push(ch);
        i += ch.len_utf8().max(1);
    }
    out
}

/// The value made comparable: entities decoded, control characters and spaces removed, lower
/// case.
fn comparable(v: &str) -> String {
    decode_entities(v)
        .chars()
        .filter(|&c| (c as u32) > 0x20 && c != '\u{7f}' && !crate::js::is_space(c))
        .collect::<String>()
        .to_lowercase()
}

/// True when an attribute value would run code (`badUrlValue` of the reference): a
/// `javascript:`, `vbscript:` or `livescript:` URL, a `data:text/html` URL, or a style with
/// `expression(` or a script URL inside `url(`.
pub fn bad_url_value(v: &str) -> bool {
    let s = comparable(v);
    s.starts_with("javascript:")
        || s.starts_with("vbscript:")
        || s.starts_with("livescript:")
        || s.starts_with("data:text/html")
        || s.contains("javascript:")
        || s.contains("expression(")
        || s.contains("url(javascript")
        || s.contains("url('javascript")
        || s.contains("url(\"javascript")
        || s.contains("url(vbscript")
        || s.contains("url('vbscript")
        || s.contains("url(\"vbscript")
        || s.contains("behavior:")
        || s.contains("-moz-binding")
        || s.contains("@import")
}

/// True when a URL attribute value is allowed: no scheme, or an allowed scheme.
fn url_allowed(v: &str) -> bool {
    let s = comparable(v);
    let scheme_end = s.find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')));
    let Some(i) = scheme_end else { return true };
    if s.as_bytes().get(i) != Some(&b':')
        || i == 0
        || !s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
    {
        return true;
    }
    let scheme = s.get(..i).unwrap_or("");
    match scheme {
        "http" | "https" | "mailto" | "tel" => true,
        "data" => ["data:image/", "data:font/", "data:audio/", "data:video/"]
            .iter()
            .any(|p| s.starts_with(p)),
        _ => false,
    }
}

struct Attr {
    /// Space before the attribute.
    ws: (usize, usize),
    /// The attribute text (name, `=` and value).
    raw: (usize, usize),
    /// The name.
    name: (usize, usize),
    /// The value without its quotes, and the quote.
    value: Option<((usize, usize), Option<u8>)>,
}

struct Tag {
    name: (usize, usize),
    attrs: Vec<Attr>,
    self_closing: bool,
    /// Offset after the `>`.
    end: usize,
}

/// Parses a start or end tag from the byte after `<` (or `</`). `None` at the end of the input
/// before `>`.
fn parse_tag(b: &[u8], name_start: usize) -> Option<Tag> {
    let mut j = name_start;
    while b
        .get(j)
        .is_some_and(|&c| !is_ws(c) && c != b'/' && c != b'>')
    {
        j += 1;
    }
    let name = (name_start, j);
    let mut attrs = Vec::new();
    loop {
        let ws_start = j;
        while b.get(j).is_some_and(|&c| is_ws(c)) {
            j += 1;
        }
        let ws = (ws_start, j);
        match b.get(j)? {
            b'>' => {
                return Some(Tag {
                    name,
                    attrs,
                    self_closing: false,
                    end: j + 1,
                });
            }
            b'/' => {
                if b.get(j + 1) == Some(&b'>') {
                    return Some(Tag {
                        name,
                        attrs,
                        self_closing: true,
                        end: j + 2,
                    });
                }
                j += 1;
                continue;
            }
            _ => {}
        }
        let n0 = j;
        j += 1;
        while b
            .get(j)
            .is_some_and(|&c| !is_ws(c) && c != b'/' && c != b'>' && c != b'=')
        {
            j += 1;
        }
        let name_r = (n0, j);
        let mut k = j;
        while b.get(k).is_some_and(|&c| is_ws(c)) {
            k += 1;
        }
        let mut value = None;
        if b.get(k) == Some(&b'=') {
            k += 1;
            while b.get(k).is_some_and(|&c| is_ws(c)) {
                k += 1;
            }
            match b.get(k) {
                Some(&q) if q == b'"' || q == b'\'' => {
                    let close = b.get(k + 1..)?.iter().position(|&c| c == q)? + k + 1;
                    value = Some(((k + 1, close), Some(q)));
                    j = close + 1;
                }
                Some(_) => {
                    let s = k;
                    while b.get(k).is_some_and(|&c| !is_ws(c) && c != b'>') {
                        k += 1;
                    }
                    value = Some(((s, k), None));
                    j = k;
                }
                None => return None,
            }
        }
        attrs.push(Attr {
            ws,
            raw: (n0, j),
            name: name_r,
            value,
        });
    }
}

fn lower(b: &[u8], r: (usize, usize)) -> String {
    String::from_utf8_lossy(b.get(r.0..r.1).unwrap_or(&[])).to_ascii_lowercase()
}

fn text(b: &[u8], r: (usize, usize)) -> &str {
    std::str::from_utf8(b.get(r.0..r.1).unwrap_or(&[])).unwrap_or("")
}

fn attr_name_ok(n: &str) -> bool {
    let b = n.as_bytes();
    b.first()
        .is_some_and(|c| c.is_ascii_lowercase() || *c == b'_' || *c == b':')
        && b.iter().all(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'_' | b':' | b'.' | b'-')
        })
}

fn keep_attr(b: &[u8], a: &Attr) -> bool {
    let n = lower(b, a.name);
    if !attr_name_ok(&n)
        || n.starts_with("on")
        || matches!(n.as_str(), "srcdoc" | "formaction" | "action")
    {
        return false;
    }
    if !(ATTRIBUTES.contains(&n.as_str()) || n.starts_with("data-") || n.starts_with("aria-")) {
        return false;
    }
    if let Some((r, _)) = a.value {
        let v = text(b, r);
        if bad_url_value(v) {
            return false;
        }
        if URL_ATTRIBUTES.contains(&n.as_str()) && !url_allowed(v) {
            return false;
        }
    }
    true
}

/// Writes an attribute. An unquoted value with a quote, `=`, `<`, `>` or a backtick is written
/// in double quotes, so the output always has one reading.
#[allow(clippy::many_single_char_names)] // b: the text, a: the attribute, r: a range, v: the value.
fn write_attr(b: &[u8], a: &Attr, out: &mut String) {
    let ws = text(b, a.ws);
    out.push_str(if ws.is_empty() { " " } else { ws });
    let Some((r, quote)) = a.value else {
        out.push_str(text(b, a.raw));
        return;
    };
    let v = text(b, r);
    let odd_unquoted =
        quote.is_none() && v.bytes().any(|c| matches!(c, b'"' | b'\'' | b'=' | b'`'));
    if !odd_unquoted && !v.contains(['<', '>']) {
        out.push_str(text(b, a.raw));
        return;
    }
    // A value with markup characters is written in double quotes with "<", ">" and the quote
    // as character references: the same value for the browser, no tag text in the output.
    out.push_str(text(b, a.name));
    out.push_str("=\"");
    for c in v.chars() {
        match c {
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// Offset after the end tag of `name` from `from`, or the end of the input.
fn skip_element(b: &[u8], from: usize, name: &str) -> usize {
    let mut i = from;
    while let Some(k) = b.get(i..).and_then(|r| r.iter().position(|&c| c == b'<')) {
        let at = i + k;
        if b.get(at + 1) == Some(&b'/')
            && b.get(at + 2..at + 2 + name.len())
                .is_some_and(|s| s.eq_ignore_ascii_case(name.as_bytes()))
            && b.get(at + 2 + name.len())
                .is_none_or(|&c| is_ws(c) || c == b'/' || c == b'>')
        {
            return b
                .get(at..)
                .and_then(|r| r.iter().position(|&c| c == b'>'))
                .map_or(b.len(), |e| at + e + 1);
        }
        i = at + 1;
    }
    b.len()
}

/// One pass of the cleaner.
#[allow(clippy::many_single_char_names)] // Byte scanner: i, j, k are offsets, b, c bytes.
fn pass(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < b.len() {
        let Some(k) = b.get(i..).and_then(|r| r.iter().position(|&c| c == b'<')) else {
            out.push_str(text(b, (i, b.len())));
            break;
        };
        out.push_str(text(b, (i, i + k)));
        i += k;
        let next = b.get(i + 1).copied();
        if b.get(i + 1..i + 4) == Some(b"!--") {
            i = crate::legacy_html::find(b, i + 4, b"-->").map_or(b.len(), |e| e + 3);
            continue;
        }
        match next {
            Some(b'!' | b'?') => {
                i = b
                    .get(i..)
                    .and_then(|r| r.iter().position(|&c| c == b'>'))
                    .map_or(b.len(), |e| i + e + 1);
            }
            Some(b'/') => {
                if b.get(i + 2).is_some_and(u8::is_ascii_alphabetic) {
                    let Some(t) = parse_tag(b, i + 2) else {
                        break;
                    };
                    let name = lower(b, t.name);
                    if ELEMENTS.contains(&name.as_str()) {
                        out.push_str("</");
                        out.push_str(text(b, t.name));
                        out.push('>');
                    }
                    i = t.end;
                } else {
                    // "</>" and "</ x>" are not tags; a browser drops them.
                    i = b
                        .get(i..)
                        .and_then(|r| r.iter().position(|&c| c == b'>'))
                        .map_or(b.len(), |e| i + e + 1);
                }
            }
            Some(c) if c.is_ascii_alphabetic() => {
                let Some(t) = parse_tag(b, i + 1) else {
                    break;
                };
                let name = lower(b, t.name);
                if DROP_WITH_CONTENT.contains(&name.as_str()) {
                    i = if t.self_closing && name != "script" {
                        t.end
                    } else {
                        skip_element(b, t.end, &name)
                    };
                    continue;
                }
                if ELEMENTS.contains(&name.as_str()) {
                    out.push('<');
                    out.push_str(text(b, t.name));
                    for a in &t.attrs {
                        if keep_attr(b, a) {
                            write_attr(b, a, &mut out);
                        } else {
                            // The reference removes the attribute and one space before it.
                            let ws = text(b, a.ws);
                            out.push_str(ws.get(..ws.len().saturating_sub(1)).unwrap_or(""));
                        }
                    }
                    out.push_str(if t.self_closing { " />" } else { ">" });
                }
                i = t.end;
            }
            _ => {
                out.push('<');
                i += 1;
            }
        }
    }
    out
}

/// Cleans the HTML of a component template. See the module documentation for the rules. The
/// result is trimmed.
pub fn sanitize_template(html: &str) -> String {
    let mut s = html.to_owned();
    let mut stable = false;
    for _ in 0..MAX_PASSES {
        let next = pass(&s);
        if next == s {
            stable = true;
            break;
        }
        s = next;
    }
    if !stable {
        s = s.replace('<', "&lt;");
    }
    crate::js::trim(&s).to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_template_keeps_its_text() {
        let t = "\n<div class=\"badge\" style=\"left:1px\"><svg viewBox=\"0 0 10 10\"><path d=\"M0 0\"/></svg><br/><img src=\"img/a.png\" alt=\"\" ></div>\n";
        assert_eq!(
            sanitize_template(t),
            "<div class=\"badge\" style=\"left:1px\"><svg viewBox=\"0 0 10 10\"><path d=\"M0 0\" /></svg><br /><img src=\"img/a.png\" alt=\"\"></div>"
        );
    }

    #[test]
    fn reference_example() {
        assert_eq!(
            sanitize_template("<div class=\"badge\" onclick=\"x()\"><span data-tux-prop=\"label\">New</span><script>alert(1)</script></div>"),
            "<div class=\"badge\"><span data-tux-prop=\"label\">New</span></div>"
        );
    }
}
