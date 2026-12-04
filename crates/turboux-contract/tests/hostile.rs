//! Hostile inputs: malformed, huge, deeply nested, wrong encoding, path tricks. Every case
//! gives an error or a safe output, never a panic.

// Test helpers fail loudly on a broken fixture; style lints of a long scenario do not apply.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::too_many_lines,
    clippy::many_single_char_names,
    clippy::similar_names,
    clippy::default_trait_access,
    clippy::case_sensitive_file_extension_comparisons
)]

use turboux_contract::contract::{diff_contracts, diff_markdown, pack_markdown, PackInput};
use turboux_contract::jsonv::{parse, s, Obj};
use turboux_core::json::Json;

fn hostile_contract(name: &str) -> Json {
    let inst = Obj::new()
        .set("rect", Json::Array(vec![Json::Null, s("x")]))
        .set("text", s(name))
        .set("style", Obj::new().set("color", s(name)))
        .set("visible", Json::Bool(true))
        .build();
    Obj::new()
        .set("format", s("turboux-contract"))
        .set("version", Json::from(2u64))
        .set("screen", s(name))
        .set("revision", s(name))
        .set("date", s(name))
        .set("tool", s(name))
        .set(
            "states",
            Json::Array(vec![
                Obj::new()
                    .set("id", s(name))
                    .set("title", s(name))
                    .set("stateKey", s(name))
                    .build(),
                Json::Null,
            ]),
        )
        .set(
            "elements",
            Json::Array(vec![Obj::new()
                .set("id", s(name))
                .set("component", s(name))
                .set("repeat", s(name))
                .set("states", Obj::new().set(name, Json::Array(vec![inst])))
                .build()]),
        )
        .set(
            "assets",
            Json::Array(vec![Obj::new()
                .set("path", s(name))
                .set("provenance", s(name))
                .set("standsFor", s(name))
                .build()]),
        )
        .set("unmapped", Json::Null)
        .set("lint", Obj::new().set(name, s(name)))
        .set(
            "spec",
            Obj::new()
                .set(
                    "data",
                    Json::Array(vec![Obj::new()
                        .set("field", s(name))
                        .set("type", s(name))
                        .build()]),
                )
                .set(
                    "intents",
                    Json::Array(vec![Obj::new()
                        .set("id", s(name))
                        .set("label", s(name))
                        .set("states", s(name))
                        .build()]),
                )
                .set(
                    "focus",
                    Obj::new().set("onOpen", s(name)).set("note", s(name)),
                )
                .set("dependencies", Json::Array(vec![s(name)])),
        )
        .set(
            "bindings",
            Obj::new()
                .set(
                    "screen",
                    Obj::new().set("binding", Obj::new().set("x", s(name))),
                )
                .set(
                    "elements",
                    Obj::new().set(name, Obj::new().set("binding", s(name))),
                ),
        )
        .set(
            "tokens",
            Obj::new().set(
                "elements",
                Obj::new().set(
                    name,
                    Obj::new().set(
                        "color",
                        Obj::new().set("value", s(name)).set("token", s(name)),
                    ),
                ),
            ),
        )
        .build()
}

#[test]
fn hostile_names_cannot_break_the_markdown() {
    let names = [
        "a | b",
        "[link](http://e)",
        "![x](y)",
        "`tick`",
        "<script>alert(1)</script>",
        "line\nbreak\r\ncr",
        "\u{e9}\u{1F600}\u{0}",
        "",
    ];
    for n in names {
        let c = hostile_contract(n);
        let feedback = vec![Obj::new()
            .set("elementId", s(n))
            .set("text", s(n))
            .set("author", s(n))
            .build()];
        let findings = vec![Obj::new()
            .set("rule", s(n))
            .set("severity", s(n))
            .set("state", s(n))
            .set("message", s(n))
            .build()];
        let pack = pack_markdown(
            &c,
            &PackInput {
                findings: &findings,
                feedback: &feedback,
                diff: Some(3),
                project_title: n,
            },
        );
        let mut other = hostile_contract("other");
        if let Some(m) = other.as_object_mut() {
            m.insert("version".into(), Json::from(1u64));
        }
        let changes = diff_contracts(&other, &c);
        let diff = diff_markdown(&changes, &other, &c);
        for full in [&pack, &diff] {
            // A link inside a code span is text: check what is outside the code spans.
            let text = &full.split('`').step_by(2).collect::<Vec<_>>().join(" ");
            assert!(
                !text.contains("](http"),
                "a link for {n:?}: {}",
                full.lines()
                    .filter(|l| l.contains("](http"))
                    .collect::<Vec<_>>()
                    .join(" // ")
            );
            assert!(!text.contains("<script"), "markup for {n:?}");
            assert!(text.is_ascii(), "non-ASCII for {n:?}");
            for line in text.lines().filter(|l| l.starts_with('|')) {
                // Each table row keeps its cells: escaped pipes only inside cells.
                let cells = line.replace("\\|", "").matches('|').count();
                assert!(cells >= 3, "{line}");
            }
        }
    }
}

#[test]
fn malformed_documents_give_errors() {
    let cases: [&[u8]; 8] = [
        b"",
        b"{",
        b"[1,2",
        b"\xff\xfe{}",
        b"{\"a\":1,\"a\":2}",
        b"null",
        b"1e999",
        b"\"\\ud800\"",
    ];
    for c in cases {
        let _ = parse(c, 1 << 20, "case");
    }
    let deep = "[".repeat(10_000) + &"]".repeat(10_000);
    assert!(parse(deep.as_bytes(), 1 << 20, "deep").is_err());
    assert!(parse(&vec![b' '; 2000], 1000, "big").is_err());
    let png = turboux_contract::image::decode_png(&[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 255, b'I', b'D', b'A', b'T',
    ]);
    assert!(png.is_err());
}

#[test]
fn hostile_layouts_and_selectors() {
    use turboux_contract::canvas::{build_canvas_doc, CanvasOptions};
    let project = Obj::new().set("id", s("p")).build();
    let flows = [
        Json::Null,
        Obj::new().set("screens", Json::Array(vec![])).build(),
        Obj::new()
            .set(
                "screens",
                Json::Array(vec![Obj::new().set("id", s("../x")).build()]),
            )
            .build(),
        Obj::new()
            .set(
                "screens",
                Json::Array(
                    (0..61)
                        .map(|i| Obj::new().set("id", s(&format!("s{i}"))).build())
                        .collect(),
                ),
            )
            .build(),
    ];
    for f in &flows {
        assert!(build_canvas_doc(&project, f, &[], None, &CanvasOptions::default()).is_err());
    }
    let sels = [
        "",
        ",,,",
        "a >",
        "> >",
        "a:hover",
        "[x",
        "((((",
        "*.*",
        "#stage>>a",
    ];
    for sel in sels {
        let _ = turboux_contract::tracker::parse_selector(sel, Some("#stage"));
    }
}

#[test]
fn game_index_stops_at_the_depth_limit() {
    let tmp = std::env::temp_dir().join(format!("turboux-contract-deep-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let mut d = tmp.join("Content");
    for i in 0..60 {
        d = d.join(format!("d{i}"));
    }
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("WBP_Deep.uasset"), b"").unwrap();
    std::fs::write(tmp.join("Content/WBP_Top.uasset"), b"").unwrap();
    let cfg = turboux_contract::unreal::GameConfig {
        root: tmp.to_string_lossy().into_owned(),
        content: vec!["Content".to_owned()],
        source: vec!["Source".to_owned()],
        asset_prefixes: vec![],
        skip_dirs: vec![],
    };
    let doc =
        turboux_contract::unreal::build_index(&cfg, &tmp, "2026-01-01T00:00:00.000Z").unwrap();
    let stats = doc.get("stats").unwrap();
    assert_eq!(stats.get("assets").and_then(Json::as_u64), Some(1));
    assert!(stats.get("depthLimitStops").is_some());
    let missing = turboux_contract::unreal::GameConfig {
        root: tmp.join("nope").to_string_lossy().into_owned(),
        ..cfg
    };
    assert!(turboux_contract::unreal::build_index(&missing, &tmp, "x").is_err());
    let _ = std::fs::remove_dir_all(&tmp);
}
