//! Hostile inputs: malformed, huge, deeply nested, wrong encoding, wrong types and path tricks
//! in every file that the commands read. Each case must end with an exit code or an error,
//! never a panic. The HTML report must escape every project string.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;

use std::path::Path;

use common::*;
use turboux_lint::engine::{apply_decisions, apply_ratchet, exit_code, Finding, Status};

const ALL: &[&[&str]] = &[
    &[
        "lint",
        "--project",
        "@P",
        "--golden",
        "@P/golden",
        "--json",
        "@P/../f.json",
        "--report",
        "@P/../r.html",
    ],
    &[
        "lint",
        "--project",
        "@P",
        "--golden",
        "@P/golden",
        "--update-baseline",
        "--quiet",
    ],
    &["tokens", "extract", "--project", "@P"],
    &["tokens", "list", "--project", "@P"],
    &["components", "extract", "--project", "@P", "--no-templates"],
    &["components", "list", "--project", "@P"],
    &["provenance", "list", "--project", "@P"],
    &["provenance", "fill", "--project", "@P"],
];

fn deep(n: usize) -> String {
    format!("{}1{}", "[".repeat(n), "]".repeat(n))
}

/// (file, bytes) cases: each one is written into a fresh copy, then every command runs.
fn cases() -> Vec<(&'static str, Vec<u8>)> {
    let big = format!("{{\"x\":\"{}\"}}", "a".repeat(3 << 20));
    let mut v: Vec<(&'static str, Vec<u8>)> = Vec::new();
    for f in [
        "rules/grid.json",
        "rules/navigation.json",
        "rules/strings.json",
        "rules/ids.json",
        "rules/tokens.json",
        "rules/components.json",
        "rules/decisions.json",
        "rules/lint-baseline.json",
        "rules/provenance.json",
        "provenance.json",
        "flow.json",
        "states.json",
        "ids/menu.json",
        "tokens/tokens.json",
        "components/components.json",
        "golden/index.json",
        "golden/menu.main.geom.json",
    ] {
        v.push((f, b"{".to_vec()));
        v.push((f, b"\xff\xfe{\"a\":1}".to_vec()));
        v.push((f, b"null".to_vec()));
        v.push((f, b"[1,2,3]".to_vec()));
        v.push((f, b"\"text\"".to_vec()));
        v.push((f, b"{\"a\":1,\"a\":2}".to_vec()));
        v.push((f, deep(5000).into_bytes()));
    }
    for f in [
        "provenance.json",
        "rules/grid.json",
        "golden/menu.main.geom.json",
    ] {
        v.push((f, big.clone().into_bytes()));
    }
    let typed: &[(&str, &str)] = &[
        (
            "rules/grid.json",
            r##"{"vertical":5,"horizontal":"x","blocks":[null,1,"a",{"cls":["a"],"edges":"lzq"},{"id":7},{"cls":"bar","edges":5}],"design":{"a":1}}"##,
        ),
        (
            "rules/grid.json",
            r##"{"vertical":{"columns":1e300,"columnWidth":"x"},"horizontal":{"lines":[null,"a",1e309]},"blocks":[{"cls":"bar"}],"tolerance":"x","nearMiss":null}"##,
        ),
        (
            "rules/grid.json",
            r##"{"vertical":{},"horizontal":{"lines":[]},"blocks":[{"cls":"bar","name":{"a":1}}],"nearMissSeverity":"fatal"}"##,
        ),
        (
            "rules/navigation.json",
            r##"{"actionBar":{"cls":null},"axes":[null,{"id":{"x":1},"pairs":[5,["a"]],"glyphs":"ab"}],"tabBars":[1],"allow":[null,{"state":5}],"notNavigation":[1]}"##,
        ),
        (
            "rules/strings.json",
            r##"{"pairs":[1,"ab",null,["menu.main"],["menu.main","fr.menu.main","x"]],"allow":[1,null],"allowPatterns":["(?<=a)b"]}"##,
        ),
        (
            "rules/strings.json",
            r##"{"pairs":[["menu.main","fr.menu.main"]],"allowPatterns":["(a+)+$","[","\\1"]}"##,
        ),
        (
            "rules/ids.json",
            r##"{"threshold":"x","interactiveTags":7,"interactiveClasses":[null,{"a":1}],"minTextChars":-1}"##,
        ),
        (
            "rules/tokens.json",
            r##"{"folders":["../..","C:/Windows","/etc","styles/../../x"],"exclude":[null,"**/**/**"]}"##,
        ),
        (
            "rules/tokens.json",
            r##"{"folders":"styles","exclude":"x","allow":{"colors":[1],"fontSizes":{"a":1}}}"##,
        ),
        (
            "rules/provenance.json",
            r##"{"folders":["..","img/../../.."]}"##,
        ),
        (
            "rules/decisions.json",
            r##"{"decisions":{"__proto__":{"decision":"exception"},"constructor":{"decision":"fix"}}}"##,
        ),
        (
            "rules/lint-baseline.json",
            r##"{"format":"turboux-lint-baseline","keys":[1,2]}"##,
        ),
        (
            "rules/lint-baseline.json",
            r##"{"format":"turboux-lint-baseline","keys":{"a":"x","b":{"c":1}}}"##,
        ),
        (
            "provenance.json",
            r##"{"assets":[null,{"match":5},{"match":"**********************************"},{"match":"img/*","provenance":{"a":1}}],"elements":[null,{"provenance":"unknown"}]}"##,
        ),
        (
            "flow.json",
            r##"{"screenOrder":[1,null,"menu"],"screens":[null,{"id":5,"states":[1,"menu.main"]},{"id":"x","states":"menu.main"}]}"##,
        ),
        (
            "states.json",
            r##"{"states":[null,{"id":5,"screen":"a"},{"id":"menu.main","screen":{"a":1}}]}"##,
        ),
        (
            "ids/menu.json",
            r##"[null,{"elements":[null,1,{"id":5,"selector":7,"component":{"a":1}},{"id":"a","selector":"#x > > ["},{"component":"c"}]}]"##,
        ),
        ("ids/x.json", r##"{"elements":"no"}"##),
        (
            "tokens/tokens.json",
            r##"{"groups":{"color":[null,1,{"name":5,"value":"#fff"},{"name":"a","value":{"x":1}},{"name":"b","value":"#fff","note":1}],"fontSize":"x"},"revision":"7"}"##,
        ),
        (
            "components/components.json",
            r##"{"revision":"x","components":[null,{"id":5,"template":"../../../x"},{"id":"panel","template":"..\\..\\x","title":1}]}"##,
        ),
        (
            "golden/index.json",
            r##"{"states":[null,{"id":"../menu.main"},{"id":"C:x"},{"id":5},{"id":"menu.main"},{"id":"menu.main"}]}"##,
        ),
        (
            "components/vocabulary.json",
            r##"{"components":[null,{"name":5},{"name":"panel","aliases":[1,"x"],"title":7}]}"##,
        ),
    ];
    for (f, t) in typed {
        v.push((f, t.as_bytes().to_vec()));
    }
    v.push((
        "styles/99_bytes.css",
        (0u8..=255).cycle().take(200_000).collect(),
    ));
    v.push((
        "styles/98_long.css",
        format!(
            ".a{{color:#{}}}font-family:{}",
            "a".repeat(100_000),
            "x,".repeat(100_000)
        )
        .into_bytes(),
    ));
    v.push(("modules/99_embed.js", b"x = 'tux-embedded:../../etc/pa.png'; y = 'tux-embedded:0123456789ab.exe'; z='data:image/png;base64,\xff\xfe'".to_vec()));
    v
}

fn run_all(proj: &Path) {
    for cmd in ALL {
        let args: Vec<String> = cmd.iter().map(|s| s.replace("@P", &fwd(proj))).collect();
        let _ = run_err(&args);
    }
}

#[test]
fn hostile_files_give_errors_never_panics() {
    let root = temp_root("hostile");
    let proj = root.join("proj");
    copy_demo(&proj);
    // One copy: each case writes one file, runs every command, then puts the file back.
    for (file, bytes) in cases() {
        let f = proj.join(file);
        let before = std::fs::read(&f).ok();
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(&f, &bytes).unwrap();
        run_all(&proj);
        match before {
            Some(b) => std::fs::write(&f, b).unwrap(),
            None => std::fs::remove_file(&f).unwrap(),
        }
        for side in [
            "tokens/tokens.json",
            "components/components.json",
            "rules/lint-baseline.json",
            "journal.jsonl",
        ] {
            if side != file {
                let _ = std::fs::remove_file(proj.join(side));
            }
        }
    }
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn hostile_command_lines_give_errors_never_panics() {
    let root = temp_root("hostile-args");
    let proj = root.join("proj");
    copy_demo(&proj);
    let p = fwd(&proj);
    let lines: Vec<Vec<String>> = vec![
        vec![],
        vec!["--project".into()],
        vec!["--project".into(), "".into()],
        vec!["--project".into(), "C:/no/such/folder".into()],
        vec![
            "--project".into(),
            p.clone(),
            "--golden".into(),
            "C:/no/such".into(),
        ],
        vec!["--project".into(), p.clone(), "--golden".into(), p.clone()],
        vec!["--project".into(), p.clone(), "--only".into(), ",,,".into()],
        vec!["--project=".into(), "--".into(), "--x".into()],
        vec![
            "--project".into(),
            p.clone(),
            "--min-repeat".into(),
            "-5".into(),
            "extract".into(),
            "--no-templates".into(),
        ],
        vec![
            "--project".into(),
            p.clone(),
            "extract".into(),
            "--templates".into(),
            p.clone(),
        ],
    ];
    for name in ["lint", "tokens", "components", "provenance"] {
        for l in &lines {
            let mut args = vec![name.to_owned()];
            args.extend(l.iter().cloned());
            let _ = run_err(&args);
        }
    }
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn the_report_escapes_every_project_string() {
    let root = temp_root("escape");
    let proj = root.join("proj");
    copy_demo(&proj);
    let evil = "<script>alert(1)</script>\"'&\u{e9}";
    let strings = format!(
        r##"{{"pairs":[["{e}","x"],["menu.main","fr.menu.main"]],"severity":"warning"}}"##,
        e = evil.replace('"', "\\\"")
    );
    std::fs::write(proj.join("rules").join("strings.json"), strings).unwrap();
    let grid = format!(
        r##"{{"vertical":{{"margin":81}},"horizontal":{{"lines":[1]}},"blocks":[{{"cls":"bar","name":"{e}"}}]}}"##,
        e = evil.replace('"', "\\\"")
    );
    std::fs::write(proj.join("rules").join("grid.json"), grid).unwrap();
    let decisions = format!(
        r##"{{"decisions":{{"grid.block-on-grid|menu":{{"decision":"fix","reason":"{e}"}}}}}}"##,
        e = evil.replace('"', "\\\"")
    );
    std::fs::write(proj.join("rules").join("decisions.json"), decisions).unwrap();
    let p = fwd(&proj);
    let report = root.join("r.html");
    let (code, out) = run(&[
        "lint".into(),
        "--project".into(),
        p.clone(),
        "--golden".into(),
        format!("{p}/golden"),
        "--report".into(),
        fwd(&report),
    ]);
    assert_eq!(code, 1, "{out}");
    let html = std::fs::read_to_string(&report).unwrap();
    assert!(!html.contains("<script>alert"), "raw script in the report");
    assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;&quot;'&amp;&#233;"));
    assert_eq!(
        html.matches("<script>").count(),
        1,
        "only the filter script of the page"
    );
    assert!(html.is_ascii());
    let _ = std::fs::remove_dir_all(&root);
}

fn finding(key: &str, sev: &str, count: Option<usize>, state: Option<&str>) -> Finding {
    let mut f = Finding::new(sev, key.to_owned(), "m".to_owned(), &[]);
    f.rule = key.split('|').next().unwrap().to_owned();
    f.count = count;
    f.state = state.map(str::to_owned);
    f
}

#[test]
fn ratchet_and_decisions_follow_the_reference_tests() {
    let base =
        parse(r##"{"format":"turboux-lint-baseline","version":1,"keys":{"r|a":5,"r|b":null}}"##);
    let mut f = vec![
        finding("r|a", "warning", Some(5), None),
        finding("r|b", "warning", None, None),
    ];
    assert!(apply_ratchet(&mut f, Some(&base)).is_empty());
    assert_eq!(exit_code(&f, false), 0);
    let mut f = vec![finding("r|a", "warning", Some(4), None)];
    assert_eq!(apply_ratchet(&mut f, Some(&base)), ["r|b"]);
    assert_eq!(f[0].status, Some(Status::Accepted));
    let mut f = vec![finding("r|a", "warning", Some(6), None)];
    apply_ratchet(&mut f, Some(&base));
    assert_eq!(f[0].status, Some(Status::New));
    assert_eq!(f[0].grew_from.as_ref().and_then(|v| v.as_u64()), Some(5));
    assert_eq!(exit_code(&f, false), 1);
    let mut f = vec![finding("r|a", "error", Some(1), None)];
    apply_ratchet(&mut f, Some(&base));
    assert_eq!(exit_code(&f, true), 1);

    let mut f = vec![
        finding("r|a", "error", None, Some("s1")),
        finding("r|b", "error", None, Some("s2")),
        finding("q|c", "warning", None, None),
    ];
    f[2].screen = Some("shop".into());
    for x in &mut f[..2] {
        x.status = Some(Status::New);
    }
    f[2].status = Some(Status::Accepted);
    let doc = parse(
        r##"{"decisions":{"r|a":{"decision":"fix","reason":"next sprint"},"r|shop":{"decision":"exception","reason":"design"},"q|shop":{"decision":"wontfix"},"r|zzz":{"decision":"exception"}}}"##,
    );
    let screens = [("s1", "shop"), ("s2", "shop")]
        .iter()
        .map(|(a, b)| ((*a).to_owned(), Some((*b).to_owned())))
        .collect();
    let (exceptions, unused) = apply_decisions(&mut f, Some(&doc), &screens);
    let got: Vec<String> = f
        .iter()
        .map(|x| {
            let d = x.decision.as_ref().unwrap();
            format!(
                "{}:{}:{}:{}",
                x.key,
                x.status.unwrap().as_str(),
                d.get("decision").and_then(|v| v.as_str()).unwrap(),
                d.get("key").and_then(|v| v.as_str()).unwrap()
            )
        })
        .collect();
    assert_eq!(
        got,
        [
            "r|a:new:fix:r|a",
            "r|b:exception:exception:r|shop",
            "q|c:accepted:wontfix:q|shop"
        ]
    );
    assert_eq!(exceptions, 1);
    assert_eq!(unused, ["r|zzz"]);
    assert_eq!(exit_code(&f, true), 1, "r|a stays an error");
}

#[test]
fn a_fill_rule_covers_an_upper_case_extension() {
    let root = temp_root("fill-case");
    let proj = root.join("proj");
    copy_demo(&proj);
    std::fs::create_dir_all(proj.join("img").join("new")).unwrap();
    std::fs::write(proj.join("img").join("new").join("a.PNG"), "x").unwrap();
    std::fs::write(proj.join("img").join("new").join("b.png"), "x").unwrap();
    let p = fwd(&proj);
    let fill = vec![
        "provenance".to_owned(),
        "fill".into(),
        "--project".into(),
        p,
    ];
    let (code, out) = run(&fill);
    assert_eq!(code, 0, "{out}");
    assert!(
        out.contains("img/new/*.PNG") && out.contains("img/new/*.png"),
        "{out}"
    );
    let (_, out) = run(&fill);
    assert!(
        out.contains("nothing to add"),
        "the second fill finds nothing: {out}"
    );
    let _ = std::fs::remove_dir_all(&root);
}
