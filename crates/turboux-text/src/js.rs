//! Numbers and strings with the semantics of JavaScript.

use std::cmp::Ordering;

pub use turboux_core::json::{is_js_space as is_space, js_len as len, js_trim as trim};
pub use turboux_core::validate::bodies::js_round as round;

/// The characters of `\s` in a JavaScript regular expression, as the body of a character class
/// of the `regex` crate (Unicode mode). It differs from the `\s` of `regex`: U+0085 is out,
/// U+FEFF is in.
pub const JS_SPACE_CLASS: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// The characters of `\s` for a text read as latin1 (one character per byte), as the body of a
/// character class of a `regex::bytes` pattern with Unicode off.
pub const LATIN1_SPACE_CLASS: &str = r"\t\n\x0B\x0C\r \xA0";

/// True for a byte of `\s` in a latin1 text (a page read with `readFileSync(f, 'latin1')`).
pub fn is_latin1_space(b: u8) -> bool {
    matches!(b, b'\t' | b'\n' | 0x0B | 0x0C | b'\r' | b' ' | 0xA0)
}

/// A latin1 text: each byte becomes the character of the same code (`readFileSync(f, 'latin1')`).
pub fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| char::from(b)).collect()
}

/// `String(n)` of a number: the shortest round-trip digits in the ECMAScript layout, `NaN`,
/// `Infinity`, `-Infinity`; `0` for negative zero.
pub fn number_text(n: f64) -> String {
    if n.is_nan() {
        "NaN".to_owned()
    } else if n.is_infinite() {
        if n > 0.0 { "Infinity" } else { "-Infinity" }.to_owned()
    } else {
        turboux_core::json::js_number_text(n)
    }
}

/// Order of two strings as JavaScript compares them (`a < b`, `Array.prototype.sort()`): by
/// UTF-16 code units.
pub fn cmp(a: &str, b: &str) -> Ordering {
    if a.is_ascii() && b.is_ascii() {
        return a.cmp(b);
    }
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Sorts strings as `Array.prototype.sort()` with no comparator does (UTF-16 order, stable).
pub fn sort_strings<S: AsRef<str>>(list: &mut [S]) {
    list.sort_by(|a, b| cmp(a.as_ref(), b.as_ref()));
}

/// `s.padEnd(n)` with spaces, counting UTF-16 units.
pub fn pad_end(s: &str, n: usize) -> String {
    let l = len(s);
    let mut out = String::with_capacity(s.len() + n.saturating_sub(l));
    out.push_str(s);
    for _ in l..n {
        out.push(' ');
    }
    out
}

/// `s.padStart(n)` with spaces, counting UTF-16 units.
pub fn pad_start(s: &str, n: usize) -> String {
    let l = len(s);
    let mut out = String::with_capacity(s.len() + n.saturating_sub(l));
    for _ in l..n {
        out.push(' ');
    }
    out.push_str(s);
    out
}

/// `Math.round(x * 100) / 100`: the 2 decimal rounding of the reference.
pub fn round2(x: f64) -> f64 {
    round(x * 100.0) / 100.0
}

/// `x.toFixed(0)`: the nearest integer of the exact value, ties up, `-` kept for a negative
/// value that rounds to zero.
pub fn to_fixed0(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_owned();
    }
    if x.abs() >= 1e21 {
        return number_text(x);
    }
    let neg = x < 0.0;
    let a = x.abs();
    let f = a.floor();
    let n = if a - f >= 0.5 { f + 1.0 } else { f };
    let digits = format!("{n:.0}");
    if neg {
        format!("-{digits}")
    } else {
        digits
    }
}

/// Length of the longest `StrDecimalLiteral` prefix of `s` (sign, `Infinity`, digits, fraction,
/// exponent), 0 when there is none.
fn decimal_prefix(s: &str) -> usize {
    let b = s.as_bytes();
    let mut i = 0;
    if matches!(b.first(), Some(b'+' | b'-')) {
        i = 1;
    }
    if s.get(i..).is_some_and(|r| r.starts_with("Infinity")) {
        return i + 8;
    }
    let digits = |from: usize| {
        let mut j = from;
        while b.get(j).is_some_and(u8::is_ascii_digit) {
            j += 1;
        }
        j
    };
    let int_end = digits(i);
    let mut end = int_end;
    let mut any = int_end > i;
    if b.get(end) == Some(&b'.') {
        let frac_end = digits(end + 1);
        if frac_end > end + 1 || any {
            any = any || frac_end > end + 1;
            end = frac_end;
        }
    }
    if !any {
        return 0;
    }
    if matches!(b.get(end), Some(b'e' | b'E')) {
        let mut k = end + 1;
        if matches!(b.get(k), Some(b'+' | b'-')) {
            k += 1;
        }
        let exp_end = digits(k);
        if exp_end > k {
            end = exp_end;
        }
    }
    end
}

/// The value of a complete `StrDecimalLiteral` (as [`decimal_prefix`] accepts it).
fn parse_decimal(t: &str) -> f64 {
    let (neg, body) = match t.as_bytes().first() {
        Some(b'-') => (true, t.get(1..).unwrap_or("")),
        Some(b'+') => (false, t.get(1..).unwrap_or("")),
        _ => (false, t),
    };
    let v = if body == "Infinity" {
        f64::INFINITY
    } else {
        // Rust reads "1.", ".5" and "1.e5" as JavaScript does; the prefix scan above has
        // refused every form that the two grammars treat differently ("inf", "nan", "_").
        body.parse::<f64>().unwrap_or(f64::NAN)
    };
    if neg {
        -v
    } else {
        v
    }
}

/// The value of the digits of a `0x`, `0o` or `0b` literal, rounded once to the nearest
/// `f64` when it has at most 128 bits; `NaN` for an empty text or a digit out of the radix.
fn radix_value(digits: &str, radix: u32) -> f64 {
    if digits.is_empty() {
        return f64::NAN;
    }
    let mut exact: Option<u128> = Some(0);
    let mut approx = 0.0_f64;
    for c in digits.chars() {
        let Some(d) = c.to_digit(radix) else {
            return f64::NAN;
        };
        exact = exact
            .and_then(|v| v.checked_mul(u128::from(radix)))
            .and_then(|v| v.checked_add(u128::from(d)));
        approx = approx * f64::from(radix) + f64::from(d);
    }
    #[allow(clippy::cast_precision_loss)] // The conversion rounds to nearest, as JavaScript does.
    exact.map_or(approx, |v| v as f64)
}

/// `Number(text)` (`StringToNumber`): white space trimmed, an empty text is 0, a decimal
/// literal or `Infinity` with an optional sign, a `0x`, `0o` or `0b` integer with no sign;
/// anything else is `NaN`.
pub fn to_number(text: &str) -> f64 {
    let t = trim(text);
    if t.is_empty() {
        return 0.0;
    }
    let lower = t.get(..2).map(str::to_ascii_lowercase);
    let radix = match lower.as_deref() {
        Some("0x") => Some(16),
        Some("0o") => Some(8),
        Some("0b") => Some(2),
        _ => None,
    };
    if let Some(radix) = radix {
        return radix_value(t.get(2..).unwrap_or(""), radix);
    }
    if decimal_prefix(t) == t.len() {
        parse_decimal(t)
    } else {
        f64::NAN
    }
}

/// `parseFloat(text)`: the longest decimal prefix after leading white space, else `NaN`.
pub fn parse_float(text: &str) -> f64 {
    let t = text.trim_start_matches(is_space);
    let end = decimal_prefix(t);
    if end == 0 {
        return f64::NAN;
    }
    t.get(..end).map_or(f64::NAN, parse_decimal)
}

/// `escHtml` of `tux/lib/geom-util.mjs`: `& < > "` as entities, and every UTF-16 unit from
/// U+007F up as a decimal entity, so the output is ASCII.
pub fn esc_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 16);
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c if u32::from(c) < 0x7f => out.push(c),
            c => {
                let mut units = [0u16; 2];
                for u in c.encode_utf16(&mut units) {
                    out.push_str("&#");
                    out.push_str(&u.to_string());
                    out.push(';');
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `(text, String(Number(text)), String(parseFloat(text)))`, printed by Node 22. The union
    /// of the cases of the former `turboux-lint`, `turboux-build` and `turboux-contract` copies,
    /// plus the forms where those copies differed (`0o`, `0b`, long hexadecimal integers).
    const NUMBERS: &[(&str, &str, &str)] = &[
        ("", "0", "NaN"),
        (" 12.5 ", "12.5", "12.5"),
        ("12px", "NaN", "12"),
        ("inf", "NaN", "NaN"),
        ("0x10", "16", "0"),
        ("0X1f", "31", "0"),
        ("0x", "NaN", "0"),
        ("0o17", "15", "0"),
        ("0O8", "NaN", "0"),
        ("0b101", "5", "0"),
        ("0b2", "NaN", "0"),
        ("-0x10", "NaN", "0"),
        ("1.", "1", "1"),
        (".5", "0.5", "0.5"),
        (".", "NaN", "NaN"),
        ("1.e5", "100000", "100000"),
        (".e5", "NaN", "NaN"),
        ("+.5", "0.5", "0.5"),
        ("-.5e-3", "-0.0005", "-0.0005"),
        ("1e", "NaN", "1"),
        ("1e+", "NaN", "1"),
        ("1ex", "NaN", "1"),
        ("1e3x", "NaN", "1000"),
        ("50%", "NaN", "50"),
        ("px", "NaN", "NaN"),
        ("--1", "NaN", "NaN"),
        ("+-1", "NaN", "NaN"),
        ("Infinity", "Infinity", "Infinity"),
        ("-Infinity", "-Infinity", "-Infinity"),
        ("+Infinity", "Infinity", "Infinity"),
        ("infinity", "NaN", "NaN"),
        ("Infinityx", "NaN", "Infinity"),
        ("1_000", "NaN", "1"),
        ("\u{a0}12\u{feff}", "12", "12"),
        ("\u{85} 1", "NaN", "NaN"),
        ("0x1fffffffffffff1", "144115188075855860", "0"),
        ("00012", "12", "12"),
        ("1e400", "Infinity", "Infinity"),
        ("-0", "0", "0"),
        ("+5", "5", "5"),
        (" \n42\t", "42", "42"),
    ];

    #[test]
    fn numbers_read_as_javascript_does() {
        for (text, number, float) in NUMBERS {
            assert_eq!(number_text(to_number(text)), *number, "Number({text:?})");
            assert_eq!(
                number_text(parse_float(text)),
                *float,
                "parseFloat({text:?})"
            );
        }
        assert!(to_number("-0").is_sign_negative());
    }

    #[test]
    fn rounding_matches_math_round_and_to_fixed() {
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(0.499_999_999_999_999_94), 0.0);
        assert!(round(f64::NAN).is_nan());
        assert_eq!(round(f64::INFINITY), f64::INFINITY);
        assert_eq!(to_fixed0(0.5), "1");
        assert_eq!(to_fixed0(55.5), "56");
        assert_eq!(to_fixed0(-0.4), "-0");
        assert_eq!(to_fixed0(41.6), "42");
        assert_eq!(round2(1.005), 1.0);
        assert_eq!(round2(2.345), 2.35);
    }

    #[test]
    fn number_text_is_string_of_number() {
        for (n, t) in [
            (f64::NAN, "NaN"),
            (f64::INFINITY, "Infinity"),
            (f64::NEG_INFINITY, "-Infinity"),
            (-0.0, "0"),
            (1e21, "1e+21"),
            (1.5e-7, "1.5e-7"),
            (0.1 + 0.2, "0.30000000000000004"),
        ] {
            assert_eq!(number_text(n), t);
        }
    }

    #[test]
    fn strings_compare_pad_and_escape_as_javascript_does() {
        // U+FF61 is above U+1F600 in UTF-8 order but below it in UTF-16 order.
        assert_eq!(cmp("\u{1F600}", "\u{FF61}"), Ordering::Less);
        assert_eq!(cmp("B", "a"), Ordering::Less);
        let mut list = vec!["b", "\u{1F600}", "\u{FF61}", "a"];
        sort_strings(&mut list);
        assert_eq!(list, ["a", "b", "\u{1F600}", "\u{FF61}"]);
        assert_eq!(pad_end("\u{1F600}", 4), "\u{1F600}  ");
        assert_eq!(pad_start("ab", 4), "  ab");
        assert_eq!(pad_end("abcdef", 2), "abcdef");
        assert_eq!(
            esc_html("<a \"x\">\u{e9}\u{1F600}\u{7f}&"),
            "&lt;a &quot;x&quot;&gt;&#233;&#55357;&#56832;&#127;&amp;"
        );
        assert_eq!(latin1(b"a\xe9"), "a\u{e9}");
        assert!(is_latin1_space(0xA0) && !is_latin1_space(0x85));
    }
}
