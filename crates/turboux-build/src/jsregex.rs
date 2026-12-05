//! Regular expressions of project files (`split.groups.json`), written in JavaScript syntax,
//! compiled for the linear-time `regex` engine.
//!
//! The text is translated so that each class keeps its JavaScript meaning (no flags, not the
//! Unicode mode): `\d`, `\w`, `\b` are ASCII; `\s` is the JavaScript white space set; `.` does
//! not match a line terminator; an unknown letter escape is the letter; a `{` that does not start
//! a quantifier is a literal. Features that need backtracking (lookahead, lookbehind,
//! backreferences) are refused with a message: the reference projects do not use them.

use std::fmt::Write as _;

/// Longest pattern text accepted, in bytes.
pub const MAX_PATTERN: usize = 8192;
/// Compiled program size limit of one pattern.
const SIZE_LIMIT: usize = 1 << 20;

const SPACE: &str =
    r"\t\n\x0B\x0C\r \xA0\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// Compiles a JavaScript pattern. The error text says what is not supported, or the error of
/// the engine.
pub fn compile(pattern: &str) -> Result<regex::Regex, String> {
    if pattern.len() > MAX_PATTERN {
        return Err(format!("pattern longer than {MAX_PATTERN} bytes"));
    }
    let text = translate(pattern)?;
    regex::RegexBuilder::new(&text)
        .size_limit(SIZE_LIMIT)
        .dfa_size_limit(SIZE_LIMIT)
        .nest_limit(100)
        .build()
        .map_err(|e| format!("Invalid regular expression: /{pattern}/: {e}"))
}

fn class_escape(c: char, out: &mut String) {
    match c {
        'd' => out.push_str("[0-9]"),
        'D' => out.push_str("[^0-9]"),
        'w' => out.push_str("[0-9A-Za-z_]"),
        'W' => out.push_str("[^0-9A-Za-z_]"),
        's' => {
            let _ = write!(out, "[{SPACE}]");
        }
        'S' => {
            let _ = write!(out, "[^{SPACE}]");
        }
        _ => {}
    }
}

fn literal(c: char, out: &mut String) {
    if c.is_ascii_punctuation() || c == ' ' || c == '#' {
        let _ = write!(out, "\\x{{{:X}}}", c as u32);
    } else {
        out.push(c);
    }
}

/// `{n}`, `{n,}` or `{n,m}` at the start of `rest`: the length of the quantifier text.
fn quantifier_len(rest: &[char]) -> Option<usize> {
    let mut i = 1;
    let digits = |i: &mut usize| {
        let s = *i;
        while rest.get(*i).is_some_and(char::is_ascii_digit) {
            *i += 1;
        }
        *i > s
    };
    if !digits(&mut i) {
        return None;
    }
    if rest.get(i) == Some(&',') {
        i += 1;
        digits(&mut i);
    }
    (rest.get(i) == Some(&'}')).then_some(i + 1)
}

/// Translates a JavaScript pattern into the syntax of the `regex` crate.
#[allow(clippy::many_single_char_names, clippy::too_many_lines)] // One scanner loop: i is the offset, c the text.
pub fn translate(p: &str) -> Result<String, String> {
    let c: Vec<char> = p.chars().collect();
    let mut out = String::with_capacity(p.len() + 16);
    let mut i = 0;
    let mut in_class = false;
    let mut class_start = false;
    let mut negated = false;
    while let Some(&ch) = c.get(i) {
        if ch == '\\' {
            let Some(&e) = c.get(i + 1) else {
                return Err("\\ at end of pattern".to_owned());
            };
            i += 2;
            match e {
                'd' | 'D' | 'w' | 'W' | 's' | 'S' => class_escape(e, &mut out),
                'b' if in_class => out.push_str(r"\x08"),
                'b' => out.push_str(r"(?-u:\b)"),
                'B' => out.push_str(r"(?-u:\B)"),
                't' | 'n' | 'r' | 'f' | 'v' => {
                    out.push('\\');
                    out.push(e);
                }
                '0' if !c.get(i).is_some_and(char::is_ascii_digit) => out.push_str(r"\x00"),
                '1'..='9' => return Err("backreferences are not supported".to_owned()),
                'k' if c.get(i) == Some(&'<') => {
                    return Err("named backreferences are not supported".to_owned())
                }
                'c' if c.get(i).is_some_and(char::is_ascii_alphabetic) => {
                    let l = c.get(i).copied().unwrap_or('A');
                    let _ = write!(out, "\\x{{{:X}}}", (l as u32) % 32);
                    i += 1;
                }
                'x' if c
                    .get(i..i + 2)
                    .is_some_and(|h| h.iter().all(char::is_ascii_hexdigit)) =>
                {
                    let h: String = c.get(i..i + 2).unwrap_or(&[]).iter().collect();
                    let _ = write!(out, "\\x{{{h}}}");
                    i += 2;
                }
                'u' if c
                    .get(i..i + 4)
                    .is_some_and(|h| h.iter().all(char::is_ascii_hexdigit)) =>
                {
                    let h: String = c.get(i..i + 4).unwrap_or(&[]).iter().collect();
                    let _ = write!(out, "\\x{{{h}}}");
                    i += 4;
                }
                // Any other escape is the character itself (identity escape).
                other => literal(other, &mut out),
            }
            class_start = false;
            continue;
        }
        if in_class {
            match ch {
                ']' if class_start => {
                    // "[]" matches nothing, "[^]" matches anything.
                    if negated {
                        out.truncate(out.len() - 2);
                        out.push_str(r"[\x00-\x{10FFFF}]");
                    } else {
                        out.truncate(out.len() - 1);
                        out.push_str("[a&&b]");
                    }
                    in_class = false;
                }
                ']' => {
                    out.push(']');
                    in_class = false;
                }
                '-' if c.get(i + 1) == Some(&'-') => {
                    out.push_str(r"-\x{2D}");
                    i += 1;
                }
                '[' | '&' | '~' => literal(ch, &mut out),
                _ => out.push(ch),
            }
            class_start = false;
            i += 1;
            continue;
        }
        match ch {
            '[' => {
                out.push('[');
                negated = c.get(i + 1) == Some(&'^');
                if negated {
                    out.push('^');
                    i += 1;
                }
                in_class = true;
                class_start = true;
                i += 1;
                continue;
            }
            '.' => out.push_str(r"[^\n\r\x{2028}\x{2029}]"),
            '(' if c.get(i + 1) == Some(&'?') => {
                let next = c.get(i + 2).copied();
                let after = c.get(i + 3).copied();
                match (next, after) {
                    (Some('=' | '!'), _) | (Some('<'), Some('=' | '!')) => {
                        return Err("lookahead and lookbehind are not supported".to_owned())
                    }
                    (Some(':'), _) => {
                        out.push_str("(?:");
                        i += 3;
                        continue;
                    }
                    (Some('<'), _) => {
                        out.push_str("(?<");
                        i += 3;
                        continue;
                    }
                    _ => return Err("invalid group".to_owned()),
                }
            }
            '{' => match quantifier_len(c.get(i..).unwrap_or(&[])) {
                Some(n) => {
                    for q in c.get(i..i + n).unwrap_or(&[]) {
                        out.push(*q);
                    }
                    i += n;
                    continue;
                }
                None => literal('{', &mut out),
            },
            '}' => literal('}', &mut out),
            _ => out.push(ch),
        }
        i += 1;
    }
    if in_class {
        return Err("missing ]".to_owned());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(p: &str, s: &str) -> bool {
        compile(p).unwrap().is_match(s)
    }

    #[test]
    fn javascript_meaning() {
        assert!(m(r"^\d+$", "123"));
        assert!(!m(r"^\d+$", "\u{0663}"));
        assert!(m(r"^\w+$", "ab_9"));
        assert!(!m(r"^\w$", "\u{e9}"));
        assert!(m(r"a\sb", "a\u{a0}b"));
        assert!(!m(r"^a.b$", "a\rb"));
        assert!(m(r"^a{$", "a{"));
        assert!(m(r"^a{2}$", "aa"));
        assert!(m(r"\bfoo\b", "x foo y"));
        assert!(m(r"^[\w-]+$", "a-b"));
        assert!(m(r"^[^]$", "\n"));
        assert!(!m(r"[]", "a"));
        assert!(m(r"^\/x$", "/x"));
        assert!(m(r"^\p$", "p"));
        assert!(m(r"^[a[]$", "["));
        assert!(m("^(wallet[A-Z]|WALLET|CICO$)", "walletX"));
    }

    #[test]
    fn unsupported_features_are_refused() {
        assert!(compile(r"a(?=b)").is_err());
        assert!(compile(r"(?<!a)b").is_err());
        assert!(compile(r"(a)\1").is_err());
        assert!(compile("(").is_err());
        assert!(compile("[a").is_err());
    }
}
