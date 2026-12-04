//! JavaScript text rules that the reference outputs depend on.
//!
//! The reference tools write Markdown, HTML and JSON with `String`, `Math.round`, `slice` and
//! `localeCompare`. The functions here give the same text, so that an output of this crate is
//! byte equal to the output of the reference. Lengths and slices count UTF-16 units, as
//! JavaScript does.

use std::cmp::Ordering;
use std::fmt::Write as _;

pub use turboux_core::json::{is_js_space as is_space, js_len, js_number_text, js_trim};
pub use turboux_core::validate::bodies::js_round;

/// `Math.round(v * 100) / 100`: the 2 decimal rounding of the reference.
pub fn round2(v: f64) -> f64 {
    js_round(v * 100.0) / 100.0
}

/// `String(n)` of a number (`NaN`, `Infinity` included).
pub fn num(v: f64) -> String {
    if v.is_nan() {
        "NaN".to_owned()
    } else if v.is_infinite() {
        if v > 0.0 { "Infinity" } else { "-Infinity" }.to_owned()
    } else {
        js_number_text(v)
    }
}

/// `String(n)` of an integer count.
pub fn int(v: usize) -> String {
    v.to_string()
}

/// `s.slice(start, end)` in UTF-16 units. A cut inside a surrogate pair keeps the whole
/// character out of the result (JavaScript would keep a lone half).
pub fn slice16(s: &str, start: usize, end: usize) -> &str {
    if start >= end {
        return "";
    }
    let mut units = 0usize;
    let mut from = None;
    let mut to = s.len();
    for (i, c) in s.char_indices() {
        if from.is_none() && units >= start {
            from = Some(i);
        }
        let next = units + c.len_utf16();
        if next > end {
            to = i;
            break;
        }
        units = next;
        if units == end {
            to = i + c.len_utf8();
            break;
        }
    }
    match from {
        Some(f) if f <= to => s.get(f..to).unwrap_or(""),
        _ => "",
    }
}

/// `s.slice(0, n)` in UTF-16 units.
pub fn head16(s: &str, n: usize) -> &str {
    slice16(s, 0, n)
}

/// `s.padEnd(n)` with spaces, counting UTF-16 units.
pub fn pad_end(s: &str, n: usize) -> String {
    let len = js_len(s);
    let mut out = String::with_capacity(s.len() + n.saturating_sub(len));
    out.push_str(s);
    for _ in len..n {
        out.push(' ');
    }
    out
}

/// `escHtml` of `geom-util.mjs`: the four markup characters as entities, and every UTF-16
/// unit from U+007F up as a decimal entity (ASCII output).
pub fn esc_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c if (c as u32) >= 0x7f => {
                let mut units = [0u16; 2];
                for u in c.encode_utf16(&mut units) {
                    let _ = write!(out, "&#{u};");
                }
            }
            c => out.push(c),
        }
    }
    out
}

/// Markdown text: `escMd` of `geom-util.mjs` (markup characters as entities, `|` escaped, line
/// ends as spaces), plus two rules of this port so that a project string cannot change the
/// structure of the page:
///
/// - `](` becomes `]\(`: no inline link or picture;
/// - a backtick becomes `'`: no end of a code span.
///
/// A string with none of these characters gives the text of the reference.
pub fn esc_md(s: &str) -> String {
    let base = esc_html(s);
    let mut out = String::with_capacity(base.len() + 4);
    let mut chars = base.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '|' => out.push_str("\\|"),
            '\r' if chars.peek() == Some(&'\n') => {}
            '\n' => out.push(' '),
            '`' => out.push('\''),
            ']' if chars.peek() == Some(&'(') => out.push_str("]\\"),
            c => out.push(c),
        }
    }
    // `escMd` unescapes the quote entity of escHtml.
    out.replace("&quot;", "\"")
}

/// `fmtRect`: `[x, y, w, h]` with 2 decimals, `?` for an unknown value, `-` for no rectangle.
pub fn fmt_rect(r: Option<&[Option<f64>]>) -> String {
    let Some(r) = r else {
        return "-".to_owned();
    };
    let parts: Vec<String> = r
        .iter()
        .map(|v| v.map_or_else(|| "?".to_owned(), |v| num(round2(v))))
        .collect();
    format!("[{}]", parts.join(", "))
}

/// [`fmt_rect`] of a known rectangle.
pub fn fmt_rect4(r: Option<&[f64; 4]>) -> String {
    match r {
        None => "-".to_owned(),
        Some(r) => {
            let list: Vec<Option<f64>> = r.iter().copied().map(Some).collect();
            fmt_rect(Some(&list))
        }
    }
}

/// HTML attribute and text escape of the pages (`esc` of `flow-page.mjs`): `& < > " '`.
pub fn esc_page(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

/// Lower case slug: runs of characters other than `a-z0-9` become `-`, no `-` at the ends.
pub fn slug(s: &str) -> String {
    let lower = s.to_lowercase();
    let mut out = String::with_capacity(lower.len());
    let mut dash = false;
    for c in lower.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            if dash && !out.is_empty() {
                out.push('-');
            }
            dash = false;
            out.push(c);
        } else {
            dash = true;
        }
    }
    out
}

/// Sort weight of a character in the root collation of ICU, as `localeCompare` uses it:
/// white space, then punctuation, then symbols, then digits, then letters (case folded).
fn collation_key(c: char) -> (u32, u32) {
    const PUNCT: &str = "_-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    if c.is_whitespace() {
        return (0, c as u32);
    }
    if let Some(i) = PUNCT.find(c) {
        return (1, u32::try_from(i).unwrap_or(0));
    }
    if c.is_ascii_digit() {
        return (3, c as u32);
    }
    if c.is_alphabetic() {
        let lower = c.to_lowercase().next().unwrap_or(c);
        return (4, lower as u32);
    }
    (2, c as u32)
}

/// `a.localeCompare(b)` for identifiers and dates: primary order of the root collation (white space, punctuation, symbols, digits, letters), then
/// lower case before upper case, then code point order.
pub fn locale_compare(a: &str, b: &str) -> Ordering {
    let primary = a
        .chars()
        .map(collation_key)
        .cmp(b.chars().map(collation_key));
    if primary != Ordering::Equal {
        return primary;
    }
    let tertiary = a
        .chars()
        .map(|c| u8::from(c.is_uppercase()))
        .cmp(b.chars().map(|c| u8::from(c.is_uppercase())));
    tertiary.then_with(|| a.cmp(b))
}

/// Order of `a < b` on strings in JavaScript: UTF-16 code unit order.
pub fn cmp16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// `Date.parse` of the ISO forms that the tools write and read:
/// `YYYY-MM-DD`, `YYYY-MM-DDTHH:MM`, `YYYY-MM-DDTHH:MM:SS`, `YYYY-MM-DDTHH:MM:SS.sss`, with an
/// optional `Z` or `+HH:MM` offset (a date-time with no offset is UTC here; Node reads it as
/// local time). Returns milliseconds since 1970, or `None`.
pub fn parse_iso_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    let digits = |from: usize, n: usize| -> Option<i64> {
        let part = b.get(from..from + n)?;
        if !part.iter().all(u8::is_ascii_digit) {
            return None;
        }
        std::str::from_utf8(part).ok()?.parse().ok()
    };
    let year = digits(0, 4)?;
    if b.get(4) != Some(&b'-') || b.get(7) != Some(&b'-') {
        return None;
    }
    let month = digits(5, 2)?;
    let day = digits(8, 2)?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let mut ms = 0i64;
    let mut i = 10;
    let mut offset_min = 0i64;
    if b.len() > 10 {
        if b.get(10) != Some(&b'T') {
            return None;
        }
        let h = digits(11, 2)?;
        if b.get(13) != Some(&b':') {
            return None;
        }
        let m = digits(14, 2)?;
        i = 16;
        let mut sec = 0;
        if b.get(16) == Some(&b':') {
            sec = digits(17, 2)?;
            i = 19;
            if b.get(19) == Some(&b'.') {
                let mut j = 20;
                let mut frac = String::new();
                while let Some(c) = b.get(j).filter(|c| c.is_ascii_digit()) {
                    frac.push(char::from(*c));
                    j += 1;
                }
                if frac.is_empty() {
                    return None;
                }
                let first3: String = frac.chars().chain("000".chars()).take(3).collect();
                ms = first3.parse().ok()?;
                i = j;
            }
        }
        if h > 24 || m > 59 || sec > 59 {
            return None;
        }
        ms += ((h * 60 + m) * 60 + sec) * 1000;
        match b.get(i) {
            None => {}
            Some(b'Z') => i += 1,
            Some(&sign @ (b'+' | b'-')) => {
                let oh = digits(i + 1, 2)?;
                if b.get(i + 3) != Some(&b':') {
                    return None;
                }
                let om = digits(i + 4, 2)?;
                offset_min = (oh * 60 + om) * if sign == b'+' { 1 } else { -1 };
                i += 6;
            }
            Some(_) => return None,
        }
    }
    if i != b.len() {
        return None;
    }
    // Days from civil (Howard Hinnant's algorithm).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400_000 + ms - offset_min * 60_000)
}

/// `new Date(ms).toISOString()` for a time from 1970 on; `None` before 1970.
pub fn iso_from_ms(ms: i64) -> Option<String> {
    u64::try_from(ms)
        .ok()
        .map(turboux_core::validate::iso_from_millis)
}

/// JavaScript `RegExp` escape of a literal (`s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')`), valid
/// in the syntax of the `regex` crate too.
pub fn regex_escape(s: &str) -> String {
    regex::escape(s)
}

/// Compiles a pattern built from project text (escaped literals) with a size limit. `None`
/// when the pattern is too large: the caller treats it as "no match".
pub fn try_re(pattern: &str) -> Option<regex::Regex> {
    regex::RegexBuilder::new(pattern)
        .size_limit(4 * 1024 * 1024)
        .dfa_size_limit(4 * 1024 * 1024)
        .build()
        .ok()
}

/// Compiles a constant pattern of this crate. Every constant pattern is compiled by a unit
/// test of its module, so a failure here is a defect of the source, never of the input.
#[allow(clippy::expect_used)]
pub fn re(pattern: &'static str) -> regex::Regex {
    regex::Regex::new(pattern).expect("constant pattern of turboux-contract")
}

/// A constant pattern compiled once.
macro_rules! static_re {
    ($name:ident, $pattern:expr) => {
        fn $name() -> &'static regex::Regex {
            static CELL: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
            CELL.get_or_init(|| $crate::js::re($pattern))
        }
    };
}
pub(crate) use static_re;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slices_count_utf16_units() {
        assert_eq!(slice16("abcdef", 1, 3), "bc");
        assert_eq!(head16("ab\u{1F600}cd", 3), "ab");
        assert_eq!(head16("ab\u{1F600}cd", 4), "ab\u{1F600}");
        assert_eq!(slice16("abc", 5, 9), "");
        assert_eq!(head16("", 4), "");
    }

    #[test]
    fn markdown_escape_keeps_plain_text_and_blocks_structure() {
        assert_eq!(esc_md("Play now"), "Play now");
        assert_eq!(esc_md("a|b\r\nc"), "a\\|b c");
        assert_eq!(esc_md("[x](http://e)"), "[x]\\(http://e)");
        assert_eq!(esc_md("a`b"), "a'b");
        assert_eq!(esc_md("<b>\"\u{e9}"), "&lt;b&gt;\"&#233;");
    }

    #[test]
    fn rect_text_rounds_to_two_decimals() {
        assert_eq!(
            fmt_rect4(Some(&[1.0, 2.505, 3.0, 4.125])),
            "[1, 2.51, 3, 4.13]"
        );
        assert_eq!(fmt_rect(Some(&[Some(1.0), None])), "[1, ?]");
        assert_eq!(fmt_rect(None), "-");
    }

    #[test]
    fn iso_dates_parse() {
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_iso_ms("2026-12-04"), Some(1_796_342_400_000));
        assert_eq!(
            parse_iso_ms("2026-12-04T10:00:00+01:00"),
            Some(1_796_342_400_000 + 9 * 3_600_000)
        );
        assert_eq!(parse_iso_ms("not a date"), None);
        assert_eq!(parse_iso_ms("2026-13-01"), None);
    }

    #[test]
    fn locale_order_of_identifiers() {
        assert_eq!(locale_compare("a", "B"), Ordering::Less);
        assert_eq!(locale_compare("a-b", "a.b"), Ordering::Less);
        assert_eq!(locale_compare("a1", "aa"), Ordering::Less);
        assert_eq!(locale_compare("a", "A"), Ordering::Less);
    }
}
