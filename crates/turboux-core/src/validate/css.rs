//! CSS value rules of override records (`PROPS` and `FORBIDDEN_VALUE` of `tux/lib/overrides.mjs`).
//!
//! An override value reaches a generated style sheet. The rules are an allow list per
//! property ([`CssProperty`]) and a deny list of text that must never reach a style sheet,
//! whatever the property: `url(`, `expression`, `@import` (any case), `<`, `>`, `{`, `}`, `;`,
//! `!`, `\`, `"`, `/*` and control characters. The deny list runs first, then the form of the
//! property. The regular expressions of the reference are ported as hand-written matchers.

use crate::json::{is_js_space, js_len};
use crate::model::records::CssProperty;

/// Longest value: 120 characters.
pub const MAX_VALUE: usize = 120;

/// True when the text holds something that must never reach a style sheet.
pub fn forbidden_value(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    lower.contains("url(")
        || lower.contains("expression")
        || lower.contains("@import")
        || lower.contains("/*")
        || s.chars().any(|c| {
            matches!(c, '<' | '>' | '{' | '}' | ';' | '!' | '\\' | '"')
                || (c as u32) < 0x20
                || c == '\u{7f}'
        })
}

/// True when a selector or a state key holds a character that could break out of a rule
/// (`FORBIDDEN_SELECTOR`: `{`, `}`, `<`, `;`, `@`, `/*`, control characters).
pub fn forbidden_selector(s: &str) -> bool {
    s.contains("/*")
        || s.chars()
            .any(|c| matches!(c, '{' | '}' | '<' | ';' | '@') || (c as u32) < 0x20 || c == '\u{7f}')
}

/// End of a `NUM` match (`-?(?:\d+(?:\.\d+)?|\.\d+)`) that starts at `i`, or `None`.
fn num(b: &[u8], mut i: usize) -> Option<usize> {
    if b.get(i) == Some(&b'-') {
        i += 1;
    }
    let digits = |from: usize| -> usize {
        let mut j = from;
        while b.get(j).is_some_and(u8::is_ascii_digit) {
            j += 1;
        }
        j
    };
    let after_int = digits(i);
    if after_int > i {
        if b.get(after_int) == Some(&b'.') {
            let after_frac = digits(after_int + 1);
            if after_frac > after_int + 1 {
                return Some(after_frac);
            }
        }
        Some(after_int)
    } else if b.get(i) == Some(&b'.') {
        let after_frac = digits(i + 1);
        (after_frac > i + 1).then_some(after_frac)
    } else {
        None
    }
}

/// End of `NUM` followed by one of the units, or `None`.
fn num_unit(b: &[u8], i: usize, units: &[&[u8]]) -> Option<usize> {
    let end = num(b, i)?;
    let rest = b.get(end..)?;
    units
        .iter()
        .find(|u| rest.starts_with(u))
        .map(|u| end + u.len())
}

fn whole(b: &[u8], end: Option<usize>) -> bool {
    end == Some(b.len())
}

/// `^NUM px( NUM px)?$`.
fn is_translate(b: &[u8]) -> bool {
    let Some(first) = num_unit(b, 0, &[b"px"]) else {
        return false;
    };
    if first == b.len() {
        return true;
    }
    b.get(first) == Some(&b' ') && whole(b, num_unit(b, first + 1, &[b"px"]))
}

/// `^(NUM(px|%)|auto)$`.
fn is_size(b: &[u8]) -> bool {
    b == b"auto" || whole(b, num_unit(b, 0, &[b"px", b"%"]))
}

/// `^NUM(px|%)( NUM(px|%)){0,3}$`.
fn is_radius(b: &[u8]) -> bool {
    let mut end = match num_unit(b, 0, &[b"px", b"%"]) {
        Some(e) => e,
        None => return false,
    };
    for _ in 0..3 {
        if end == b.len() {
            return true;
        }
        if b.get(end) != Some(&b' ') {
            return false;
        }
        end = match num_unit(b, end + 1, &[b"px", b"%"]) {
            Some(e) => e,
            None => return false,
        };
    }
    end == b.len()
}

/// `^(0|1|0?\.\d+|1\.0+)$`.
fn is_opacity(s: &str) -> bool {
    let b = s.as_bytes();
    if s == "0" || s == "1" {
        return true;
    }
    let frac = |from: usize, only_zero: bool| -> bool {
        b.get(from..).is_some_and(|r| {
            !r.is_empty()
                && r.iter().all(|c| {
                    if only_zero {
                        *c == b'0'
                    } else {
                        c.is_ascii_digit()
                    }
                })
        })
    };
    match b {
        [b'.', ..] => frac(1, false),
        [b'0', b'.', ..] => frac(2, false),
        [b'1', b'.', ..] => frac(2, true),
        _ => false,
    }
}

/// `^(?:[1-9]00|normal|bold|bolder|lighter)$`.
fn is_font_weight(s: &str) -> bool {
    matches!(s, "normal" | "bold" | "bolder" | "lighter")
        || matches!(s.as_bytes(), [b'1'..=b'9', b'0', b'0'])
}

/// `^(#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/deg]+\)|[a-z]{3,30})$` with the `i` flag.
pub fn is_color(s: &str) -> bool {
    if let Some(hex) = s.strip_prefix('#') {
        return (3..=8).contains(&hex.len()) && hex.bytes().all(|c| c.is_ascii_hexdigit());
    }
    let lower = s.to_ascii_lowercase();
    for f in ["rgba(", "rgb(", "hsla(", "hsl("] {
        if let Some(rest) = lower.strip_prefix(f) {
            if let Some(inner) = rest.strip_suffix(')') {
                return !inner.is_empty()
                    && inner.chars().all(|c| {
                        c.is_ascii_digit()
                            || matches!(c, '.' | ',' | '%' | '/' | 'd' | 'e' | 'g')
                            || is_js_space(c)
                    });
            }
        }
    }
    (3..=30).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphabetic())
}

/// True when the trimmed value has the form that the property allows.
pub fn value_form_ok(prop: CssProperty, s: &str) -> bool {
    let b = s.as_bytes();
    match prop {
        CssProperty::Translate => is_translate(b),
        CssProperty::Width | CssProperty::Height => is_size(b),
        CssProperty::Color | CssProperty::BackgroundColor => is_color(s),
        CssProperty::FontSize => whole(b, num_unit(b, 0, &[b"px"])),
        CssProperty::FontWeight => is_font_weight(s),
        CssProperty::Opacity => is_opacity(s),
        CssProperty::BorderRadius => is_radius(b),
        CssProperty::Visibility => s == "hidden" || s == "visible",
        CssProperty::Display => s == "none" || s == "inline-block",
        CssProperty::Position => s == "relative",
        CssProperty::Left | CssProperty::Top => whole(b, num_unit(b, 0, &[b"px"])),
    }
}

/// Why a CSS value was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CssValueError {
    /// Empty after trim, or longer than [`MAX_VALUE`].
    EmptyOrTooLong,
    /// Holds forbidden text.
    Forbidden,
    /// Not the form of the property.
    WrongForm,
}

/// Checks one trimmed value for a property, in the order of the reference: length, forbidden
/// text, form.
pub fn check_value(prop: CssProperty, trimmed: &str) -> Result<(), CssValueError> {
    if trimmed.is_empty() || js_len(trimmed) > MAX_VALUE {
        return Err(CssValueError::EmptyOrTooLong);
    }
    if forbidden_value(trimmed) {
        return Err(CssValueError::Forbidden);
    }
    if !value_form_ok(prop, trimmed) {
        return Err(CssValueError::WrongForm);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use CssProperty as P;

    #[test]
    fn allowed_forms() {
        for (p, v) in [
            (P::Translate, "10px"),
            (P::Translate, "-1.5px .5px"),
            (P::Width, "auto"),
            (P::Width, "50%"),
            (P::Height, "12.25px"),
            (P::Color, "#fff"),
            (P::Color, "#A0B0C0D0"),
            (P::Color, "RGBA(0, 0, 0, 0.5)"),
            (P::Color, "hsl(120deg 50% 50% / 1)"),
            (P::Color, "red"),
            (P::BackgroundColor, "transparent"),
            (P::FontSize, "24px"),
            (P::FontWeight, "700"),
            (P::FontWeight, "bold"),
            (P::Opacity, "0"),
            (P::Opacity, ".5"),
            (P::Opacity, "0.25"),
            (P::Opacity, "1.00"),
            (P::BorderRadius, "4px 50% 1px 0px"),
            (P::Visibility, "hidden"),
            (P::Display, "inline-block"),
            (P::Position, "relative"),
            (P::Left, "-3px"),
        ] {
            assert_eq!(check_value(p, v), Ok(()), "{p} {v}");
        }
    }

    #[test]
    fn hostile_values() {
        for (p, v, why) in [
            (
                P::Color,
                "url(javascript:alert(1))",
                CssValueError::Forbidden,
            ),
            (P::Color, "URL(x)", CssValueError::Forbidden),
            (P::Color, "expression(alert(1))", CssValueError::Forbidden),
            (P::Color, "ExPrEsSiOn", CssValueError::Forbidden),
            (P::Color, "@import 'x'", CssValueError::Forbidden),
            (P::Color, "red;}body{x:y", CssValueError::Forbidden),
            (P::Color, "red}", CssValueError::Forbidden),
            (P::Color, "red</style><script>", CssValueError::Forbidden),
            (P::Color, "red !important", CssValueError::Forbidden),
            (P::Color, "re\\64", CssValueError::Forbidden),
            (P::Color, "\"red\"", CssValueError::Forbidden),
            (P::Color, "red/*x*/", CssValueError::Forbidden),
            (P::Color, "red\u{0}", CssValueError::Forbidden),
            (P::Color, "red\u{7f}", CssValueError::Forbidden),
            (P::Color, "red\nblue", CssValueError::Forbidden),
            (P::Color, "", CssValueError::EmptyOrTooLong),
            (P::Color, &"a".repeat(121), CssValueError::EmptyOrTooLong),
            (P::Color, "rgb(var(--x))", CssValueError::WrongForm),
            (P::Color, "#ggg", CssValueError::WrongForm),
            (P::Color, "r3d", CssValueError::WrongForm),
            (P::Color, "\u{0440}ed", CssValueError::WrongForm),
            (P::Width, "10em", CssValueError::WrongForm),
            (P::Width, "calc(1px + 2px)", CssValueError::WrongForm),
            (P::FontSize, "24PX", CssValueError::WrongForm),
            (P::FontSize, "1.px", CssValueError::WrongForm),
            (P::Translate, "1px  2px", CssValueError::WrongForm),
            (P::Translate, "1px 2px 3px", CssValueError::WrongForm),
            (P::Opacity, "1.5", CssValueError::WrongForm),
            (P::Opacity, "00.5", CssValueError::WrongForm),
            (P::FontWeight, "050", CssValueError::WrongForm),
            (
                P::BorderRadius,
                "1px 1px 1px 1px 1px",
                CssValueError::WrongForm,
            ),
            (P::Display, "block", CssValueError::WrongForm),
            (P::Position, "fixed", CssValueError::WrongForm),
        ] {
            assert_eq!(check_value(p, v), Err(why), "{p} {v:?}");
        }
    }

    #[test]
    fn selectors() {
        assert!(!forbidden_selector(".a > .b:nth-child(2)"));
        assert!(forbidden_selector(".a{}"));
        assert!(forbidden_selector("@media"));
        assert!(forbidden_selector(".a/*x*/"));
        assert!(forbidden_selector(".a;"));
        assert!(forbidden_selector("<x"));
    }
}
