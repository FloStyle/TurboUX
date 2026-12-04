//! Token registry (`live-contract.md` 9.1). The registry is DERIVED from the project sources: it
//! never rewrites them. One scanner serves the extract command and the lint rule, so a value
//! that the extract saw is always a known value for the lint.
//!
//! Sources are read as latin1 (one character per byte), as the reference does, so the match
//! positions and line numbers are byte positions. The patterns are the patterns of the
//! reference, written for the `regex` crate; the one lookahead (`#abc` not followed by a name
//! character) is a hand-written check.
//!
//! Limits: the scan is text based. Values built at run time (string concatenation) are not seen.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::bytes::Regex as BytesRegex;
use regex::Regex;
use turboux_core::json::Json;

use crate::golden::Golden;
use crate::js::{self, Obj};

/// Token groups, in output order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Group {
    /// Colors (hex and functions).
    Color,
    /// Font sizes.
    FontSize,
    /// Border radii.
    Radius,
    /// Font families.
    FontFamily,
}

impl Group {
    /// The four groups in output order.
    pub const ALL: [Group; 4] = [
        Group::Color,
        Group::FontSize,
        Group::Radius,
        Group::FontFamily,
    ];

    /// Name of the group in the files (`fontSize`).
    pub fn name(self) -> &'static str {
        match self {
            Group::Color => "color",
            Group::FontSize => "fontSize",
            Group::Radius => "radius",
            Group::FontFamily => "fontFamily",
        }
    }

    fn index(self) -> usize {
        match self {
            Group::Color => 0,
            Group::FontSize => 1,
            Group::Radius => 2,
            Group::FontFamily => 3,
        }
    }
}

/// Registry file name.
pub const TOKENS_FILE: &str = "tokens/tokens.json";

fn compile(p: &str) -> BytesRegex {
    #[allow(clippy::unwrap_used)] // Constant patterns, compiled by the unit tests.
    BytesRegex::new(p).unwrap()
}

fn sp() -> &'static str {
    js::LATIN1_SPACE_CLASS
}

fn func_re() -> &'static BytesRegex {
    static R: OnceLock<BytesRegex> = OnceLock::new();
    R.get_or_init(|| {
        compile(&format!(
            r"(?i-u)\b(?:rgba?|hsla?)\([{s}]*-?[0-9.]+%?(?:[{s}]*[,/{s}][{s}]*-?[0-9.]+(?:%|deg)?){{2,3}}[{s}]*\)",
            s = sp()
        ))
    })
}

fn font_size_re() -> &'static BytesRegex {
    static R: OnceLock<BytesRegex> = OnceLock::new();
    R.get_or_init(|| {
        compile(&format!(
            r#"(?-u)(?:font-size[{s}]*:[{s}]*|fontSize[{s}]*[:=][{s}]*['"`]?)([0-9]+(?:\.[0-9]+)?)(px|rem|em|pt|vw|vh)?"#,
            s = sp()
        ))
    })
}

fn font_short_re() -> &'static BytesRegex {
    static R: OnceLock<BytesRegex> = OnceLock::new();
    R.get_or_init(|| {
        compile(&format!(
            r"(?-u)\bfont[{s}]*:[{s}]*(?:[a-z\-]+[{s}]+|[0-9]{{3}}[{s}]+)*?([0-9]+(?:\.[0-9]+)?)px",
            s = sp()
        ))
    })
}

fn radius_re() -> &'static BytesRegex {
    static R: OnceLock<BytesRegex> = OnceLock::new();
    R.get_or_init(|| {
        compile(&format!(
            r#"(?-u)(?:border-radius[{s}]*:[{s}]*|borderRadius[{s}]*[:=][{s}]*['"`]?)([^;}}\n'"`!]+)"#,
            s = sp()
        ))
    })
}

fn family_re() -> &'static BytesRegex {
    static R: OnceLock<BytesRegex> = OnceLock::new();
    R.get_or_init(|| {
        compile(&format!(
            r#"(?-u)(?:font-family[{s}]*:[{s}]*|fontFamily[{s}]*[:=][{s}]*['"`]?)([^;}}\n]+)"#,
            s = sp()
        ))
    })
}

fn style_attr_re() -> &'static BytesRegex {
    static R: OnceLock<BytesRegex> = OnceLock::new();
    R.get_or_init(|| compile(&format!(r#"(?-u)\bstyle[{s}]*=[{s}]*\\?["'`]"#, s = sp())))
}

fn unicode(p: &str) -> Regex {
    #[allow(clippy::unwrap_used)] // Constant patterns, compiled by the unit tests.
    Regex::new(p).unwrap()
}

/// Positions of the hex colors (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`) not followed by a name
/// character: `/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/g`.
pub fn hex_matches(text: &[u8]) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut i = 0;
    while let Some(off) = text
        .get(i..)
        .and_then(|t| t.iter().position(|&b| b == b'#'))
    {
        let at = i + off;
        let run = text.get(at + 1..).map_or(0, |t| {
            t.iter().take_while(|b| b.is_ascii_hexdigit()).count()
        });
        let next = text.get(at + 1 + run).copied();
        let name_char = next.is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if matches!(run, 3 | 4 | 6 | 8) && !name_char {
            out.push((at, at + 1 + run));
            i = at + 1 + run;
        } else {
            i = at + 1;
        }
    }
    out
}

/// True when the match at `at` sits in a custom property definition (`--x: #fff`): that is a
/// token, not a use.
pub fn in_token_definition(text: &[u8], at: usize) -> bool {
    let head = text.get(..at).unwrap_or(text);
    let from = head
        .iter()
        .rposition(|&b| b == b';' || b == b'{' || b == b'\n')
        .map_or(0, |p| p + 1);
    let seg = text.get(from..at).unwrap_or(&[]);
    let mut i = seg.iter().take_while(|&&b| js::is_latin1_space(b)).count();
    if seg.get(i..i + 2) != Some(b"--") {
        return false;
    }
    i += 2;
    let name = seg.get(i..).map_or(0, |t| {
        t.iter()
            .take_while(|&&b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            .count()
    });
    if name == 0 {
        return false;
    }
    i += name;
    i += seg.get(i..).map_or(0, |t| {
        t.iter().take_while(|&&b| js::is_latin1_space(b)).count()
    });
    seg.get(i) == Some(&b':')
}

/// Line numbers of byte positions, built once per text.
#[derive(Debug)]
pub struct Lines {
    starts: Vec<usize>,
}

impl Lines {
    /// Indexes the line starts of a text.
    pub fn new(text: &[u8]) -> Self {
        let mut starts = Vec::with_capacity(text.len() / 40 + 1);
        starts.push(0);
        starts.extend(
            text.iter()
                .enumerate()
                .filter(|(_, &b)| b == b'\n')
                .map(|(i, _)| i + 1),
        );
        Lines { starts }
    }

    /// The 1-based line of a byte position.
    pub fn line_of(&self, at: usize) -> usize {
        self.starts.partition_point(|&s| s <= at)
    }
}

// ------------------------------------------------------------------ normalization

fn zero_dot_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| unicode(r"(^|[,(/])0\."))
}

/// `normColor`: trimmed, lower case, no white space, `0.5` written `.5` after `(`, `,` or `/`.
pub fn norm_color(v: &str) -> String {
    let lower = js::trim(v).to_lowercase();
    let squeezed: String = lower.chars().filter(|&c| !js::is_space(c)).collect();
    zero_dot_re().replace_all(&squeezed, "$1.").into_owned()
}

/// `normSize`: `String(Number(num)) + (unit || 'px')`.
pub fn norm_size(num: &str, unit: &str) -> String {
    let unit = if unit.is_empty() { "px" } else { unit };
    format!("{}{unit}", js::num_text(js::number(num)))
}

fn radius_shape_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| unicode(r"^(?:-?[0-9.]+(?:px|%|em|rem)?)(?: -?[0-9.]+(?:px|%|em|rem)?){0,3}$"))
}

/// `normRadius`: one to four lengths, units kept, a zero written `0`, a bare number given `px`;
/// `None` for `var()`, `calc()`, keywords and other shapes.
pub fn norm_radius(v: &str) -> Option<String> {
    let lower = js::trim(v).to_lowercase();
    let mut s = String::with_capacity(lower.len());
    let mut in_space = false;
    for c in lower.chars() {
        if js::is_space(c) {
            if !in_space {
                s.push(' ');
            }
            in_space = true;
        } else {
            s.push(c);
            in_space = false;
        }
    }
    if s.is_empty()
        || ["var(", "calc(", "inherit", "initial", "unset", "${"]
            .iter()
            .any(|k| s.contains(k))
    {
        return None;
    }
    if !radius_shape_re().is_match(&s) {
        return None;
    }
    let parts: Vec<String> = s
        .split(' ')
        .map(|p| {
            let unit_char = |c: char| c.is_ascii_lowercase() || c == '%';
            if ["0", "0px", "0%", "0em", "0rem"].contains(&p) {
                "0".to_owned()
            } else if p.ends_with(unit_char) {
                // p.replace(/[a-z%]+$/, '') and p.replace(/^[-0-9.]+/, '').
                let num = p.trim_end_matches(unit_char);
                let unit =
                    p.trim_start_matches(|c: char| c == '-' || c == '.' || c.is_ascii_digit());
                format!("{}{unit}", js::num_text(js::number(num)))
            } else {
                format!("{}px", js::num_text(js::number(p)))
            }
        })
        .collect();
    Some(parts.join(" "))
}

/// `normFamily`: `'Noto Sans', sans-serif` gives `Noto Sans, sans-serif`. It stops at the first
/// part that is not a plain family name, because in a script the CSS text runs into the code.
pub fn norm_family(v: &str) -> Option<String> {
    let mut out: Vec<String> = Vec::new();
    for part in v.split(',') {
        let p = js::trim(js::trim(part).trim_matches(['\'', '"', '`']));
        let ok = p.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
            && p.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == ' ' || c == '_' || c == '-');
        if !ok {
            break;
        }
        out.push(p.to_owned());
    }
    let first = out.first()?;
    if ["inherit", "initial", "unset", "var"]
        .iter()
        .any(|k| first.eq_ignore_ascii_case(k))
    {
        return None;
    }
    Some(out.join(", "))
}

// ------------------------------------------------------------------ color math

/// `parseColor`: `[r, g, b, a]` for a hex color or an `rgb()`, `rgba()`, `hsl()`, `hsla()` text.
#[allow(clippy::many_single_char_names)] // The names of the color formulas of the reference.
pub fn parse_color(v: &str) -> Option<[f64; 4]> {
    let s = norm_color(v);
    if let Some(h) = s.strip_prefix('#') {
        if h.is_empty() || !h.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
            return None;
        }
        let full: String = if h.len() == 3 || h.len() == 4 {
            h.chars().flat_map(|c| [c, c]).collect()
        } else {
            h.to_owned()
        };
        if full.len() != 6 && full.len() != 8 {
            return None;
        }
        let byte = |i: usize| {
            full.get(i..i + 2)
                .and_then(|x| u8::from_str_radix(x, 16).ok())
                .map_or(0.0, f64::from)
        };
        let a = if full.len() == 8 {
            byte(6) / 255.0
        } else {
            1.0
        };
        return Some([byte(0), byte(2), byte(4), a]);
    }
    let open = s.find('(')?;
    let kind = s.get(..open)?;
    if !["rgb", "rgba", "hsl", "hsla"].contains(&kind) || !s.ends_with(')') {
        return None;
    }
    let inner = s.get(open + 1..s.len() - 1)?;
    let nums: Vec<(f64, bool)> = inner
        .split([',', '/'])
        .filter(|x| !x.is_empty())
        .map(|x| (js::parse_float(x), x.ends_with('%')))
        .collect();
    if nums.len() < 3 || nums.iter().any(|n| n.0.is_nan()) {
        return None;
    }
    let get = |i: usize| nums.get(i).copied().unwrap_or((0.0, false));
    let a = nums
        .get(3)
        .map_or(1.0, |&(v, pct)| if pct { v / 100.0 } else { v });
    if kind.starts_with("rgb") {
        let ch = |i: usize| {
            let (v, pct) = get(i);
            js::round(if pct { v * 2.55 } else { v })
        };
        return Some([ch(0), ch(1), ch(2), a]);
    }
    let h = ((get(0).0 % 360.0) + 360.0) % 360.0 / 360.0;
    let sl = get(1).0 / 100.0;
    let l = get(2).0 / 100.0;
    let q = if l < 0.5 {
        l * (1.0 + sl)
    } else {
        l + sl - l * sl
    };
    let p = 2.0 * l - q;
    let f = |t: f64| {
        let t = (t + 1.0) % 1.0;
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 1.0 / 2.0 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    Some([
        js::round(f(h + 1.0 / 3.0) * 255.0),
        js::round(f(h) * 255.0),
        js::round(f(h - 1.0 / 3.0) * 255.0),
        a,
    ])
}

/// The text that `getComputedStyle` gives for a color, so a source value can be found in a
/// geometry file.
#[allow(clippy::many_single_char_names)] // The channel names of the reference.
pub fn computed_color(v: &str) -> Option<String> {
    let [r, g, b, a] = parse_color(v)?;
    let a = js::round(a * 1000.0) / 1000.0;
    let t = js::num_text;
    Some(if a == 1.0 {
        format!("rgb({}, {}, {})", t(r), t(g), t(b))
    } else {
        format!("rgba({}, {}, {}, {})", t(r), t(g), t(b), t(a))
    })
}

/// Family of a color for generated names (`white`, `gray`, `red`, ...).
#[allow(clippy::many_single_char_names, clippy::manual_midpoint)] // The formula of the reference, operation for operation.
pub fn color_family(v: &str) -> &'static str {
    let Some([r, g, b, _]) = parse_color(v) else {
        return "other";
    };
    let (r, g, b) = (r / 255.0, g / 255.0, b / 255.0);
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = (max + min) / 2.0;
    let d = max - min;
    let sat = if d == 0.0 {
        0.0
    } else {
        d / (1.0 - (2.0 * l - 1.0).abs())
    };
    if sat < 0.15 || d < 0.06 {
        return if l > 0.92 {
            "white"
        } else if l < 0.08 {
            "black"
        } else {
            "gray"
        };
    }
    #[allow(clippy::float_cmp)] // The reference compares the maximum with each channel exactly.
    let mut h = if max == r {
        ((g - b) / d) % 6.0
    } else if max == g {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    h = (h * 60.0 + 360.0) % 360.0;
    if !(15.0..345.0).contains(&h) {
        "red"
    } else if h < 45.0 {
        "orange"
    } else if h < 70.0 {
        "yellow"
    } else if h < 165.0 {
        "green"
    } else if h < 195.0 {
        "cyan"
    } else if h < 255.0 {
        "blue"
    } else if h < 290.0 {
        "purple"
    } else {
        "pink"
    }
}

// ------------------------------------------------------------------ scan

/// One value found in a source text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ScanValue {
    /// Group.
    pub group: Group,
    /// Normalized value.
    pub value: String,
    /// 1-based line of the match.
    pub line: usize,
    /// True when the value is a custom property definition.
    pub def: bool,
}

/// `scanValues`: every color, font size, radius and family of one source text, in the order of
/// the reference (all hex colors, then color functions, then sizes, radii, families).
pub fn scan_values(text: &[u8]) -> Vec<ScanValue> {
    let lines = Lines::new(text);
    let mut out = Vec::new();
    let mut push = |group: Group, value: Option<String>, at: usize| {
        if let Some(value) = value.filter(|v| !v.is_empty()) {
            out.push(ScanValue {
                group,
                value,
                line: lines.line_of(at),
                def: in_token_definition(text, at),
            });
        }
    };
    for (s, e) in hex_matches(text) {
        push(
            Group::Color,
            Some(norm_color(&js::latin1(text.get(s..e).unwrap_or(&[])))),
            s,
        );
    }
    for m in func_re().find_iter(text) {
        push(
            Group::Color,
            Some(norm_color(&js::latin1(m.as_bytes()))),
            m.start(),
        );
    }
    let mut size_at: HashSet<usize> = HashSet::new();
    for re in [font_size_re(), font_short_re()] {
        for c in re.captures_iter(text) {
            let Some(m) = c.get(0) else { continue };
            if !size_at.insert(m.start()) {
                continue;
            }
            let num = c.get(1).map_or(String::new(), |g| js::latin1(g.as_bytes()));
            let unit = c.get(2).map_or(String::new(), |g| js::latin1(g.as_bytes()));
            push(Group::FontSize, Some(norm_size(&num, &unit)), m.start());
        }
    }
    for c in radius_re().captures_iter(text) {
        let (Some(m), Some(g)) = (c.get(0), c.get(1)) else {
            continue;
        };
        push(
            Group::Radius,
            norm_radius(&js::latin1(g.as_bytes())),
            m.start(),
        );
    }
    for c in family_re().captures_iter(text) {
        let (Some(m), Some(g)) = (c.get(0), c.get(1)) else {
            continue;
        };
        push(
            Group::FontFamily,
            norm_family(&js::latin1(g.as_bytes())),
            m.start(),
        );
    }
    out
}

/// Count of inline style attributes (`style="`) and the line of the first one.
pub fn style_attrs(text: &[u8]) -> (usize, Option<usize>) {
    let mut n = 0;
    let mut first = None;
    for m in style_attr_re().find_iter(text) {
        n += 1;
        if first.is_none() {
            let head = text.get(..m.start()).unwrap_or(text);
            #[allow(clippy::naive_bytecount)] // Once per file; no dependency for a count.
            let lines = head.iter().filter(|&&b| b == b'\n').count();
            first = Some(1 + lines);
        }
    }
    (n, first)
}

/// Result of [`scan_text`] (the lint rule with no registry).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RawScan {
    /// Hex colors (lower case) with their counts, first seen first.
    pub colors: Vec<(String, usize)>,
    /// Font sizes (`18px`, as written) with their counts, first seen first.
    pub sizes: Vec<(String, usize)>,
    /// Inline style attributes.
    pub styles: usize,
    /// First line of a hex color.
    pub first_hex: Option<usize>,
    /// First line of a font size.
    pub first_size: Option<usize>,
    /// First line of a style attribute.
    pub first_style: Option<usize>,
}

fn bump(list: &mut Vec<(String, usize)>, index: &mut HashMap<String, usize>, v: String) {
    if let Some(&i) = index.get(&v) {
        if let Some(e) = list.get_mut(i) {
            e.1 += 1;
        }
    } else {
        index.insert(v.clone(), list.len());
        list.push((v, 1));
    }
}

/// `scanText` of the lint rule: raw hex colors and font sizes outside custom property
/// definitions and outside the allowed values, and inline style attributes.
pub fn scan_text(text: &[u8], ok_colors: &HashSet<String>, ok_sizes: &HashSet<String>) -> RawScan {
    let lines = Lines::new(text);
    let mut r = RawScan::default();
    let mut ci = HashMap::new();
    for (s, e) in hex_matches(text) {
        let v = js::latin1(text.get(s..e).unwrap_or(&[])).to_lowercase();
        if ok_colors.contains(&v) || in_token_definition(text, s) {
            continue;
        }
        bump(&mut r.colors, &mut ci, v);
        r.first_hex.get_or_insert_with(|| lines.line_of(s));
    }
    let mut si = HashMap::new();
    for re in [font_size_re(), font_short_re()] {
        for c in re.captures_iter(text) {
            let Some(m) = c.get(0) else { continue };
            let num = c.get(1).map_or(String::new(), |g| js::latin1(g.as_bytes()));
            let unit = c
                .get(2)
                .map_or_else(|| "px".to_owned(), |g| js::latin1(g.as_bytes()));
            let v = format!("{num}{unit}");
            if ok_sizes.contains(&v) || in_token_definition(text, m.start()) {
                continue;
            }
            bump(&mut r.sizes, &mut si, v);
            r.first_size.get_or_insert_with(|| lines.line_of(m.start()));
        }
    }
    for m in style_attr_re().find_iter(text) {
        r.styles += 1;
        r.first_style
            .get_or_insert_with(|| lines.line_of(m.start()));
    }
    r
}

/// The source files of the token scan under `folders`: style, script and page files, depth
/// first, in name order (`listSourceFiles`).
pub fn is_source_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".css", ".js", ".mjs", ".html", ".htm"]
        .iter()
        .any(|e| lower.ends_with(e))
}

/// The compiled `exclude` globs of `rules/tokens.json`.
pub fn exclude_globs(cfg: &Json) -> crate::error::LintResult<Vec<Regex>> {
    js::get_arr(cfg, "exclude")
        .into_iter()
        .flatten()
        .map(|g| crate::assets::glob(&js::string_of(g)))
        .collect()
}

// ------------------------------------------------------------------ registry

/// The value sets of a registry, per group (string values only: a number never equals a
/// scanned text).
pub fn registry_values(reg: &Json) -> [HashSet<String>; 4] {
    let mut out: [HashSet<String>; 4] = Default::default();
    for g in Group::ALL {
        if let Some(list) = reg
            .get("groups")
            .and_then(|gs| gs.get(g.name()))
            .and_then(Json::as_array)
        {
            if let Some(set) = out.get_mut(g.index()) {
                set.extend(
                    list.iter()
                        .filter_map(|t| t.get("value").and_then(Json::as_str))
                        .map(str::to_owned),
                );
            }
        }
    }
    out
}

/// `value -> token name` per group; a color is also found by its computed text
/// (`tokenNameIndex`, used by contracts and packs).
pub fn token_name_index(reg: &Json) -> [HashMap<String, String>; 4] {
    let mut out: [HashMap<String, String>; 4] = Default::default();
    for g in Group::ALL {
        let Some(map) = out.get_mut(g.index()) else {
            continue;
        };
        let list = reg
            .get("groups")
            .and_then(|gs| gs.get(g.name()))
            .and_then(Json::as_array);
        for t in list.into_iter().flatten() {
            let (Some(v), Some(n)) = (
                t.get("value").and_then(Json::as_str),
                t.get("name").and_then(Json::as_str),
            ) else {
                continue;
            };
            map.insert(v.to_owned(), n.to_owned());
            if g == Group::Color {
                if let Some(c) = computed_color(v) {
                    map.entry(c).or_insert_with(|| n.to_owned());
                }
            }
        }
    }
    out
}

/// One token of an extract.
#[derive(Clone, Debug, PartialEq)]
pub struct TokenOut {
    /// Name (kept from the previous registry, or generated). A kept name can be any JSON value.
    pub name: Json,
    /// Value.
    pub value: String,
    /// Uses in the sources.
    pub uses: usize,
    /// Files that use the value, sorted.
    pub files: Vec<String>,
    /// States whose geometry shows the value.
    pub states: usize,
    /// The owner note of the previous registry.
    pub note: Option<Json>,
}

impl TokenOut {
    fn name_text(&self) -> String {
        js::string_of(&self.name)
    }

    /// The token as written in `tokens.json`.
    pub fn to_json(&self) -> Json {
        let mut o = Obj::new()
            .with("name", self.name.clone())
            .with("value", self.value.as_str())
            .with("uses", js::count(self.uses))
            .with("files", js::str_list(&self.files))
            .with("states", js::count(self.states));
        if let Some(n) = &self.note {
            o.put("note", n.clone());
        }
        o.build()
    }
}

/// One merge candidate.
#[derive(Clone, Debug, PartialEq)]
pub struct NearPair {
    /// Group.
    pub group: Group,
    /// First token name.
    pub a: Json,
    /// Second token name.
    pub b: Json,
    /// Distance (0 to 255 per channel for colors, unit value for sizes).
    pub distance: f64,
}

impl NearPair {
    /// The pair as written in `tokens.json`.
    pub fn to_json(&self) -> Json {
        Obj::new()
            .with("group", self.group.name())
            .with("a", self.a.clone())
            .with("b", self.b.clone())
            .with("distance", js::num(self.distance))
            .build()
    }
}

/// Counts of one group of an extract.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GroupStats {
    /// Values found.
    pub values: usize,
    /// Values that kept the name of the previous registry.
    pub kept: usize,
    /// Values with a new name.
    pub added: usize,
    /// Values of the previous registry not found any more.
    pub dropped: usize,
}

/// Result of [`extract_tokens`].
#[derive(Clone, Debug, PartialEq)]
pub struct Extract {
    /// Tokens per group, in [`Group::ALL`] order, each sorted by name.
    pub groups: [Vec<TokenOut>; 4],
    /// Merge candidates.
    pub near: Vec<NearPair>,
    /// Counts per group.
    pub stats: [GroupStats; 4],
    /// Source files scanned.
    pub files: usize,
}

impl Extract {
    /// The `groups` object of `tokens.json`.
    pub fn groups_json(&self) -> Json {
        let mut o = Obj::new();
        for g in Group::ALL {
            let list = self.groups.get(g.index()).map_or(&[][..], Vec::as_slice);
            o.put(
                g.name(),
                Json::Array(list.iter().map(TokenOut::to_json).collect()),
            );
        }
        o.build()
    }

    /// The `near` list of `tokens.json`.
    pub fn near_json(&self) -> Json {
        Json::Array(self.near.iter().map(NearPair::to_json).collect())
    }

    /// The tokens of one group.
    pub fn group(&self, g: Group) -> &[TokenOut] {
        self.groups.get(g.index()).map_or(&[], Vec::as_slice)
    }

    /// The counts of one group.
    pub fn stats_of(&self, g: Group) -> GroupStats {
        self.stats.get(g.index()).copied().unwrap_or_default()
    }
}

/// A key with the equality of a JavaScript `Map` for the JSON values of a previous registry.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum JsKey {
    Str(String),
    Num(u64),
    Bool(bool),
    Ref(usize),
}

fn js_key(v: &Json, serial: usize) -> JsKey {
    match v {
        Json::String(s) => JsKey::Str(s.to_string()),
        Json::Number(n) => {
            let f = n.as_f64().unwrap_or(f64::NAN);
            JsKey::Num(if f == 0.0 { 0 } else { f.to_bits() })
        }
        Json::Bool(b) => JsKey::Bool(*b),
        _ => JsKey::Ref(serial),
    }
}

/// Generates names, smallest free number first. The free number of a base only grows, because
/// names are only added: the search starts where the last one stopped.
#[derive(Debug, Default)]
struct Namer {
    taken: HashSet<String>,
    next: HashMap<String, u64>,
}

impl Namer {
    fn name_for(&mut self, group: Group, value: &str) -> String {
        if group == Group::Color {
            let fam = color_family(value);
            let mut n = self.next.get(fam).copied().unwrap_or(1);
            loop {
                let name = format!("color.{fam}.{n}");
                if !self.taken.contains(&name) {
                    self.next.insert(fam.to_owned(), n);
                    return name;
                }
                n += 1;
            }
        }
        let mut slug = value.to_lowercase().replace("px", "").replace('%', "pct");
        slug = squash_non_alnum(&slug);
        let slug = slug.trim_matches('_');
        let slug = if slug.is_empty() { "x" } else { slug };
        let prefix = match group {
            Group::FontSize => "size",
            Group::Radius => "radius",
            _ => "font",
        };
        let base = format!("{prefix}.{slug}");
        if !self.taken.contains(&base) {
            return base;
        }
        let mut n = self.next.get(&base).copied().unwrap_or(2);
        loop {
            let name = format!("{base}_{n}");
            if !self.taken.contains(&name) {
                self.next.insert(base, n);
                return name;
            }
            n += 1;
        }
    }
}

/// `.replace(/[^a-z0-9]+/g, '_')`.
fn squash_non_alnum(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_run = false;
    for c in s.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
            in_run = false;
        } else if !in_run {
            out.push('_');
            in_run = true;
        }
    }
    out
}

/// Distinct-state counts of the computed style values of a golden set, per group.
fn golden_values(
    golden: Option<&Golden>,
) -> crate::error::LintResult<[HashMap<String, (usize, usize)>; 4]> {
    let mut per: [HashMap<String, (usize, usize)>; 4] = Default::default();
    let Some(golden) = golden else { return Ok(per) };
    for si in 0..golden.ids.len() {
        let view = golden.geom(si)?;
        for e in &view.geom.elements {
            if e.rect.is_none() {
                continue;
            }
            let st = &e.style;
            let mut add = |g: Group, v: Option<String>| {
                let Some(v) = v.filter(|v| !v.is_empty()) else {
                    return;
                };
                if let Some(map) = per.get_mut(g.index()) {
                    let slot = map.entry(v).or_insert((usize::MAX, 0));
                    if slot.0 != si {
                        *slot = (si, slot.1 + 1);
                    }
                }
            };
            add(Group::Color, st.color.clone());
            add(Group::Color, st.background_color.clone());
            add(Group::FontSize, st.font_size.clone());
            add(
                Group::Radius,
                st.border_radius.as_deref().and_then(norm_radius),
            );
            add(
                Group::FontFamily,
                norm_family(st.font_family.as_deref().unwrap_or("")),
            );
        }
    }
    Ok(per)
}

/// `nearPairs`: pairs of almost equal values in one group (colors: 4 or less per channel;
/// sizes and radii with the same unit: 0.5 or less). Order: by group, then by list position.
pub fn near_pairs(groups: &[Vec<TokenOut>; 4]) -> Vec<NearPair> {
    let mut out = Vec::new();
    let colors: Vec<(&TokenOut, [f64; 4])> = groups
        .first()
        .into_iter()
        .flatten()
        .filter_map(|t| parse_color(&t.value).map(|c| (t, c)))
        .collect();
    for (i, (ta, a)) in colors.iter().enumerate() {
        for (tb, b) in colors.iter().skip(i + 1) {
            let d = [
                (a[0] - b[0]).abs(),
                (a[1] - b[1]).abs(),
                (a[2] - b[2]).abs(),
                js::round((a[3] - b[3]).abs() * 255.0),
            ]
            .into_iter()
            .fold(f64::NEG_INFINITY, f64::max);
            if d > 0.0 && d <= 4.0 {
                out.push(NearPair {
                    group: Group::Color,
                    a: ta.name.clone(),
                    b: tb.name.clone(),
                    distance: d,
                });
            }
        }
    }
    for g in [Group::FontSize, Group::Radius] {
        let list: Vec<(&TokenOut, f64, &str)> = groups
            .get(g.index())
            .into_iter()
            .flatten()
            .filter_map(|t| split_number(&t.value).map(|(n, u)| (t, js::number(n), u)))
            .collect();
        for (i, (ta, na, ua)) in list.iter().enumerate() {
            for (tb, nb, ub) in list.iter().skip(i + 1) {
                let unit_a = if ua.is_empty() { "px" } else { ua };
                let unit_b = if ub.is_empty() { "px" } else { ub };
                if unit_a != unit_b {
                    continue;
                }
                let d = js::round2((na - nb).abs());
                if d > 0.0 && d <= 0.5 {
                    out.push(NearPair {
                        group: g,
                        a: ta.name.clone(),
                        b: tb.name.clone(),
                        distance: d,
                    });
                }
            }
        }
    }
    out
}

/// `/^(-?[0-9.]+)([a-z%]*)$/`.
fn split_number(v: &str) -> Option<(&str, &str)> {
    let body = v.strip_prefix('-').unwrap_or(v);
    let digits = body.len()
        - body
            .trim_start_matches(|c: char| c.is_ascii_digit() || c == '.')
            .len();
    if digits == 0 {
        return None;
    }
    let split = v.len() - body.len() + digits;
    let (num, unit) = v.split_at(split);
    if unit.chars().all(|c| c.is_ascii_lowercase() || c == '%') {
        Some((num, unit))
    } else {
        None
    }
}

/// Input of [`extract_tokens`].
#[derive(Debug)]
pub struct ExtractInput<'a> {
    /// Texts of the source files: project-relative name and bytes, in scan order.
    pub sources: Vec<(String, Vec<u8>)>,
    /// The registry on disk, whose names are kept by value.
    pub prev: Option<&'a Json>,
    /// A golden set for the state counts.
    pub golden: Option<&'a Golden>,
}

/// Builds the registry (`extractTokens`): values of the sources with their uses and files,
/// names kept by value from `prev`, new names generated (most used value first), state counts
/// from the golden set, merge candidates. Fails only on a geometry read error.
#[allow(clippy::too_many_lines)] // The steps of the reference, in its order.
pub fn extract_tokens(input: &ExtractInput<'_>) -> crate::error::LintResult<Extract> {
    // value -> (uses, files) per group, first seen first.
    let mut found: [Vec<(String, usize, Vec<String>)>; 4] = Default::default();
    let mut found_index: [HashMap<String, usize>; 4] = Default::default();
    for (rel, text) in &input.sources {
        for v in scan_values(text) {
            let gi = v.group.index();
            let (Some(list), Some(index)) = (found.get_mut(gi), found_index.get_mut(gi)) else {
                continue;
            };
            let i = *index.entry(v.value.clone()).or_insert_with(|| {
                list.push((v.value.clone(), 0, Vec::new()));
                list.len() - 1
            });
            if let Some(slot) = list.get_mut(i) {
                slot.1 += 1;
                // One file is scanned in one run, so a repeat is always the last entry.
                if slot.2.last() != Some(rel) {
                    slot.2.push(rel.clone());
                }
            }
        }
    }
    let gv = golden_values(input.golden)?;
    let mut namer = Namer::default();
    let mut prev_by_value: [HashMap<JsKey, &Json>; 4] = Default::default();
    let mut serial = 0;
    for g in Group::ALL {
        let list = input
            .prev
            .and_then(|p| p.get("groups"))
            .and_then(|gs| gs.get(g.name()))
            .and_then(Json::as_array);
        for t in list.into_iter().flatten() {
            let (Some(value), Some(name)) = (js::get(t, "value"), js::get(t, "name")) else {
                continue;
            };
            serial += 1;
            if let Some(m) = prev_by_value.get_mut(g.index()) {
                m.insert(js_key(value, serial), t);
            }
            if let Some(n) = name.as_str() {
                namer.taken.insert(n.to_owned());
            }
        }
    }
    let mut groups: [Vec<TokenOut>; 4] = Default::default();
    let mut group_stats: [GroupStats; 4] = Default::default();
    for g in Group::ALL {
        let gi = g.index();
        let mut entries: Vec<&(String, usize, Vec<String>)> = found
            .get(gi)
            .map(|l| l.iter().collect())
            .unwrap_or_default();
        entries.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| js::cmp(&a.0, &b.0)));
        let prev = prev_by_value.get(gi);
        let mut list = Vec::with_capacity(entries.len());
        let (mut kept, mut added) = (0, 0);
        for (value, uses, files) in entries {
            let old = prev
                .and_then(|m| m.get(&JsKey::Str(value.clone())))
                .copied();
            let name = if let Some(old) = old {
                kept += 1;
                old.get("name").cloned().unwrap_or(Json::Null)
            } else {
                added += 1;
                let n = namer.name_for(g, value);
                namer.taken.insert(n.clone());
                Json::from(n)
            };
            let state_key = if g == Group::Color {
                computed_color(value)
            } else {
                Some(value.clone())
            };
            let states = state_key
                .and_then(|k| gv.get(gi).and_then(|m| m.get(&k)).map(|s| s.1))
                .unwrap_or(0);
            let mut files = files.clone();
            js::sort_strings(&mut files);
            list.push(TokenOut {
                name,
                value: value.clone(),
                uses: *uses,
                files,
                states,
                note: old.and_then(|o| js::get(o, "note")).cloned(),
            });
        }
        list.sort_by(|a, b| js::cmp(&a.name_text(), &b.name_text()));
        let dropped = prev.map_or(0, |m| {
            m.keys()
                .filter(|k| match k {
                    JsKey::Str(s) => !found_index.get(gi).is_some_and(|f| f.contains_key(s)),
                    _ => true,
                })
                .count()
        });
        if let Some(slot) = group_stats.get_mut(gi) {
            *slot = GroupStats {
                values: list.len(),
                kept,
                added,
                dropped,
            };
        }
        if let Some(slot) = groups.get_mut(gi) {
            *slot = list;
        }
    }
    let near = near_pairs(&groups);
    Ok(Extract {
        groups,
        near,
        stats: group_stats,
        files: input.sources.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constant_patterns_compile() {
        let _ = (
            func_re(),
            font_size_re(),
            font_short_re(),
            radius_re(),
            family_re(),
            style_attr_re(),
        );
        let _ = (zero_dot_re(), radius_shape_re());
    }

    #[test]
    fn scanner_matches_the_reference_test() {
        let v = scan_values(b":root{--a:#123456}\n.x{color:#FFF;background:rgba(0, 0, 0, 0.5);font-size:18px;border-radius:6px 6px 0 0;font-family:\"Noto Sans\",sans-serif}\nvar s = \"font-size:1.2em;fontFamily: 'Druk'\";");
        let by = |g: Group| {
            v.iter()
                .filter(|x| x.group == g)
                .map(|x| x.value.as_str())
                .collect::<Vec<_>>()
        };
        assert_eq!(by(Group::Color), ["#123456", "#fff", "rgba(0,0,0,.5)"]);
        assert!(v.iter().find(|x| x.value == "#123456").unwrap().def);
        assert_eq!(by(Group::FontSize), ["18px", "1.2em"]);
        assert_eq!(by(Group::Radius), ["6px 6px 0 0"]);
        assert_eq!(by(Group::FontFamily), ["Noto Sans, sans-serif", "Druk"]);
        assert_eq!(v.iter().find(|x| x.value == "18px").unwrap().line, 2);
    }

    #[test]
    fn color_helpers_match_the_reference_test() {
        assert_eq!(parse_color("#fff"), Some([255.0, 255.0, 255.0, 1.0]));
        assert_eq!(
            parse_color("hsl(0, 100%, 50%)"),
            Some([255.0, 0.0, 0.0, 1.0])
        );
        assert_eq!(
            computed_color("rgba(0,0,0,.5)").as_deref(),
            Some("rgba(0, 0, 0, 0.5)")
        );
        assert_eq!(color_family("#1e90ff"), "blue");
        assert_eq!(color_family("#808080"), "gray");
        assert_eq!(norm_radius("50%").as_deref(), Some("50%"));
        assert_eq!(norm_radius("var(--r)"), None);
        assert_eq!(norm_radius("4 2.50px 0px"), Some("4px 2.5px 0".to_owned()));
        assert_eq!(norm_family("'Druk', serif'+x").as_deref(), Some("Druk"));
        let t = |n: &str, v: &str| TokenOut {
            name: Json::from(n),
            value: v.to_owned(),
            uses: 1,
            files: vec![],
            states: 0,
            note: None,
        };
        let groups = [
            vec![t("a", "#101010"), t("b", "#121212"), t("c", "#ffffff")],
            vec![t("s1", "14px"), t("s2", "14.5px"), t("s3", "1em")],
            vec![],
            vec![],
        ];
        let near: Vec<String> = near_pairs(&groups)
            .iter()
            .map(|p| {
                format!(
                    "{}:{}-{}:{}",
                    p.group.name(),
                    js::string_of(&p.a),
                    js::string_of(&p.b),
                    js::num_text(p.distance)
                )
            })
            .collect();
        assert_eq!(near, ["color:a-b:2", "fontSize:s1-s2:0.5"]);
    }

    #[test]
    fn hex_lookahead_and_token_definitions() {
        let t = b"#abc #abcd1 #abcdef #abcdefg #12345678 #1234-x a{--x: #fff} b{c:#000}";
        let found: Vec<String> = hex_matches(t)
            .iter()
            .map(|&(s, e)| js::latin1(&t[s..e]))
            .collect();
        assert_eq!(found, ["#abc", "#abcdef", "#12345678", "#fff", "#000"]);
        let defs: Vec<bool> = hex_matches(t)
            .iter()
            .map(|&(s, _)| in_token_definition(t, s))
            .collect();
        assert_eq!(defs, [false, false, false, true, false]);
    }

    #[test]
    fn names_are_generated_like_the_reference() {
        let mut n = Namer::default();
        assert_eq!(n.name_for(Group::FontSize, "18px"), "size.18");
        n.taken.insert("size.18".into());
        assert_eq!(n.name_for(Group::FontSize, "18px"), "size.18_2");
        assert_eq!(n.name_for(Group::Radius, "50%"), "radius.50pct");
        assert_eq!(
            n.name_for(Group::FontFamily, "Noto Sans, sans-serif"),
            "font.noto_sans_sans_serif"
        );
        assert_eq!(n.name_for(Group::Color, "#fff"), "color.white.1");
    }
}
