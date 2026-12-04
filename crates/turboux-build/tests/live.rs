//! The cached live page of the server: built once, served from the cache while the signature is
//! the same, built again when a source file changes; no per-request data in the page.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;

use common::*;
use turboux_build::{build_signature, live_page, load_project, Runtime};

#[test]
fn live_page_is_cached_by_signature() {
    let t = Temp::new("livepage");
    let p = t.path("proj");
    copy_dir(&repo_root().join("examples").join("live-demo"), &p);
    copy_dir(&fixture("live-extra"), &p);
    let rt = Runtime::embedded();
    let first = live_page(&p, "/api/live/live-demo", &rt).unwrap();
    assert!(first.built);
    assert!(first.file.ends_with("index.html"));
    let html = std::fs::read(&first.file).unwrap();
    let cfg: serde_json::Value = serde_json::from_str(&config_text(&html)).unwrap();
    assert_eq!(cfg["service"]["base"], "/api/live/live-demo");
    assert!(
        cfg.get("overrides").is_none(),
        "no overrides in the cached page"
    );
    assert!(!String::from_utf8_lossy(&html).contains("id=\"tux-overrides\""));
    assert!(cfg["components"].as_array().is_some_and(|c| !c.is_empty()));

    let again = live_page(&p, "/api/live/live-demo", &rt).unwrap();
    assert!(!again.built);
    assert_eq!(again.signature, first.signature);

    // An override write does not change the page.
    std::fs::write(
        p.join("overrides.json"),
        r#"{"version":1,"revision":9,"records":[]}"#,
    )
    .unwrap();
    assert!(!live_page(&p, "/api/live/live-demo", &rt).unwrap().built);

    // A module edit does.
    std::thread::sleep(std::time::Duration::from_millis(20));
    let module = p.join("modules").join("01_data.js");
    let mut text = std::fs::read(&module).unwrap();
    text.extend_from_slice(b"\n// edit\n");
    std::fs::write(&module, text).unwrap();
    let project = load_project(&p).unwrap();
    assert_ne!(build_signature(&project, &rt), first.signature);
    let rebuilt = live_page(&p, "/api/live/live-demo", &rt).unwrap();
    assert!(rebuilt.built);
    assert!(String::from_utf8_lossy(&std::fs::read(&rebuilt.file).unwrap()).contains("// edit"));
    // No absolute path of the machine in the signature.
    assert!(!rebuilt.signature.contains(&t.text()));
}
