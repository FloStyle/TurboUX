//! The text-level HTML and CSS rules of the component templates (`sanitizeHtml` and
//! `cssRulesFor` of `tux/lib/components.mjs`). The component registry writes the templates
//! with [`sanitize_html`]; the kit embeds them with the rules of [`css_rules_for`].
//!
//! Both functions follow the regular expressions of the reference with the JavaScript meaning
//! of their classes: `\s` is [`crate::js::JS_SPACE_CLASS`], `\b` and the `i` flag are ASCII.
//! The `regex` crate gives `\s`, `\b` and `(?i)` a Unicode meaning (for example `(?i)s`
//! matches U+017F), so the patterns spell the classes out.

use std::sync::OnceLock;

use regex::Regex;

/// `cssRulesFor`: the CSS rules of a text whose selector names one of the classes. Text based:
/// a rule is `selector{body}` at the top level or inside one `@media` block.
pub fn css_rules_for(css: &str, classes: &[String]) -> String {
    static COMMENT: OnceLock<Option<Regex>> = OnceLock::new();
    static RULE: OnceLock<Option<Regex>> = OnceLock::new();
    if classes.is_empty() {
        return String::new();
    }
    let alts: Vec<String> = classes.iter().map(|c| regex::escape(c)).collect();
    let Ok(cls) = Regex::new(&format!(r"\.(?:{})(?:[^A-Za-z0-9_\-]|$)", alts.join("|"))) else {
        return String::new();
    };
    let (Some(comment), Some(rule)) = (
        COMMENT.get_or_init(|| Regex::new(r"/\*[\s\S]*?\*/").ok()),
        RULE.get_or_init(|| Regex::new(r"([^{}@]+)\{([^{}]*)\}").ok()),
    ) else {
        return String::new();
    };
    let text = comment.replace_all(css, "");
    let mut out = Vec::new();
    for c in rule.captures_iter(&text) {
        let (Some(sel), Some(body)) = (c.get(1), c.get(2)) else {
            continue;
        };
        if cls.is_match(sel.as_str()) {
            out.push(format!(
                "{}{{{}}}",
                crate::js::trim(sel.as_str()),
                crate::js::trim(body.as_str())
            ));
        }
    }
    out.join("\n")
}

// ------------------------------------------------------------------ sanitize

const BLOCK_TAGS: [&str; 7] = [
    "script", "iframe", "object", "embed", "frame", "frameset", "noscript",
];

fn is_word(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Closing tags `</name\s*>` of the block tags, per tag, as (start, end) byte ranges.
fn closing_tags(html: &str) -> Vec<Vec<(usize, usize)>> {
    let mut out = vec![Vec::new(); BLOCK_TAGS.len()];
    let mut from = 0;
    while let Some(off) = html.get(from..).and_then(|t| t.find("</")) {
        let start = from + off;
        let rest = html.get(start + 2..).unwrap_or("");
        let run = rest.bytes().take_while(u8::is_ascii_alphabetic).count();
        let name = rest.get(..run).unwrap_or("").to_ascii_lowercase();
        if let Some(t) = BLOCK_TAGS.iter().position(|n| *n == name) {
            let after = rest.get(run..).unwrap_or("");
            let spaces: usize = after
                .chars()
                .take_while(|&c| crate::js::is_space(c))
                .map(char::len_utf8)
                .sum();
            if after.get(spaces..).is_some_and(|a| a.starts_with('>')) {
                if let Some(list) = out.get_mut(t) {
                    list.push((start, start + 2 + run + spaces + 1));
                }
            }
        }
        from = start + 2;
    }
    out
}

fn ci(word: &str) -> String {
    word.chars()
        .map(|c| {
            if c.is_ascii_alphabetic() {
                format!("[{}{}]", c.to_ascii_lowercase(), c.to_ascii_uppercase())
            } else {
                regex::escape(&c.to_string())
            }
        })
        .collect()
}

struct SanitizeRes {
    tags: Regex,
    on: Regex,
    js_url: Regex,
}

fn sanitize_res() -> Option<&'static SanitizeRes> {
    static R: OnceLock<Option<SanitizeRes>> = OnceLock::new();
    R.get_or_init(|| {
        let s = crate::js::JS_SPACE_CLASS;
        let names = |list: &[&str]| list.iter().map(|w| ci(w)).collect::<Vec<_>>().join("|");
        let tags = Regex::new(&format!(
            r"<(?:{})(?-u:\b)[^>]*>",
            names(&[
                "script", "iframe", "object", "embed", "frame", "frameset", "base", "meta", "link"
            ])
        ))
        .ok()?;
        let on = Regex::new(&format!(
            r#"[{s}]+{}[a-zA-Z]+[{s}]*=[{s}]*("[^"]*"|'[^']*'|[^{s}>]+)"#,
            ci("on")
        ))
        .ok()?;
        let jsu = ci("javascript:");
        let js_url = Regex::new(&format!(
            r#"[{s}]+(?:{})[{s}]*=[{s}]*("[{s}]*{jsu}[^"]*"|'[{s}]*{jsu}[^']*'|{jsu}[^{s}>]+)"#,
            names(&[
                "href",
                "src",
                "xlink:href",
                "action",
                "formaction",
                "poster"
            ])
        ))
        .ok()?;
        Some(SanitizeRes { tags, on, js_url })
    })
    .as_ref()
}

/// `sanitizeHtml`: the text-level copy of the sanitize rules, applied before a template is
/// written (no `<script>`, `<iframe>`, `<object>`, `<embed>`, `<frame>`, `<frameset>`,
/// `<noscript>` block, no `<base>`, `<meta>`, `<link>` tag, no `on*` attribute, no `javascript:`
/// URL). Linear in the text length.
pub fn sanitize_html(html: &str) -> String {
    let closers = closing_tags(html);
    let mut out = String::with_capacity(html.len());
    let mut i = 0;
    'scan: while let Some(c) = html.get(i..).and_then(|t| t.chars().next()) {
        if c == '<' {
            let rest = html.get(i + 1..).unwrap_or("");
            for (t, name) in BLOCK_TAGS.iter().enumerate() {
                let head = rest.get(..name.len());
                if !head.is_some_and(|h| h.eq_ignore_ascii_case(name)) {
                    continue;
                }
                if is_word(rest.get(name.len()..).and_then(|r| r.chars().next())) {
                    continue;
                }
                let from = i + 1 + name.len();
                let list = closers.get(t).map_or(&[][..], Vec::as_slice);
                let k = list.partition_point(|&(s, _)| s < from);
                if let Some(&(_, end)) = list.get(k) {
                    i = end;
                    continue 'scan;
                }
            }
        }
        out.push(c);
        i += c.len_utf8();
    }
    let Some(re) = sanitize_res() else {
        return String::new();
    };
    let a = re.tags.replace_all(&out, "");
    let b = re.on.replace_all(&a, "");
    re.js_url.replace_all(&b, "").into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The test of the former `turboux-lint` copy.
    #[test]
    fn sanitize_matches_the_reference_test() {
        let s = sanitize_html("<div onclick=\"x()\" class=\"a\"><script>alert(1)</script><a href=\"javascript:alert(1)\">t</a><iframe src=\"x\"></iframe><object data=\"y\"></object><img src=\"img/a.png\" onerror=bad()></div>");
        let lower = s.to_lowercase();
        for bad in [
            "script",
            "onclick",
            "onerror",
            "javascript:",
            "iframe",
            "object",
        ] {
            assert!(!lower.contains(bad), "{bad} in {s}");
        }
        assert!(s.contains("<img src=\"img/a.png\""), "{s}");
        assert_eq!(sanitize_html("<frameset x>a</frameset >b"), "b");
        assert_eq!(sanitize_html("<SCRIPT>x</script\t>y"), "y");
        assert_eq!(sanitize_html("<script>no end"), "no end");
        assert_eq!(
            sanitize_html("<scripts>a</scripts>"),
            "<scripts>a</scripts>"
        );
    }

    /// The case of the former `turboux-contract` copy, and the inputs where the two copies
    /// differed: `(?i)`, `\s` and `\b` of the `regex` crate are Unicode, those of JavaScript
    /// are not. Expected values printed by Node 22 with the reference `sanitizeHtml`.
    #[test]
    fn sanitize_keeps_the_javascript_classes() {
        for (input, want) in [
            (
                "<p onclick=\"x\">a<script>bad()</script><iframe src=x></iframe><b>b</b><a href=\"javascript:x\">c</a></p>",
                "<p>a<b>b</b><a>c</a></p>",
            ),
            // U+017F (long s) is not "s" for the `i` flag of JavaScript.
            (
                "<\u{17f}cript>x</\u{17f}cript>",
                "<\u{17f}cript>x</\u{17f}cript>",
            ),
            // U+FEFF is white space in JavaScript, U+0085 is not.
            ("<a\u{feff}onclick=x>t</a>", "<a>t</a>"),
            ("<a\u{85}onclick=x>t</a>", "<a\u{85}onclick=x>t</a>"),
            // `\b` is ASCII: an accented letter after the name is a boundary.
            ("<script\u{e9}>x</script>y", "y"),
            // The first closing tag ends the block.
            ("<script>a</script >b</script>c", "b</script>c"),
            ("<a href = \u{2028}javascript:x>t</a>", "<a>t</a>"),
            ("<IMG SRC=x OnError=y>", "<IMG SRC=x>"),
        ] {
            assert_eq!(sanitize_html(input), want, "{input:?}");
        }
    }

    #[test]
    fn css_rules_match_the_reference() {
        assert_eq!(
            css_rules_for(
                ".a{color:red}\n.b .a:hover{x:1}\n.ab{y:2}\n@media (x){.a{z:3}}",
                &["a".to_owned()]
            ),
            ".a{color:red}\n.b .a:hover{x:1}\n.a{z:3}"
        );
        assert_eq!(css_rules_for(".a{x:1}", &[]), "");
        assert_eq!(
            css_rules_for(
                "/* .a{no:1} */ .a-b{x:1} .a.b{y:2}\n.c,.a {z:3}",
                &["a".to_owned(), "b".to_owned()]
            ),
            ".a.b{y:2}\n.c,.a{z:3}"
        );
        // A class with regular expression characters is matched literally.
        assert_eq!(
            css_rules_for(".a+b{x:1} .aab{y:1}", &["a+b".to_owned()]),
            ".a+b{x:1}"
        );
    }
}
