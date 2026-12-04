//! Golden parity on a private project: runs only when `TURBOUX_PRIVATE_PROJECT` names a project
//! folder with a `golden/` set. The reference (Node) builds the page as the live service does
//! (`build --no-overrides`); this crate captures it; the compare must show equal geometry for
//! every state and pixels within the project tolerance. Messages never show a private path.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

use std::path::{Path, PathBuf};
use std::time::Instant;

use turboux_capture::golden::capture::{capture, CaptureOptions, Source};
use turboux_capture::golden::compare::{compare_dirs, CompareOptions};
use turboux_capture::golden::config::{load_states, resolve_config};

#[test]
fn private_project_capture_equals_its_golden_set() {
    let Some(dir) = std::env::var_os("TURBOUX_PRIVATE_PROJECT").map(PathBuf::from) else {
        eprintln!("skipped: TURBOUX_PRIVATE_PROJECT is not set");
        return;
    };
    if turboux_capture::browser::find_browser(None).is_err()
        || !dir.join("golden").join("index.json").is_file()
    {
        eprintln!("skipped: no browser or no golden set");
        return;
    }
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..");
    let tmp = std::env::temp_dir().join(format!("turboux-capture-private-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let build = tmp.join("build");
    let status = std::process::Command::new("node")
        .arg(root.join("tux").join("bin").join("tux.mjs"))
        .args(["build", "--project"])
        .arg(&dir)
        .arg("--out")
        .arg(&build)
        .arg("--no-overrides")
        .stdout(std::process::Stdio::null())
        .status()
        .expect("node runs the reference build");
    assert!(status.success(), "reference build");
    let mut flags = turboux_capture::cli::args::Flags::default();
    flags.0.insert(
        "project".to_owned(),
        turboux_capture::cli::args::FlagValue::Str(dir.display().to_string()),
    );
    let cfg = resolve_config(&flags, &root).unwrap();
    let states = load_states(cfg.states_file.as_deref()).unwrap();
    let n = states.len();
    let opts = CaptureOptions {
        cfg,
        states,
        src: Source::File {
            path: build.join("index.html"),
            file_protocol: false,
        },
        out_dir: tmp.join("rust"),
        http_ports: vec![0],
        cdp_port: 0,
        headless: true,
        executable: None,
        extra_args: Vec::new(),
        id_maps: None,
    };
    let t0 = Instant::now();
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let idx = rt.block_on(capture(opts, &mut |_| {})).unwrap();
    let secs = t0.elapsed().as_secs_f64();
    let s = idx.summary.clone().unwrap();
    let r = compare_dirs(
        &dir.join("golden"),
        &tmp.join("rust"),
        &CompareOptions::default(),
        &mut |_| {},
    )
    .unwrap();
    eprintln!(
        "private project: {n} states in {secs:.1} s ({:.2} s per state); captured ok {}/{}; geometry equal {}/{}; pixels equal {}/{}; within tolerance {}/{}",
        secs / n as f64,
        s.ok,
        s.states,
        r.summary.geometry_equal,
        r.summary.states,
        r.summary.pixel_equal,
        r.summary.pixel_compared,
        r.summary.pixel_within_tolerance,
        r.summary.pixel_compared
    );
    let bad: Vec<String> = r
        .results
        .iter()
        .filter(|x| !x.ok)
        .map(|x| {
            format!(
                "{} {:?} {:?}",
                x.id,
                x.notes,
                x.geometry.as_ref().map(|g| g.count)
            )
        })
        .collect();
    let keep = std::env::var_os("TURBOUX_KEEP_CAPTURE").is_some();
    if !keep {
        let _ = std::fs::remove_dir_all(&tmp);
    }
    assert_eq!(r.summary.geometry_equal, r.summary.states, "{bad:?}");
    assert!(r.ok, "{bad:?}");
}
