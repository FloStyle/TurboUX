//! The law of the exact build: split then build `--exact` gives the source bytes, for the demo
//! page, the fixture pages and random pages from a small grammar.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;

use base64::Engine as _;
use common::*;
use turboux_build::chunks::compile_groups;
use turboux_build::js;
use turboux_build::legacy_html::{assemble_split, split_html, split_html_by_declaration};

/// Splits a page into a project folder and builds it back with the command line.
fn through_disk(page: &[u8], declaration: bool) -> Vec<u8> {
    let t = Temp::new("exact");
    std::fs::write(t.path("page.html"), page).unwrap();
    let mut argv: Vec<String> = [
        "split",
        "--from",
        &t.path("page.html").display().to_string(),
        "--project",
        &t.path("proj").display().to_string(),
        "--no-assets",
    ]
    .iter()
    .map(|s| (*s).to_owned())
    .collect();
    if declaration {
        std::fs::write(
            t.path("g.json"),
            r#"{"groups":[{"group":"g/a-m","match":"^[a-mA-M_]"},{"group":"g/rest","match":"."}]}"#,
        )
        .unwrap();
        argv.extend(["--granularity", "declaration", "--groups"].map(str::to_owned));
        argv.push(t.path("g.json").display().to_string());
    }
    let (code, lines) = run(&argv);
    assert_eq!(code, 0, "{lines:?}");
    let out = t.path("exact.html").display().to_string();
    let (code, lines) = run(&[
        "build",
        "--project",
        &t.path("proj").display().to_string(),
        "--exact",
        "--out",
        &out,
        "--verify",
    ]
    .map(str::to_owned));
    assert_eq!(code, 0, "{lines:?}");
    assert!(lines.iter().any(|l| l == "  identical to the source page"));
    std::fs::read(&out).unwrap()
}

#[test]
fn demo_and_fixture_pages_build_back_exactly() {
    let mut pages =
        vec![std::fs::read(repo_root().join("examples/live-demo/source/demo.html")).unwrap()];
    for e in std::fs::read_dir(fixture("pages")).unwrap() {
        let p = e.unwrap().path();
        if !p
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("fail-")
        {
            pages.push(std::fs::read(p).unwrap());
        }
    }
    assert!(pages.len() >= 13);
    for page in &pages {
        assert_eq!(&through_disk(page, false), page);
        assert_eq!(&through_disk(page, true), page);
    }
}

/// A small deterministic generator (xorshift).
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    fn pick<'a>(&mut self, items: &[&'a str]) -> &'a str {
        items[self.below(items.len())]
    }
    fn bytes(&mut self, n: usize) -> Vec<u8> {
        (0..n).map(|_| self.next() as u8).collect()
    }
}

const EOL: [&str; 4] = ["\n", "\r\n", "\r", ""];

fn data_uri(r: &mut Rng) -> String {
    let mime = r.pick(&[
        "image/png",
        "image/webp",
        "font/woff2",
        "text/x-unknown",
        "image/svg+xml",
    ]);
    let n = [360, 366, 369, 370, 380, 20][r.below(6)];
    let mut b64 = base64::engine::general_purpose::STANDARD.encode(r.bytes(n));
    if r.below(5) == 0 {
        // Non-canonical: trailing bits set or padding removed.
        b64 = b64.trim_end_matches('=').to_owned();
    }
    format!("data:{mime};base64,{b64}")
}

fn js_body(r: &mut Rng) -> Vec<u8> {
    let mut s: Vec<u8> = Vec::new();
    for _ in 0..r.below(12) + 1 {
        let piece = match r.below(16) {
            0 => format!("// ===== BANNER {} =====", r.below(9)),
            1 => "const a = `x ${ `y ${ {k: `z`}.k }` }` ;".to_owned(),
            2 => "var s = \"</scr\" + \"ipt>\" + '\\' + \"' + \"\\\"\";".to_owned(),
            3 => "const re = /[/}]+\\/x/g; let d = 4 / 2 / x;".to_owned(),
            4 => "function f(a){ if (a) { return /}/.test(a) } }".to_owned(),
            5 => "/* comment { ( [ */".to_owned(),
            6 => "class K { m(){ return '}' } }".to_owned(),
            7 => "noSemi = 1".to_owned(),
            8 => "async  function g(){ await x }".to_owned(),
            9 => format!("var u = '{}';", data_uri(r)),
            10 => "window.listHtml = function(){ return '{'; };".to_owned(),
            11 => "let t = `unterminated ${".to_owned(),
            12 => "x = a\n/b/g.exec(c)".to_owned(),
            13 => "'open string".to_owned(),
            14 => "return /re".to_owned(),
            _ => "}}})".to_owned(),
        };
        s.extend_from_slice(piece.as_bytes());
        if r.below(7) == 0 {
            s.extend(r.bytes(3));
        }
        s.extend_from_slice(r.pick(&EOL).as_bytes());
    }
    s
}

fn page(r: &mut Rng) -> Vec<u8> {
    let mut p: Vec<u8> = Vec::new();
    for _ in 0..r.below(10) + 1 {
        match r.below(12) {
            0 => p.extend_from_slice(b"<!-- a <script>not</script> comment -->"),
            1 => {
                let tags: [&[u8]; 4] = [
                    b"<script>",
                    b"<SCRIPT type=\"x\">",
                    b"<script\xa0id=\"tool\">",
                    b"<script\n>",
                ];
                p.extend_from_slice(tags[r.below(4)]);
                p.extend(js_body(r));
                p.extend_from_slice(
                    r.pick(&["</script>", "</SCRIPT >", "</script\t>"])
                        .as_bytes(),
                );
            }
            2 => {
                p.extend_from_slice(b"<style>");
                p.extend_from_slice(format!(".a{{background:url({})}}", data_uri(r)).as_bytes());
                p.extend_from_slice(r.pick(&EOL).as_bytes());
                p.extend_from_slice(b"</style>");
            }
            3 => p.extend_from_slice(b"<script src=\"vendor/x.js\">ignored</script>"),
            4 => p.extend_from_slice(
                r.pick(&[
                    "<script></script>",
                    "<style> \r\n</style>",
                    "<script>\n</script>",
                ])
                .as_bytes(),
            ),
            5 => {
                let n = r.below(40);
                p.extend(r.bytes(n));
            }
            6 => p.extend_from_slice(r.pick(&EOL).as_bytes()),
            7 => p.extend_from_slice(b"<scripts>not a block</scripts><stylesheet>"),
            8 => p.extend_from_slice(format!("<img src=\"{}\">", data_uri(r)).as_bytes()),
            9 => p.extend_from_slice(b"<!-->"),
            10 => p.extend_from_slice(b"<p>caf\xc3\xa9 \xff\xfe\x00</p>"),
            _ => p.extend_from_slice(b"<style id=late>/* ===== LATE ===== */x{}</style>"),
        }
    }
    p
}

#[test]
fn random_pages_split_and_assemble_back() {
    let rules = compile_groups(&js::parse(br#"{"groups":[{"group":"g/a-m","match":"^[a-mA-M_]"},{"group":"g/b","match":"BANNER","on":"banner"},{"group":"g/rest","match":"."}]}"#, 1 << 20, "g").unwrap()).unwrap();
    let mut r = Rng(0x2545_f491_4f6c_dd1d);
    let (mut ok, mut refused) = (0, 0);
    for i in 0..600 {
        let p = page(&mut r);
        match split_html(&p) {
            Ok(s) => {
                assert_eq!(assemble_split(&s).unwrap(), p, "page {i}");
                let d = split_html_by_declaration(&p, &rules).unwrap();
                assert_eq!(assemble_split(&d).unwrap(), p, "page {i} (declaration)");
                ok += 1;
                if i % 40 == 0 {
                    assert_eq!(through_disk(&p, i % 80 == 0), p, "page {i} (disk)");
                }
            }
            Err(e) => {
                // Only an unclosed element may refuse a page of this grammar.
                assert!(e.to_string().starts_with("unclosed <"), "page {i}: {e}");
                refused += 1;
            }
        }
    }
    assert!(ok > 400, "{ok} pages split, {refused} refused");
}
