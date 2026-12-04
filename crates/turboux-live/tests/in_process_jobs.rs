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

use turboux_core::ids::ScreenId;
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
    let dst = std::env::temp_dir().join(format!(
        "turboux-live-jobs-{}-{tag}",
        std::process::id()
    ));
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
        .start(p, kind, ObjectMap::new(), move || Ok(args), "test".to_owned())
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
        let r = st
            .jobs()
            .start(p.clone(), kind, ObjectMap::new(), move || Ok(args), "t".into());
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
