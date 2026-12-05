//! Raw style values of a text and of computed styles, against the token registry: the subset of
//! `tux/lib/tokens.mjs` that the intake check needs (scan, normalization, color math).
//!
//! The token registry itself belongs to the tokens tooling (another crate). This module keeps
//! the exact text rules of the reference, so the intake report is equal; when the tokens crate
//! is merged, both must use one implementation.
//!
//! Regular expressions: the `regex` crate (linear time). Where JavaScript and `regex` differ, the
//! patterns use ASCII classes (`[0-9]`, ASCII `\b`) as JavaScript does; the one look-ahead of the
//! reference (`#hex(?![0-9a-zA-Z_-])`) is a hand-written scan.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

/// The value groups, in report order.
pub const GROUPS: [&str; 4] = ["color", "fontSize", "radius", "fontFamily"];

fn re(cell: &'static OnceLock<Option<Regex>>, pattern: &str) -> Option<&'static Regex> {
    cell.get_or_init(|| Regex::new(pattern).ok()).as_ref()
}

/// `String(Number(x))` of JavaScript for a decimal text (`"1."`, `".5"`, `"12"`).
pub(crate) fn js_number_string(text: &str) -> String {
    let t = text.trim();
    let v = if t.is_empty() {
        Some(0.0)
    } else {
        t.parse::<f64>().ok()
    };
    match v {
        Some(f) if f.is_finite() => turboux_core::json::js_number_text(f),
        Some(f) if f > 0.0 => "Infinity".to_owned(),
        Some(_) => "-Infinity".to_owned(),
        None => "NaN".to_owned(),
    }
}

/// `parseFloat` of JavaScript: the longest decimal prefix, else NaN.
pub(crate) fn js_parse_float(s: &str) -> f64 {
    let s = s.trim_start();
    let b = s.as_bytes();
    let mut i = 0;
    if matches!(b.first(), Some(b'+' | b'-')) {
        i += 1;
    }
    let start_digits = i;
    while b.get(i).is_some_and(u8::is_ascii_digit) {
        i += 1;
    }
    let mut digits = i > start_digits;
    if b.get(i) == Some(&b'.') {
        let j = i + 1;
        let mut k = j;
        while b.get(k).is_some_and(u8::is_ascii_digit) {
            k += 1;
        }
        if k > j || digits {
            digits = digits || k > j;
            i = k;
        }
    }
    if !digits {
        return f64::NAN;
    }
    if matches!(b.get(i), Some(b'e' | b'E')) {
        let mut k = i + 1;
        if matches!(b.get(k), Some(b'+' | b'-')) {
            k += 1;
        }
        let ds = k;
        while b.get(k).is_some_and(u8::is_ascii_digit) {
            k += 1;
        }
        if k > ds {
            i = k;
        }
    }
    s.get(..i)
        .and_then(|p| p.parse::<f64>().ok())
        .unwrap_or(f64::NAN)
}

/// `normColor`: trimmed, lower case, no white space, `0.` -> `.` after `(`, `,` or `/`.
pub fn norm_color(v: &str) -> String {
    let s: String = v
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    let mut out = String::with_capacity(s.len());
    let mut prev: Option<char> = None;
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while let Some(&c) = chars.get(i) {
        let at_start = matches!(prev, None | Some(',' | '(' | '/'));
        if c == '0' && at_start && chars.get(i + 1) == Some(&'.') {
            // Drop the 0 of "0.": the reference replaces (^|[,(/])0\. with $1.
            out.push('.');
            prev = Some('.');
            i += 2;
            continue;
        }
        out.push(c);
        prev = Some(c);
        i += 1;
    }
    out
}

/// `normRadius`: one to four lengths in a normal form, or `None`.
pub fn norm_radius(v: &str) -> Option<String> {
    static BAD: OnceLock<Option<Regex>> = OnceLock::new();
    static SHAPE: OnceLock<Option<Regex>> = OnceLock::new();
    let s = v
        .trim()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if s.is_empty() || re(&BAD, r"var\(|calc\(|inherit|initial|unset|\$\{")?.is_match(&s) {
        return None;
    }
    if !re(
        &SHAPE,
        r"^(?:-?[0-9.]+(?:px|%|em|rem)?)(?: -?[0-9.]+(?:px|%|em|rem)?){0,3}$",
    )?
    .is_match(&s)
    {
        return None;
    }
    let parts: Vec<String> = s
        .split(' ')
        .map(|p| {
            let unit_start = p
                .find(|c: char| c.is_ascii_lowercase() || c == '%')
                .unwrap_or(p.len());
            let (num, unit) = p.split_at(unit_start);
            if num == "0" && matches!(unit, "" | "px" | "%" | "em" | "rem") {
                "0".to_owned()
            } else if unit.is_empty() {
                format!("{}px", js_number_string(p))
            } else {
                format!("{}{unit}", js_number_string(num))
            }
        })
        .collect();
    Some(parts.join(" "))
}

/// `normFamily`: the leading plain family names joined with `, `, or `None`.
pub fn norm_family(v: &str) -> Option<String> {
    let mut out: Vec<String> = Vec::new();
    for part in v.split(',') {
        let p = part
            .trim()
            .trim_matches(|c| c == '\'' || c == '"' || c == '`')
            .trim();
        let mut cs = p.chars();
        let ok = cs.next().is_some_and(|c| c.is_ascii_alphabetic())
            && cs.all(|c| c.is_ascii_alphanumeric() || c == ' ' || c == '_' || c == '-');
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

/// `parseColor`: `[r, g, b, a]`, or `None`.
pub fn parse_color(v: &str) -> Option<[f64; 4]> {
    let s = norm_color(v);
    if let Some(h) = s.strip_prefix('#') {
        if !h.bytes().all(|c| c.is_ascii_hexdigit()) || h.is_empty() {
            return None;
        }
        let h: String = if h.len() == 3 || h.len() == 4 {
            h.chars().flat_map(|c| [c, c]).collect()
        } else {
            h.to_owned()
        };
        if h.len() != 6 && h.len() != 8 {
            return None;
        }
        let byte = |i: usize| {
            h.get(i..i + 2)
                .and_then(|x| u8::from_str_radix(x, 16).ok())
                .map(f64::from)
        };
        let a = if h.len() == 8 { byte(6)? / 255.0 } else { 1.0 };
        return Some([byte(0)?, byte(2)?, byte(4)?, a]);
    }
    let open = s.find('(')?;
    let name = s.get(..open)?;
    if !matches!(name, "rgb" | "rgba" | "hsl" | "hsla") || !s.ends_with(')') {
        return None;
    }
    let inner = s.get(open + 1..s.len() - 1)?;
    let nums: Vec<(f64, bool)> = inner
        .split([',', '/'])
        .filter(|x| !x.is_empty())
        .map(|x| (js_parse_float(x), x.ends_with('%')))
        .collect();
    if nums.len() < 3 || nums.iter().any(|n| n.0.is_nan()) {
        return None;
    }
    let a = nums
        .get(3)
        .map_or(1.0, |&(v, pct)| if pct { v / 100.0 } else { v });
    let n = |i: usize| nums.get(i).copied().unwrap_or((0.0, false));
    if name.starts_with("rgb") {
        let c = |i: usize| {
            let (v, pct) = n(i);
            crate::golden::capture::js_round(if pct { v * 2.55 } else { v })
        };
        return Some([c(0), c(1), c(2), a]);
    }
    let h = ((n(0).0 % 360.0) + 360.0) % 360.0 / 360.0;
    let sl = n(1).0 / 100.0;
    let l = n(2).0 / 100.0;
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
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    let r = |x: f64| crate::golden::capture::js_round(x * 255.0);
    Some([r(f(h + 1.0 / 3.0)), r(f(h)), r(f(h - 1.0 / 3.0)), a])
}

/// `computedColor`: the text of `getComputedStyle` for a color, or `None`.
pub fn computed_color(v: &str) -> Option<String> {
    let c = parse_color(v)?;
    let a = crate::golden::capture::js_round(c[3] * 1000.0) / 1000.0;
    let n = turboux_core::json::js_number_text;
    Some(if (a - 1.0).abs() < f64::EPSILON && a == 1.0 {
        format!("rgb({}, {}, {})", n(c[0]), n(c[1]), n(c[2]))
    } else {
        format!("rgba({}, {}, {}, {})", n(c[0]), n(c[1]), n(c[2]), n(a))
    })
}

/// One scanned value.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Scanned {
    /// Group.
    pub group: &'static str,
    /// Normalized value.
    pub value: String,
    /// The value is a custom property definition (`--x: #fff`).
    pub def: bool,
}

fn in_token_definition(text: &str, at: usize) -> bool {
    static DEF: OnceLock<Option<Regex>> = OnceLock::new();
    let head = text.get(..at).unwrap_or("");
    let from = head.rfind([';', '{', '\n']).map_or(0, |i| i + 1);
    let slice = text.get(from..at).unwrap_or("");
    re(&DEF, r"^\s*--[A-Za-z0-9_-]+\s*:").is_some_and(|r| r.is_match(slice))
}

fn hex_matches(text: &str) -> Vec<(usize, String)> {
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b.get(i) == Some(&b'#') {
            let mut k = i + 1;
            while b
                .get(k)
                .is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'-')
            {
                k += 1;
            }
            let run = text.get(i + 1..k).unwrap_or("");
            if matches!(run.len(), 3 | 4 | 6 | 8) && run.bytes().all(|c| c.is_ascii_hexdigit()) {
                out.push((i, format!("#{run}")));
                i = k;
                continue;
            }
        }
        i += 1;
    }
    out
}

/// `scanValues`: every raw value of a source text, in the order of the reference.
pub fn scan_values(text: &str) -> Vec<Scanned> {
    static FUNC: OnceLock<Option<Regex>> = OnceLock::new();
    static FONT_SIZE: OnceLock<Option<Regex>> = OnceLock::new();
    static FONT_SHORT: OnceLock<Option<Regex>> = OnceLock::new();
    static RADIUS: OnceLock<Option<Regex>> = OnceLock::new();
    static FAMILY: OnceLock<Option<Regex>> = OnceLock::new();
    let mut out = Vec::new();
    let mut push = |group: &'static str, value: Option<String>, at: usize| {
        if let Some(v) = value.filter(|v| !v.is_empty()) {
            out.push(Scanned {
                group,
                value: v,
                def: in_token_definition(text, at),
            });
        }
    };
    for (at, m) in hex_matches(text) {
        push("color", Some(norm_color(&m)), at);
    }
    if let Some(r) = re(
        &FUNC,
        r"(?i)(?-u:\b)(?:rgba?|hsla?)\(\s*-?[0-9.]+%?(?:\s*[,\s/]\s*-?[0-9.]+(?:%|deg)?){2,3}\s*\)",
    ) {
        for m in r.find_iter(text) {
            push("color", Some(norm_color(m.as_str())), m.start());
        }
    }
    let mut size_at = HashSet::new();
    let size_res = [
        re(
            &FONT_SIZE,
            r#"(?:font-size\s*:\s*|fontSize\s*[:=]\s*['"`]?)([0-9]+(?:\.[0-9]+)?)(px|rem|em|pt|vw|vh)?"#,
        ),
        re(
            &FONT_SHORT,
            r"(?-u:\b)font\s*:\s*(?:[a-z-]+\s+|[0-9]{3}\s+)*?([0-9]+(?:\.[0-9]+)?)px",
        ),
    ];
    for r in size_res.into_iter().flatten() {
        for c in r.captures_iter(text) {
            let Some(m0) = c.get(0) else { continue };
            if !size_at.insert(m0.start()) {
                continue;
            }
            let num = c.get(1).map_or("", |m| m.as_str());
            let unit = c.get(2).map_or("px", |m| m.as_str());
            push(
                "fontSize",
                Some(format!("{}{unit}", js_number_string(num))),
                m0.start(),
            );
        }
    }
    if let Some(r) = re(
        &RADIUS,
        r#"(?:border-radius\s*:\s*|borderRadius\s*[:=]\s*['"`]?)([^;}\n'"`!]+)"#,
    ) {
        for c in r.captures_iter(text) {
            if let (Some(m0), Some(v)) = (c.get(0), c.get(1)) {
                push("radius", norm_radius(v.as_str()), m0.start());
            }
        }
    }
    if let Some(r) = re(
        &FAMILY,
        r#"(?:font-family\s*:\s*|fontFamily\s*[:=]\s*['"`]?)([^;}\n]+)"#,
    ) {
        for c in r.captures_iter(text) {
            if let (Some(m0), Some(v)) = (c.get(0), c.get(1)) {
                push("fontFamily", norm_family(v.as_str()), m0.start());
            }
        }
    }
    out
}

/// `registryValues`: per group, the set of token values of a registry document.
pub fn registry_values(reg: Option<&Value>) -> HashMap<&'static str, HashSet<String>> {
    let mut out = HashMap::new();
    for g in GROUPS {
        let set: HashSet<String> = reg
            .and_then(|r| r.get("groups"))
            .and_then(|gr| gr.get(g))
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|t| t.get("value"))
                    .map(|v| v.as_str().map_or_else(|| v.to_string(), str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        out.insert(g, set);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normal_forms() {
        assert_eq!(norm_color(" RGBA(0, 0, 0, 0.5) "), "rgba(0,0,0,.5)");
        assert_eq!(norm_radius("6px"), Some("6px".to_owned()));
        assert_eq!(norm_radius("0px 4"), Some("0 4px".to_owned()));
        assert_eq!(norm_radius("1.50em"), Some("1.5em".to_owned()));
        assert_eq!(norm_radius("var(--r)"), None);
        assert_eq!(
            norm_family("'Noto Sans', sans-serif"),
            Some("Noto Sans, sans-serif".to_owned())
        );
        assert_eq!(norm_family("inherit"), None);
        assert_eq!(
            computed_color("#fff").as_deref(),
            Some("rgb(255, 255, 255)")
        );
        assert_eq!(
            computed_color("#12345680").as_deref(),
            Some("rgba(18, 52, 86, 0.502)")
        );
        assert_eq!(
            computed_color("hsl(0, 100%, 50%)").as_deref(),
            Some("rgb(255, 0, 0)")
        );
        assert_eq!(computed_color("nope"), None);
        assert!(
            js_parse_float("12.5px") == 12.5
                && js_parse_float("x").is_nan()
                && js_parse_float(".5") == 0.5
        );
    }

    #[test]
    fn scan_like_the_reference() {
        let html = "<style>.a{color:#fff;font-size:18px}.b{color:#ff0000;font-size:13px;border-radius:6px}:root{--c: #abc}</style><b style=\"color:#abcdeg\">";
        let v = scan_values(html);
        let colors: Vec<(&str, bool)> = v
            .iter()
            .filter(|x| x.group == "color")
            .map(|x| (x.value.as_str(), x.def))
            .collect();
        assert_eq!(
            colors,
            [("#fff", false), ("#ff0000", false), ("#abc", true)]
        );
        let sizes: Vec<&str> = v
            .iter()
            .filter(|x| x.group == "fontSize")
            .map(|x| x.value.as_str())
            .collect();
        assert_eq!(sizes, ["18px", "13px"]);
        assert_eq!(
            scan_values("font: bold 14px Arial")
                .iter()
                .filter(|x| x.group == "fontSize")
                .count(),
            1
        );
    }
}
