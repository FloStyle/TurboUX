//! The job kinds that run in process (`jobs::host_tools`) on a copy of `examples/live-demo`,
//! with no worker: each one ends `done` and writes its files. A job that needs the browser
//! answers "worker not available" before it starts.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use turboux_core::ids::{ItemName, ScreenId};
use turboux_core::json::{Json, ObjectMap};
use turboux_core::model::service::{JobArgs, JobType};
use turboux_live::jobs::{host_tools, ToolRunner, ToolSet};
use turboux_live::{IdentityProvider, LiveConfig, LiveState, LocalKey};

fn copy(src: &Path, dst: &Path) {
    std::fs::create_dir_all(dst).unwrap();
    for e in std::fs::read_dir(src).unwrap() {
        let e = e.unwrap();
        let to = dst.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy(&e.path(), &to);
        } else {
            std::fs::copy(e.path(), &to).unwrap();
        }
    }
}

fn demo(tag: &str) -> PathBuf {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/live-demo");
    let dst = std::env::temp_dir().join(format!("turboux-live-jobs-{}-{tag}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dst);
    copy(&src, &dst);
    dst
}

fn state(dir: &Path) -> LiveState {
    let runner: Arc<dyn ToolRunner> = Arc::new(ToolSet::new(host_tools(None), None));
    LiveState::new(LiveConfig {
        projects: vec![dir.to_path_buf()],
        identity: Arc::new(LocalKey::generate()) as Arc<dyn IdentityProvider>,
        runner: Some(runner),
        canvas_store: None,
        tool_root: None,
        limits: turboux_live::Limits::default(),
    })
    .unwrap()
}

async fn run(st: &LiveState, kind: JobType, args: JobArgs) -> Json {
    let p = st.project("live-demo").unwrap();
    let view = st
        .jobs()
        .start(
            p,
            kind,
            ObjectMap::new(),
            move || Ok(args),
            "test".to_owned(),
        )
        .unwrap();
    let id = view.get("jobId").and_then(Json::as_str).unwrap().to_owned();
    for _ in 0..1200 {
        let v = st.jobs().get("live-demo", &id).unwrap();
        if v.get("status").and_then(Json::as_str) != Some("running") {
            return v;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("job {id} did not end");
}

fn log_of(v: &Json) -> String {
    v.get("log")
        .and_then(Json::as_array)
        .map(|l| {
            l.iter()
                .filter_map(Json::as_str)
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default()
}

fn status(v: &Json) -> &str {
    v.get("status").and_then(Json::as_str).unwrap_or("")
}

#[tokio::test(flavor = "multi_thread")]
async fn in_process_jobs_run_with_no_worker() {
    let dir = demo("all");
    let st = state(&dir);
    let cases: Vec<(JobType, JobArgs)> = vec![
        (JobType::Lint, JobArgs::Lint),
        (JobType::Flow, JobArgs::Flow),
        (JobType::Tracker, JobArgs::Tracker),
        (
            JobType::Freeze,
            JobArgs::Freeze {
                screen: ScreenId::new("menu").unwrap(),
                note: Some("in process".to_owned()),
            },
        ),
        (JobType::Export, JobArgs::Export { lite: false }),
        (JobType::Export, JobArgs::Export { lite: true }),
        (JobType::Kit, JobArgs::Kit),
        (JobType::PublishPage, JobArgs::PublishPage),
        (JobType::Tokens, JobArgs::Tokens),
        (JobType::ProvenanceFill, JobArgs::ProvenanceFill),
    ];
    for (kind, args) in cases {
        let v = run(&st, kind, args).await;
        assert_eq!(status(&v), "done", "{}: {}", kind.as_str(), log_of(&v));
        assert!(
            !log_of(&v).contains("no worker"),
            "{}: ran in process",
            kind.as_str()
        );
    }
    assert!(dir.join(".turboux/lint/findings.json").is_file());
    assert!(dir.join(".turboux/report/lint.html").is_file());
    assert!(dir.join(".turboux/report/flow.html").is_file());
    assert!(dir.join(".turboux/report/tracker.json").is_file());
    assert!(dir.join("screens/menu/rev-1/contract.json").is_file());
    assert!(dir.join(".turboux/share/live-demo.html").is_file());
    assert!(dir.join(".turboux/share/live-demo.lite.html").is_file());
    assert!(dir.join(".turboux/kit/live-demo.kit.html").is_file());
    assert!(dir.join("tokens/tokens.json").is_file());
    // The exact build of an unchanged split gives the source page back, byte for byte.
    let page = std::fs::read(dir.join(".turboux/page/demo.html")).unwrap();
    let source = std::fs::read(dir.join("source/demo.html")).unwrap();
    assert_eq!(page, source, "publish-page is the exact build");
    st.shutdown(Duration::from_secs(5)).await;
    let _ = std::fs::remove_dir_all(&dir);
}

fn put(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// A fake game tree (names only: the index never opens an asset) named in `project.json`.
fn add_game(dir: &Path) -> PathBuf {
    let game = dir.with_extension("game");
    let _ = std::fs::remove_dir_all(&game);
    for rel in ["Content/UI/WBP_MainMenu.uasset", "Content/UI/T_Icon.uasset"] {
        put(&game.join(rel), "not a real asset");
    }
    put(
        &game.join("Source/Demo/Public/MenuWidget.h"),
        "#pragma once
UCLASS()
class DEMO_API UMenuWidget : public UUserWidget
{
};
",
    );
    let file = dir.join("project.json");
    let mut m: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    m["game"] = serde_json::json!({ "root": game.to_string_lossy(), "content": ["Content"],
        "source": ["Source"], "assetPrefixes": ["WBP_", "T_"] });
    std::fs::write(&file, serde_json::to_vec_pretty(&m).unwrap()).unwrap();
    game
}

/// A concept of the menu screen: the layers are the scene of the frozen contract, with one
/// layer moved, as the concept tests of the reference make it.
fn add_concept(dir: &Path) {
    let bytes = std::fs::read(dir.join("screens/menu/rev-1/contract.json")).unwrap();
    let contract = turboux_core::json::parse(&bytes, 1 << 26, "contract.json").unwrap();
    let scene = turboux_contract::scene::contract_to_scene(
        &contract,
        &turboux_contract::scene::SceneOptions {
            project_id: "live-demo",
            state: None,
            viewport: Json::Null,
            tokens: Json::Null,
            title: None,
        },
    )
    .unwrap();
    let mut layers: serde_json::Value = serde_json::to_value(&scene).unwrap();
    if let Some(first) = layers["nodes"][0]["children"][0]["box"]["x"].as_f64() {
        layers["nodes"][0]["children"][0]["box"]["x"] = serde_json::json!(first + 10.0);
    }
    let c = dir.join("concepts/menu/c1");
    put(&c.join("layers.json"), &layers.to_string());
    put(
        &c.join("concept.json"),
        &serde_json::json!({ "version": 1, "id": "c1", "screen": "menu", "state": "menu.main",
            "title": "Menu v2", "author": "artist", "date": "2026-12-04", "image": "image.png",
            "layers": "layers.json", "provenance": "authored", "status": "open" })
        .to_string(),
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn unreal_index_and_concept_diff_run_in_process() {
    let dir = demo("game");
    let game = add_game(&dir);
    let st = state(&dir);
    let v = run(&st, JobType::UnrealIndex, JobArgs::UnrealIndex).await;
    assert_eq!(status(&v), "done", "{}", log_of(&v));
    let index = std::fs::read_to_string(dir.join(".turboux/unreal-index.json")).unwrap();
    assert!(
        index.contains("WBP_MainMenu") && index.contains("UMenuWidget"),
        "{index}"
    );
    let v = run(
        &st,
        JobType::Freeze,
        JobArgs::Freeze {
            screen: ScreenId::new("menu").unwrap(),
            note: None,
        },
    )
    .await;
    assert_eq!(status(&v), "done", "{}", log_of(&v));
    add_concept(&dir);
    let v = run(
        &st,
        JobType::ConceptDiff,
        JobArgs::ConceptDiff {
            screen: ScreenId::new("menu").unwrap(),
            concept: ItemName::new("c1").unwrap(),
            propose: false,
        },
    )
    .await;
    assert_eq!(status(&v), "done", "{}", log_of(&v));
    let diff = std::fs::read_to_string(dir.join("concepts/menu/c1/diff.json")).unwrap();
    assert!(diff.contains("matched"), "{diff}");
    st.shutdown(Duration::from_secs(5)).await;
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&game);
}

#[tokio::test(flavor = "multi_thread")]
async fn browser_jobs_answer_worker_not_available() {
    let dir = demo("browser");
    let st = state(&dir);
    let p = st.project("live-demo").unwrap();
    for (kind, args) in [
        (JobType::Golden, JobArgs::Golden { only: None }),
        (JobType::Components, JobArgs::Components),
        (JobType::Sync, JobArgs::Sync),
    ] {
        let r = st.jobs().start(
            p.clone(),
            kind,
            ObjectMap::new(),
            move || Ok(args),
            "t".into(),
        );
        let e = r.expect_err(kind.as_str());
        assert!(
            e.to_string().contains("worker not available") || kind == JobType::Sync,
            "{}: {e}",
            kind.as_str()
        );
    }
    st.shutdown(Duration::from_secs(5)).await;
    let _ = std::fs::remove_dir_all(&dir);
}
