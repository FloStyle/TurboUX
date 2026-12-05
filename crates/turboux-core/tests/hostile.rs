//! Hostile input table for every loader, the record normalization and the request bodies.
//! Each case must return an error (or a value), never panic.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

use std::panic::{catch_unwind, AssertUnwindSafe};

use turboux_core::json::{self, Json};
use turboux_core::model::capture::{Contract, ContractLatest, Geometry, GoldenIndex};
use turboux_core::model::design::{
    BindingsFile, ComponentsFile, Concept, DecisionsFile, IntakeMeta, LintBaseline,
    LintFindingsFile, RuleConfig, ScreenSpec, TokensFile, UnrealIndex, VocabularyFile,
};
use turboux_core::model::flow::{Flow, IdMapFile, StatesFile};
use turboux_core::model::project::{ChunkMap, ProjectManifest, SplitGroups};
use turboux_core::model::records::{FeedbackFile, OverridesFile, ProvenanceFile, TrackerFile};
use turboux_core::model::service::{
    BindingsBody, ConceptBody, DecisionsBody, FeedbackBody, JobsFile, JournalEntry, OverridesBody,
    PresenceBody, ProvenanceBody, SpecBody, TokenRenameBody, TrackerBody,
};
use turboux_core::model::{load_fast, Document, FileModel};
use turboux_core::validate::overrides::{normalize_record, RecordContext};

fn deep(n: usize) -> Vec<u8> {
    let mut v = vec![b'['; n];
    v.extend(std::iter::repeat_n(b']', n));
    v
}

/// Inputs that every loader must refuse (built once: one input is above 128 MiB).
fn refused_inputs() -> &'static [(&'static str, Vec<u8>)] {
    static INPUTS: std::sync::OnceLock<Vec<(&'static str, Vec<u8>)>> = std::sync::OnceLock::new();
    INPUTS.get_or_init(build_inputs)
}

fn build_inputs() -> Vec<(&'static str, Vec<u8>)> {
    let mut big = b"{\"note\":\"".to_vec();
    big.extend(std::iter::repeat_n(b'a', 130 * 1024 * 1024));
    big.extend(b"\"}");
    vec![
        ("empty", Vec::new()),
        ("null", b"null".to_vec()),
        ("number", b"42".to_vec()),
        ("string", b"\"text\"".to_vec()),
        ("bool", b"true".to_vec()),
        ("truncated", b"{\"version\":".to_vec()),
        ("trailing data", b"{} {}".to_vec()),
        ("comment", b"{/* x */}".to_vec()),
        ("single quotes", b"{'a':1}".to_vec()),
        ("NaN", b"{\"version\":NaN}".to_vec()),
        ("bad utf-8", b"{\"note\":\"\xff\xfe\"}".to_vec()),
        ("byte order mark", b"\xef\xbb\xbf{}".to_vec()),
        ("lone surrogate", b"{\"note\":\"\\ud800\"}".to_vec()),
        ("deep nesting", deep(100_000)),
        ("deep objects", {
            let mut v = Vec::new();
            for _ in 0..5000 {
                v.extend_from_slice(b"{\"a\":");
            }
            v.extend_from_slice(b"1");
            v.extend(std::iter::repeat_n(b'}', 5000));
            v
        }),
        ("over the size limit", big),
    ]
}

fn refuses<T: FileModel>(name: &str) {
    for (case, bytes) in refused_inputs() {
        let tree = catch_unwind(AssertUnwindSafe(|| Document::<T>::load(bytes).is_err()));
        assert_eq!(
            tree.ok(),
            Some(true),
            "{name}: {case} must be an error, not a panic or a value"
        );
        let fast = catch_unwind(AssertUnwindSafe(|| load_fast::<T>(bytes).is_err()));
        assert_eq!(
            fast.ok(),
            Some(true),
            "{name}: {case} (fast) must be an error"
        );
    }
    // Wrong shapes and hostile values: no panic, whatever the result.
    for case in [
        &b"{}"[..],
        b"[]",
        b"[{}]",
        b"{\"version\":-1,\"revision\":-5}",
        b"{\"version\":1e400}",
        b"{\"revision\":18446744073709551616}",
        b"{\"id\":\"a\\u0000b\",\"screen\":\"..\\\\x\"}",
        b"{\"screens\":{\"a\":1,\"a\":2}}",
        b"{\"version\":1,\"version\":1}",
        b"{\"records\":[{\"id\":\"o-1\",\"target\":{\"path\":\"a{}\"}}],\"version\":1}",
        b"{\"elements\":[{\"id\":\"CON\",\"selector\":\"*\"}],\"screen\":\"C:\\\\x\"}",
        b"{\"groups\":{\"color\":[{\"name\":1}]}}",
    ] {
        let r = catch_unwind(AssertUnwindSafe(|| {
            let _ = Document::<T>::load(case);
            let _ = load_fast::<T>(case);
        }));
        assert!(
            r.is_ok(),
            "{name}: {} panicked",
            String::from_utf8_lossy(case)
        );
    }
}

macro_rules! table {
    ($($t:ty),+ $(,)?) => {
        #[test]
        fn every_loader_refuses_hostile_input() {
            $( refuses::<$t>(stringify!($t)); )+
        }
    };
}

table!(
    ProjectManifest,
    SplitGroups,
    ChunkMap,
    Flow,
    StatesFile,
    IdMapFile,
    ProvenanceFile,
    OverridesFile,
    FeedbackFile,
    TrackerFile,
    TokensFile,
    ComponentsFile,
    VocabularyFile,
    BindingsFile,
    UnrealIndex,
    ScreenSpec,
    DecisionsFile,
    LintFindingsFile,
    LintBaseline,
    RuleConfig,
    Concept,
    IntakeMeta,
    Geometry,
    GoldenIndex,
    Contract,
    ContractLatest,
    JobsFile,
    JournalEntry,
);

#[test]
fn duplicate_keys_are_refused_at_every_level() {
    for case in [
        &br#"{"version":1,"screens":{"home":{"notes":"a"},"home":{"notes":"b"}}}"#[..],
        br#"{"version":1,"revision":1,"revision":2,"screens":{}}"#,
        br#"{"version":1,"screens":{"home":{"notes":"a","notes":"b"}}}"#,
        br#"{"version":1,"screens":{},"x":1,"x":2}"#,
    ] {
        let r = Document::<TrackerFile>::load(case);
        assert!(r.is_err(), "{}", String::from_utf8_lossy(case));
    }
    assert!(json::parse(br#"{"a":{"b":1,"b":1}}"#, 1024, "t").is_err());
    let many: String = (0..40).map(|i| format!("\"k{i}\":1,")).collect::<String>() + "\"k3\":2";
    assert!(json::parse(format!("{{{many}}}").as_bytes(), 1 << 20, "t").is_err());
}

#[test]
fn ids_with_hostile_text_are_refused_in_files() {
    for case in [
        &br#"{"version":1,"screens":{"../x":{}}}"#[..],
        br#"{"version":1,"screens":{"a\u0000":{}}}"#,
        br#"{"version":1,"screens":{"CON/x":{}}}"#,
        br#"{"version":1,"screens":{"\uff0e\uff0e":{}}}"#,
    ] {
        assert!(
            Document::<TrackerFile>::load(case).is_err(),
            "{}",
            String::from_utf8_lossy(case)
        );
    }
}

#[test]
fn hostile_override_records() {
    let ctx = RecordContext {
        now: "2026-12-04T00:00:00.000Z",
        nonce: "1",
        components: None,
    };
    let huge = "x".repeat(10_000);
    let cases: Vec<String> = vec![
        "null".into(),
        "[]".into(),
        "\"text\"".into(),
        "{}".into(),
        r#"{"target":"shop.buy","css":{"color":"red"}}"#.into(),
        r#"{"target":{"id":"a b"},"css":{"color":"red"}}"#.into(),
        r#"{"target":{"path":"div{}"},"css":{"color":"red"}}"#.into(),
        r#"{"target":{"path":"   "},"css":{"color":"red"}}"#.into(),
        r#"{"target":{"id":"x[*]"},"css":{"color":"red"}}"#.into(),
        r#"{"target":{"id":"a","index":0},"css":{"color":"red"}}"#.into(),
        r#"{"target":{"id":"a","index":1.5},"css":{"color":"red"}}"#.into(),
        r#"{"target":{"id":"a"},"css":{"color":"red;}body{background:url(x)"}}"#.into(),
        r#"{"target":{"id":"a"},"css":{"color":"expression(alert(1))"}}"#.into(),
        r#"{"target":{"id":"a"},"css":{"background-image":"url(x)"}}"#.into(),
        r#"{"target":{"id":"a"},"css":{"color":["red"]}}"#.into(),
        r#"{"target":{"id":"a"},"css":"color:red"}"#.into(),
        r#"{"target":{"id":"a"},"css":{"width":"1e999px"}}"#.into(),
        r#"{"target":{"id":"a"},"css":{"color":"red"},"state":"s","stateKey":"a\"]{x}"}"#.into(),
        format!(r#"{{"target":{{"id":"a"}},"text":"{huge}"}}"#),
        format!(r#"{{"target":{{"id":"a"}},"css":{{"color":"red"}},"note":"{huge}"}}"#),
        r#"{"target":{"id":"a"},"css":{"color":"red"},"status":"done"}"#.into(),
        r#"{"target":{"id":"a"},"css":{"color":"red"},"id":"o-00000000"}"#.into(),
        r#"{"op":"insert","target":{"id":"a"},"component":"x","html":"<script>"}"#.into(),
        r#"{"op":"insert","target":{"id":"a"},"component":"x y"}"#.into(),
        r#"{"op":"insert","target":{"id":"a"},"component":"x","id":"i-../.."}"#.into(),
        r#"{"op":"insert","target":{"id":"a"},"component":"x","index":10001}"#.into(),
        r#"{"op":"insert","target":{"id":"a"},"component":"x","text":{"a b":"x"}}"#.into(),
        r#"{"op":"remove","target":{"id":"a"},"css":{"color":"red"}}"#.into(),
        r#"{"target":{"id":"a"},"css":{"color":"red"},"tokens":{"width":"t"}}"#.into(),
        r#"{"target":{"id":"a"},"css":{"color":"red"},"tokens":{"color":"<b>"}}"#.into(),
        r#"{"target":{"id":"a"},"css":{"color":"red"},"source":{"a":{"b":1}}}"#.into(),
        r#"{"target":{"id":"a"},"css":{"color":"red"},"source":{"a":1,"b":1,"c":1,"d":1,"e":1,"f":1,"g":1,"h":1,"i":1}}"#.into(),
        r#"{"target":{"id":"a"},"css":{"color":"red"},"offToken":"yes"}"#.into(),
        r#"{"target":{"id":"a"},"css":{"color":"red"},"screen":"../x"}"#.into(),
    ];
    for case in &cases {
        let tree = json::parse(case.as_bytes(), 1 << 20, "case").unwrap();
        let r = catch_unwind(AssertUnwindSafe(|| normalize_record(&tree, &ctx)));
        match r {
            Ok(result) => assert!(result.is_err(), "{case} must be refused"),
            Err(_) => panic!("{case} panicked"),
        }
    }
}

#[test]
fn hostile_bodies_never_panic() {
    let cases: [&[u8]; 9] = [
        b"{}",
        b"[]",
        br#"{"expectedRevision":-1}"#,
        br#"{"expectedRevision":9007199254740992}"#,
        br#"{"expectedRevision":1,"screens":{"../x":{"widget":"a"}}}"#,
        br#"{"expectedRevision":1,"set":{"k":{"decision":"maybe"}}}"#,
        br#"{"action":"add","author":"a","comment":{"elementId":"x","text":"t","rect":[1,2,3]}}"#,
        br#"{"name":"a","screen":"..","extra":1}"#,
        br#"{"expectedRevision":1,"spec":{"intents":[{"id":"a","states":["../x"]}]}}"#,
    ];
    for case in cases {
        let r = catch_unwind(AssertUnwindSafe(|| {
            let _ = json::parse_typed::<FeedbackBody>(case, 1 << 18, "b");
            let _ = json::parse_typed::<ProvenanceBody>(case, 1 << 18, "b");
            let _ = json::parse_typed::<TrackerBody>(case, 1 << 18, "b");
            let _ = json::parse_typed::<OverridesBody>(case, 1 << 18, "b");
            let _ = json::parse_typed::<TokenRenameBody>(case, 1 << 18, "b");
            let _ = json::parse_typed::<BindingsBody>(case, 1 << 18, "b");
            let _ = json::parse_typed::<DecisionsBody>(case, 1 << 18, "b");
            let _ = json::parse_typed::<SpecBody>(case, 1 << 18, "b");
            let _ = json::parse_typed::<ConceptBody>(case, 1 << 18, "b");
            let _ = json::parse_typed::<PresenceBody>(case, 1 << 18, "b");
        }));
        assert!(r.is_ok(), "{} panicked", String::from_utf8_lossy(case));
    }
    assert!(json::parse_typed::<PresenceBody>(br#"{"name":"a","extra":1}"#, 1024, "b").is_err());
    assert!(json::parse_typed::<BindingsBody>(
        br#"{"expectedRevision":1,"screens":{"../x":null}}"#,
        1024,
        "b"
    )
    .is_err());
    assert!(json::parse_typed::<FeedbackBody>(&vec![b' '; 300_000], 1 << 18, "b").is_err());
    // A provenance target names one rule: a match or a selector, never both.
    let two = br#"{"expectedRevision":1,"targets":[{"match":"x","selector":"y"}],"provenance":"game","reviewer":"r"}"#;
    assert!(json::parse_typed::<ProvenanceBody>(two, 1024, "b").is_err());
    let one = br#"{"expectedRevision":1,"targets":[{"match":"x"},{"selector":"y"}],"provenance":"game","reviewer":"r"}"#;
    assert!(json::parse_typed::<ProvenanceBody>(one, 1024, "b").is_ok());
}

#[test]
fn the_json_value_type_survives_hostile_trees() {
    let r = catch_unwind(|| {
        let _ = json::parse(&deep(10_000), 1 << 20, "t");
        let _ = json::parse(b"[1e400]", 1024, "t");
        let wide = format!("[{}0]", "0,".repeat(200_000));
        let tree = json::parse(wide.as_bytes(), 1 << 22, "t").unwrap();
        assert_eq!(tree.as_array().map(Vec::len), Some(200_001));
        let _ = json::to_string(&tree, json::JsonStyle::SERVICE);
        Json::Null
    });
    assert!(r.is_ok());
}
