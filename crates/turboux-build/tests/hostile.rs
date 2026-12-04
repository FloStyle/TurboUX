//! Hostile inputs: malformed, huge, deeply nested, wrong encoding, path tricks, values that try
//! to close the config script. Each case returns a value or an error, never a panic.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;

use common::*;
use turboux_build::chunks::{
    compile_groups, cut_script, declared_names, join_chunks, parse_chunk_file, scan_statements,
};
use turboux_build::config::{config_tokens, normalize_grid};
use turboux_build::js::{self, JsValue};
use turboux_build::jsregex;
use turboux_build::legacy_html::{assemble_split, scan_blocks, split_html};
use turboux_build::sanitize::sanitize_template;
use turboux_build::{build_html, load_project, BuildOptions, Mode, Runtime};

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn bytes(&mut self, n: usize, alphabet: &[u8]) -> Vec<u8> {
        (0..n)
            .map(|_| alphabet[(self.next() % alphabet.len() as u64) as usize])
            .collect()
    }
}

const HTML_ALPHABET: &[u8] = b"<>/!-'\"`$\\{}()[];:=*abcdefgilnprstuvxyzSCRIPTYLE \t\r\n\xa0\xff\x00\x80tux-embedded:0123456789.";

#[test]
fn random_bytes_never_panic_the_scanners() {
    let mut r = Rng(0x9e37_79b9_7f4a_7c15);
    let rules = compile_groups(
        &js::parse(br#"{"groups":[{"group":"a","match":"."}]}"#, 1 << 10, "g").unwrap(),
    )
    .unwrap();
    for i in 0..3000 {
        let n = (r.next() % 400) as usize;
        let b = r.bytes(n, HTML_ALPHABET);
        let _ = scan_blocks(&b);
        if let Ok(s) = split_html(&b) {
            assert_eq!(assemble_split(&s).unwrap(), b, "case {i}");
        }
        let sc = scan_statements(&b);
        assert_eq!(sc.skeleton.len(), b.len());
        assert!(sc.cuts.windows(2).all(|w| w[0] < w[1]));
        let _ = declared_names(&sc.skeleton);
        if let Ok(chunks) = cut_script(&b, &rules, "modules/01_x.js") {
            assert_eq!(
                chunks
                    .iter()
                    .flat_map(|c| c.text.clone())
                    .collect::<Vec<u8>>(),
                b
            );
        }
        let _ = parse_chunk_file(&b, "f");
        let _ = sanitize_template(&String::from_utf8_lossy(&b));
        let _ = jsregex::translate(&String::from_utf8_lossy(&b));
        let _ = js::parse(&b, 1 << 20, "x");
    }
}

#[test]
fn large_inputs_are_linear() {
    // 4 MB of one awkward construct: an unterminated comment, quotes, backslashes, brackets.
    let mut big = b"<script>".to_vec();
    for _ in 0..200_000 {
        big.extend_from_slice(b"'\\'/*([{`${");
    }
    big.extend_from_slice(b"</script>");
    let t = std::time::Instant::now();
    let s = split_html(&big).unwrap();
    assert_eq!(assemble_split(&s).unwrap(), big);
    let sc = scan_statements(&big);
    assert_eq!(sc.skeleton.len(), big.len());
    let html = "<b>".repeat(100_000) + &"<!--".repeat(50_000);
    let _ = sanitize_template(&html);
    assert!(t.elapsed().as_secs() < 30, "{:?}", t.elapsed());
}

#[test]
fn json_parse_limits() {
    let deep = "[".repeat(10_000) + &"]".repeat(10_000);
    assert!(js::parse(deep.as_bytes(), 1 << 20, "deep").is_err());
    assert!(js::parse(b"{\"a\":1", 1 << 20, "x").is_err());
    assert!(js::parse(b"\xef\xbb\xbf{}", 1 << 20, "bom").is_err());
    assert!(js::parse(b"\"\\ud800\"", 1 << 20, "surrogate").is_err());
    assert!(js::parse(&[b' '; 100], 10, "size").is_err());
    // Difference from JSON.parse: a number out of the f64 range is an error, not Infinity.
    assert!(js::parse(b"1e400", 1 << 20, "range").is_err());
    let v = js::parse(br#"{"a":1,"a":2,"b":{"a":3}}"#, 1 << 20, "dup").unwrap();
    assert_eq!(v.get("a"), &JsValue::Num(2.0));
}

#[test]
fn group_rules_hostile() {
    let cases: &[&[u8]] = &[
        b"null",
        b"5",
        b"{}",
        br#"{"groups":{}}"#,
        br#"{"groups":[null,5,"x",{"group":5},{"group":"a"},{"group":"a","match":""},{"group":"a","match":"x","on":"all"}]}"#,
        br#"{"groups":[{"group":"a","match":"(a+)+$"}]}"#,
        br#"{"groups":[{"group":"a","match":"x(?=y)"}]}"#,
        br#"{"groups":[{"group":"a","match":"(x)\\1"}]}"#,
        br#"{"groups":[{"group":"A/../b","match":"x"}]}"#,
        br#"{"groups":[{"group":"a","match":"x","script":""}]}"#,
    ];
    for c in cases {
        let _ = compile_groups(&js::parse(c, 1 << 20, "g").unwrap());
    }
    let long = format!(
        r#"{{"groups":[{{"group":"a","match":"{}"}}]}}"#,
        "a".repeat(10_000)
    );
    assert!(compile_groups(&js::parse(long.as_bytes(), 1 << 20, "g").unwrap()).is_err());
    // A pattern with catastrophic backtracking runs in linear time here.
    let r = compile_groups(
        &js::parse(
            br#"{"groups":[{"group":"a","match":"^(a+)+$"}]}"#,
            1 << 20,
            "g",
        )
        .unwrap(),
    )
    .unwrap();
    let t = std::time::Instant::now();
    assert!(!r[0].re.is_match(&("a".repeat(100_000) + "!")));
    assert!(t.elapsed().as_secs() < 5);
}

#[test]
fn chunk_manifests_hostile() {
    let mut read = |f: &str| -> turboux_build::BuildResult<Vec<u8>> {
        if f == "ok.js" {
            Ok(b"/*tux:chunk 1*/a/*tux:chunk 2*/b".to_vec())
        } else {
            Err(turboux_build::BuildError::fail(format!("missing {f}")))
        }
    };
    let cases: &[&[u8]] = &[
        b"",
        b"null",
        b"{\"format\":\"turboux-chunks\"}",
        b"{\"format\":\"turboux-chunks\",\"first\":1,\"last\":1e15,\"files\":[\"ok.js\"]}",
        b"{\"format\":\"turboux-chunks\",\"first\":0.5,\"last\":2,\"files\":[\"ok.js\"]}",
        b"{\"format\":\"turboux-chunks\",\"first\":1,\"last\":2,\"files\":[5]}",
        b"{\"format\":\"turboux-chunks\",\"first\":1,\"last\":2,\"files\":[\"../../secret.js\"]}",
        b"{\"format\":\"turboux-chunks\",\"first\":1,\"last\":2,\"files\":[\"ok.js\",\"ok.js\"]}",
    ];
    for c in cases {
        assert!(
            join_chunks(c, &mut read, "m").is_err(),
            "{}",
            String::from_utf8_lossy(c)
        );
    }
    let good = br#"{"format":"turboux-chunks","first":1,"last":2,"files":["ok.js"]}"#;
    assert_eq!(join_chunks(good, &mut read, "m").unwrap(), b"ab");
    assert!(parse_chunk_file(b"/*tux:chunk 1*/a/*tux:chunk 1*/b", "f").is_err());
    assert!(parse_chunk_file(b"/*tux:chunk 99999999999999999999999*/a", "f").is_ok());
}

#[test]
fn grid_and_tokens_hostile() {
    let cases = [
        r#"{"vertical":{"columns":1e9}}"#,
        r#"{"vertical":{"columns":"3","margin":"10","columnWidth":"5","gutter":1}}"#,
        r#"{"vertical":{"extra":5}}"#,
        r#"{"vertical":{"extra":"123"},"horizontal":{"lines":"12"}}"#,
        r#"{"horizontal":{"lines":{"a":1}}}"#,
        r#"{"design":"abc","vertical":{"columns":2}}"#,
        r#"{"design":{"0":100},"vertical":{"columns":2,"columnWidth":10}}"#,
        r#"[1,2]"#,
        r#"{"v":[1,"2",null,1e300],"h":[],"step":-1,"unit":3,"tolerance":"x"}"#,
    ];
    for c in cases {
        let _ = normalize_grid(&js::parse(c.as_bytes(), 1 << 20, "grid").unwrap());
    }
    assert!(normalize_grid(&js::parse(cases[0].as_bytes(), 1 << 20, "grid").unwrap()).is_err());
    for c in [
        r#"{"groups":[]}"#,
        r##"{"groups":{"color":[null,5,{"name":5},{"name":"a","value":"#fff","uses":"Infinity"},{"name":"b","value":"#000","uses":-1e300}]}}"##,
        "null",
    ] {
        let _ = config_tokens(&js::parse(c.as_bytes(), 1 << 20, "tokens").unwrap());
    }
}

/// True when a cleaned template can run code or load a frame.
fn dangerous(out: &str) -> Option<&'static str> {
    let l = out.to_ascii_lowercase();
    for bad in [
        "<script",
        "<iframe",
        "<object",
        "<embed",
        "<style",
        "<link",
        "<meta",
        "<base",
        "<template",
        "<math",
        "<form",
        "javascript:",
        "vbscript:",
        "srcdoc",
        "formaction",
        "expression(",
        "data:text/html",
    ] {
        if l.contains(bad) {
            return Some(bad);
        }
    }
    // An event handler attribute inside a tag.
    let handler = regex::Regex::new(r"(?i)<[^>]*[\s/]on[a-z0-9_-]*\s*=").unwrap();
    if handler.is_match(out) {
        return Some("on* attribute");
    }
    None
}

#[test]
fn hostile_templates_come_out_safe() {
    let table = serde_json::from_slice::<serde_json::Value>(
        &std::fs::read(fixture("templates.json")).unwrap(),
    )
    .unwrap();
    let extra = [
        "<scr<script>ipt>alert(1)</scr</script>ipt>",
        "<<script>script>alert(1)<</script>/script>",
        "<a href=\" javascript:alert(1)\">x</a>",
        "<a href=\"JaVaScRiPt:alert(1)\">x</a>",
        "<a href=\"java\u{0}script:alert(1)\">x</a>",
        "<img src=\"x\" =\"\" onerror=\"alert(1)\">",
        "<svg><style>*{}</style><foreignObject><iframe src=x></iframe></foreignObject></svg>",
        "<div style=\"behavior:url(x.htc)\">b</div><div style=\"-moz-binding:url(x)\">c</div>",
        "<a href=\"&#x6A;&#x61;&#x76;&#x61;&#x73;&#x63;&#x72;&#x69;&#x70;&#x74;&#x3A;alert(1)\">e</a>",
        "<a href='data:text/html,<script>alert(1)</script>'>d</a>",
        "<p title=\"</p><script>alert(1)</script>\">t</p>",
        "<!--<script>alert(1)</script>",
        "<plaintext><script>alert(1)</script>",
        "<textarea><script>alert(1)</script></textarea>",
        "<select><option><script>alert(1)</script></option></select>",
        "<div onclick\n=\"x\">a</div><div/onclick=x>b</div>",
    ];
    let mut inputs: Vec<String> = table
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["html"].as_str().unwrap().to_owned())
        .collect();
    inputs.extend(extra.iter().map(|s| (*s).to_owned()));
    for html in &inputs {
        let out = sanitize_template(html);
        assert_eq!(dangerous(&out), None, "input {html:?} gave {out:?}");
        // Cleaning twice changes nothing: the output is a fixed point.
        assert_eq!(sanitize_template(&out), out, "input {html:?}");
    }
}

/// A project whose values try to close the config script.
fn hostile_project(t: &Temp) -> std::path::PathBuf {
    let p = t.path("proj");
    copy_dir(&repo_root().join("examples").join("live-demo"), &p);
    let mut m: serde_json::Value =
        serde_json::from_slice(&std::fs::read(p.join("project.json")).unwrap()).unwrap();
    m["title"] = "</script><script>alert(1)</script><!--\u{2028}\u{2029}<\\/script>".into();
    m["id"] = "</SCRIPT x>".into();
    m["runtime"]["stateKey"] = "'</script>' + \"<!--\"".into();
    m["stage"]["selector"] = "#stage</style><script>alert(1)</script>".into();
    std::fs::write(
        p.join("project.json"),
        serde_json::to_vec_pretty(&m).unwrap(),
    )
    .unwrap();
    std::fs::write(
        p.join("overrides.json"),
        r##"{"version":1,"revision":1,"records":[{"target":{"path":"#a"},"css":{"color":"red"},"date":"2026-12-03T00:00:00.000Z","id":"o-ffffffff"},{"target":{"id":"menu.panel"},"css":{"color":"red"},"date":"2026-12-03T00:00:00.000Z"}]}"##,
    )
    .unwrap();
    p
}

#[test]
fn project_values_cannot_close_the_config_script() {
    let t = Temp::new("hostile");
    let p = hostile_project(&t);
    let project = load_project(&p).unwrap();
    let rt = Runtime::embedded();
    for mode in [Mode::Dev, Mode::Single] {
        let built = build_html(&project, &BuildOptions::new(mode, &rt)).unwrap();
        let html = &built.html;
        let cfg = config_text(html);
        assert!(cfg.is_ascii(), "the config is ASCII");
        let lower = cfg.to_ascii_lowercase();
        assert!(!lower.contains("</script") && !lower.contains("<!--") && !cfg.contains('<'));
        // The config parses back to the values of the project.
        let v: serde_json::Value = serde_json::from_str(&cfg).unwrap();
        assert_eq!(
            v["project"]["title"],
            "</script><script>alert(1)</script><!--\u{2028}\u{2029}<\\/script>"
        );
        assert_eq!(v["project"]["id"], "</SCRIPT x>");
        // The stage selector reaches the override style only escaped.
        let text = String::from_utf8_lossy(html);
        let start = text.find("<style id=\"tux-overrides\">").unwrap();
        let end = text[start..].find("</style>").unwrap() + start;
        let style = &text[start + 26..end];
        assert!(style.starts_with("@layer turboux-override{\x0a"), "{style}");
        assert!(!style.contains('<'), "{style}");
        assert!(style.contains("#stage\\3c /style>"), "{style}");
        // The injected scripts each close once: shim (single), config, bridge, overlay.
        let exact = turboux_build::build::assemble_project(&project).unwrap();
        let count = |b: &[u8]| {
            String::from_utf8_lossy(b)
                .to_ascii_lowercase()
                .matches("</script>")
                .count()
        };
        let injected = if mode == Mode::Single { 4 } else { 3 };
        assert!(count(html) >= count(&exact) + injected);
    }
}

#[test]
fn path_tricks_are_refused() {
    let t = Temp::new("paths");
    let p = t.path("proj");
    copy_dir(&repo_root().join("examples").join("live-demo"), &p);
    std::fs::write(t.path("secret.css"), "secret{}").unwrap();
    let rt = Runtime::embedded();
    // A shell placeholder that names a file outside the project.
    let shell = std::fs::read(p.join("shell.html")).unwrap();
    let mut hostile = shell.clone();
    hostile.extend_from_slice(b"<style><!--tux:style ../secret.css--></style>");
    std::fs::write(p.join("shell.html"), &hostile).unwrap();
    let project = load_project(&p).unwrap();
    let e = build_html(&project, &BuildOptions::new(Mode::Exact, &rt))
        .unwrap_err()
        .to_string();
    assert!(e.contains("missing part ../secret.css"), "{e}");
    std::fs::write(p.join("shell.html"), &shell).unwrap();
    // Manifest names that leave the project.
    for (key, value) in [
        ("shell", "../secret.css"),
        ("shell", "C:/x.html"),
        ("ids", "../.."),
        ("states", "/etc/passwd"),
        ("rules", "a/../../b"),
    ] {
        let mut m: serde_json::Value =
            serde_json::from_slice(&std::fs::read(p.join("project.json")).unwrap()).unwrap();
        let keep = m[key].clone();
        m[key] = value.into();
        std::fs::write(p.join("project.json"), serde_json::to_vec(&m).unwrap()).unwrap();
        let r = load_project(&p)
            .and_then(|project| build_html(&project, &BuildOptions::new(Mode::Dev, &rt)));
        assert!(r.is_err(), "{key}={value}");
        m[key] = keep;
        std::fs::write(p.join("project.json"), serde_json::to_vec(&m).unwrap()).unwrap();
    }
    // A broken manifest: every problem in one message.
    std::fs::write(p.join("project.json"), r#"{"format":"x","version":1,"assetDirs":["..","a/b"],"build":{"single":{"patches":[{"find":"","replace":5,"count":-1}]}}}"#).unwrap();
    let e = load_project(&p).unwrap_err().to_string();
    for part in [
        "format must be",
        "version must be 2",
        "id must be",
        "assetDirs must be",
        "patches[0].find",
        "patches[0].replace",
        "patches[0].count",
    ] {
        assert!(e.contains(part), "{e}");
    }
    std::fs::write(p.join("project.json"), "not json").unwrap();
    assert!(load_project(&p).is_err());
}
