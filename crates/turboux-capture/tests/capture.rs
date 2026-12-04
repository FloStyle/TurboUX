//! Browser tests of `turboux-capture`: the CDP driver, the golden capture of the demo project
//! against its committed golden set, template capture and intake against the reference outputs
//! (`tests/expected`, made by `make-expected.mjs`), override verify with fakes, process and
//! profile cleanup, and hostile pages.
//!
//! The browser tests are skipped (with a line on stderr) when no browser is installed. They run
//! with no Node: the golden test removes every folder with a Node executable from `PATH` first.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use turboux_capture::browser::{find_browser, launch, LaunchOptions};
use turboux_capture::golden::capture::{capture, CaptureOptions, Source};
use turboux_capture::golden::compare::{compare_dirs, CompareOptions};
use turboux_capture::golden::config::{load_states, resolve_config};
use turboux_capture::harness::harness_source;
use turboux_capture::intake::{check, normalize_grid, CheckOptions};
use turboux_capture::server::{http_get, http_request, serve, ServeConfig};
use turboux_capture::templates::{capture_templates, TemplateJob, TemplateOptions};
use turboux_capture::verify::{verify, CoreRecordSource, PageFiles, VerifyOptions};
use turboux_capture::CaptureError;

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..")
}

fn demo() -> PathBuf {
    root().join("examples").join("live-demo")
}

fn expected() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("expected")
}

fn rt() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

fn has_browser() -> bool {
    match find_browser(None) {
        Ok(_) => true,
        Err(e) => {
            eprintln!("skipped: {e}");
            false
        }
    }
}

/// Browser tests run one at a time: they are heavy, and the timing of the screenshots of a
/// state must not depend on another browser that renders at the same time.
fn serial() -> std::sync::MutexGuard<'static, ()> {
    static M: OnceLock<Mutex<()>> = OnceLock::new();
    M.get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> TempDir {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let p = std::env::temp_dir().join(format!(
            "turboux-capture-test-{tag}-{}-{n}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        TempDir(p)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let t = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &t);
        } else {
            std::fs::copy(e.path(), t).unwrap();
        }
    }
}

fn pid_alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        let out = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).contains(&format!(" {pid} "))
    }
    #[cfg(not(windows))]
    {
        Path::new(&format!("/proc/{pid}")).exists()
    }
}

fn wait_gone(pid: u32, profile: &Path) {
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_secs(10) && (pid_alive(pid) || profile.exists()) {
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(!pid_alive(pid), "browser process {pid} must be stopped");
    assert!(!profile.exists(), "profile folder must be removed");
}

/// Removes every `PATH` folder that holds a Node executable: the capture must not need one.
fn strip_node_from_path() {
    let Some(path) = std::env::var_os("PATH") else {
        return;
    };
    let kept: Vec<PathBuf> = std::env::split_paths(&path)
        .filter(|d| !d.join("node.exe").exists() && !d.join("node").exists())
        .collect();
    std::env::set_var("PATH", std::env::join_paths(kept).unwrap());
}

#[test]
fn static_server_no_cache_mime_range_404_and_no_escape() {
    let dir = TempDir::new("srv");
    std::fs::create_dir_all(dir.0.join("sub")).unwrap();
    std::fs::write(dir.0.join("index.html"), "<p>hi</p>").unwrap();
    std::fs::write(dir.0.join("sub").join("a&b.txt"), "0123456789").unwrap();
    std::fs::write(
        dir.0
            .join("..")
            .join(format!("turboux-outside-{}.txt", std::process::id())),
        "secret",
    )
    .unwrap();
    rt().block_on(async {
        let s = serve(
            ServeConfig {
                root: Some(dir.0.clone()),
                ..ServeConfig::default()
            },
            &[0],
        )
        .await
        .unwrap();
        let (st, body, h) = http_get(s.url(), 1 << 20).await.unwrap();
        assert_eq!((st, body.as_slice()), (200, &b"<p>hi</p>"[..]));
        let hv = |k: &str| {
            h.iter()
                .find(|(x, _)| x == k)
                .map(|(_, v)| v.clone())
                .unwrap_or_default()
        };
        assert!(hv("cache-control").contains("no-store"));
        assert!(hv("content-type").contains("text/html"));
        let (st, body, _) = http_request(
            &format!("{}sub/a%26b.txt", s.url()),
            &[("Range", "bytes=2-4")],
            1 << 20,
        )
        .await
        .unwrap();
        assert_eq!((st, body.as_slice()), (206, &b"234"[..]));
        let (st, _, _) = http_request(
            &format!("{}sub/a%26b.txt", s.url()),
            &[("Range", "bytes=20-")],
            1 << 20,
        )
        .await
        .unwrap();
        assert_eq!(st, 416);
        assert_eq!(
            http_get(&format!("{}nope.css", s.url()), 1 << 20)
                .await
                .unwrap()
                .0,
            404
        );
        for bad in [
            "../x",
            "%2e%2e/x",
            "sub/%2e%2e/%2e%2e/x",
            "%00",
            "sub/..%5c..%5cx",
            "C:/Windows/win.ini",
        ] {
            let (st, _, _) = http_get(&format!("{}{bad}", s.url()), 1 << 20)
                .await
                .unwrap();
            assert!(st == 403 || st == 404, "{bad}: {st}");
        }
        let outside = format!("{}..%2fturboux-outside-{}.txt", s.url(), std::process::id());
        assert_ne!(http_get(&outside, 1 << 20).await.unwrap().0, 200);
        s.close().await;
    });
    let _ = std::fs::remove_file(
        dir.0
            .join("..")
            .join(format!("turboux-outside-{}.txt", std::process::id())),
    );
}

#[test]
fn browser_goto_eval_errors_screenshot_harness_and_stop_by_handle() {
    if !has_browser() {
        return;
    }
    let _g = serial();
    let dir = TempDir::new("cdp");
    std::fs::write(
        dir.0.join("p.html"),
        r#"<!doctype html><html><body style="margin:0">
<div id="S" style="width:200px;height:100px;background:rgb(10,20,30);position:relative"><span id="t">x</span><canvas id="c" width="20" height="20"></canvas></div>
<script>
let st = { n: 0, at: Date.now(), r: Math.random() };
setTimeout(() => { st.n = 1; document.getElementById('t').textContent = 'timer'; }, 1000);
const c = document.getElementById('c').getContext('2d'); c.fillStyle = 'red'; c.fillRect(0, 0, 5, 5);
console.error('expected test error');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function seq() { await sleep(100); st.seq = 1; await sleep(100); st.seq = 2; await sleep(100); st.seq = 3; }
</script></body></html>"#,
    )
    .unwrap();
    let (pid, profile) = rt().block_on(async {
        let srv = serve(
            ServeConfig {
                root: Some(dir.0.clone()),
                ..ServeConfig::default()
            },
            &[0],
        )
        .await
        .unwrap();
        let b = launch(&LaunchOptions {
            width: 400,
            height: 300,
            ..LaunchOptions::default()
        })
        .await
        .unwrap();
        let (pid, profile) = (b.pid(), b.profile_dir().to_path_buf());
        assert!(pid > 0 && profile.is_dir());
        let page = b.new_page(Some((400, 300))).await.unwrap();
        page.add_init_script(&harness_source("2026-12-01T12:00:00Z", 7.0).unwrap())
            .await
            .unwrap();
        let url = format!("{}p.html", srv.url());
        let t = Duration::from_secs(10);
        let e = |x: &str| x.to_owned();
        page.goto(&url, Some("typeof st === 'object'"), t)
            .await
            .unwrap();
        let ev = |x: &'static str| page.eval(x, t, true);
        assert_eq!(ev("st.n").await.unwrap(), json!(0));
        assert_eq!(
            ev("st.at === Date.parse('2026-12-01T12:00:00Z')")
                .await
                .unwrap(),
            json!(true)
        );
        let r1 = ev("st.r").await.unwrap();
        ev("__tux.advance(999)").await.unwrap();
        assert_eq!(ev("st.n").await.unwrap(), json!(0));
        ev("__tux.advance(1)").await.unwrap();
        assert_eq!(ev("st.n").await.unwrap(), json!(1));
        assert_eq!(ev("Date.now() - st.at").await.unwrap(), json!(1000));
        ev("seq(); __tux.advance(250)").await.unwrap();
        assert_eq!(ev("st.seq").await.unwrap(), json!(2));
        ev("__tux.advance(50)").await.unwrap();
        assert_eq!(ev("st.seq").await.unwrap(), json!(3));
        assert_eq!(
            ev("new Promise(r => __tux.real.setTimeout(() => r(42), 10))")
                .await
                .unwrap(),
            json!(42)
        );
        assert!(matches!(
            ev("nope.x").await,
            Err(CaptureError::PageException(_))
        ));
        assert!(
            page.errors()
                .iter()
                .any(|x| x.text.contains("expected test error")),
            "{:?}",
            e("errors")
        );
        let g = ev("__tux.measure({stage:'#S', designWidth:200, designHeight:100})")
            .await
            .unwrap();
        let els = g["elements"].as_array().unwrap();
        assert_eq!(
            els.iter().find(|x| x["tag"] == "span").unwrap()["text"],
            "timer"
        );
        assert_eq!(
            els.iter().find(|x| x["tag"] == "canvas").unwrap()["ink"],
            true
        );
        let png = page
            .screenshot(Some(turboux_capture::cdp::Clip {
                x: 0.0,
                y: 0.0,
                width: 200.0,
                height: 100.0,
                scale: 1.0,
            }))
            .await
            .unwrap();
        let img = turboux_capture::png_io::decode(&png).unwrap();
        assert_eq!(img.width, 200);
        assert_eq!(&img.data[img.data.len() - 4..], &[10, 20, 30, 255]);
        page.goto(&url, Some("typeof st === 'object'"), t)
            .await
            .unwrap();
        assert_eq!(page.eval("st.r", t, true).await.unwrap(), r1);
        // An endless script is stopped at the time limit, and the page stays usable.
        let r = page.eval("for(;;){}", Duration::from_secs(2), true).await;
        assert!(matches!(r, Err(CaptureError::Timeout(_))), "{r:?}");
        assert_eq!(page.eval("1 + 1", t, true).await.unwrap(), json!(2));
        page.close().await;
        b.close().await;
        srv.close().await;
        (pid, profile)
    });
    wait_gone(pid, &profile);
}

#[test]
fn browser_and_profile_are_gone_after_an_error_and_after_a_panic() {
    if !has_browser() {
        return;
    }
    let _g = serial();
    // Error path: the caller drops the browser while a call fails.
    let (pid, profile) = rt().block_on(async {
        let b = launch(&LaunchOptions::default()).await.unwrap();
        let page = b.new_page(None).await.unwrap();
        let r = page
            .goto("http://127.0.0.1:9/never", None, Duration::from_secs(3))
            .await;
        assert!(r.is_err());
        (b.pid(), b.profile_dir().to_path_buf())
        // `b` drops here with no close.
    });
    wait_gone(pid, &profile);
    // Panic in a test thread: unwinding drops the browser.
    let (tx, rx) = std::sync::mpsc::channel();
    let h = std::thread::spawn(move || {
        rt().block_on(async {
            let b = launch(&LaunchOptions::default()).await.unwrap();
            tx.send((b.pid(), b.profile_dir().to_path_buf())).unwrap();
            panic!("test panic with a running browser");
        });
    });
    assert!(h.join().is_err());
    let (pid, profile) = rx.recv().unwrap();
    wait_gone(pid, &profile);
}

fn demo_capture(out: &Path, src: &Path) -> turboux_core::model::capture::GoldenIndex {
    let mut flags = turboux_capture::cli::args::Flags::default();
    flags.0.insert(
        "project".to_owned(),
        turboux_capture::cli::args::FlagValue::Str(demo().display().to_string()),
    );
    let cfg = resolve_config(&flags, &root()).unwrap();
    let states = load_states(cfg.states_file.as_deref()).unwrap();
    let opts = CaptureOptions {
        cfg,
        states,
        src: Source::File {
            path: src.to_path_buf(),
            file_protocol: false,
        },
        out_dir: out.to_path_buf(),
        http_ports: vec![0],
        cdp_port: 0,
        headless: true,
        executable: None,
        extra_args: Vec::new(),
        id_maps: None,
    };
    rt().block_on(capture(opts, &mut |l| eprintln!("{l}")))
        .unwrap()
}

#[test]
fn demo_golden_capture_equals_the_committed_set_and_is_repeatable_with_no_node() {
    if !has_browser() {
        return;
    }
    let _g = serial();
    strip_node_from_path();
    let tmp = TempDir::new("golden");
    let page = demo().join("source").join("demo.html");
    let t0 = Instant::now();
    let idx = demo_capture(&tmp.0.join("a"), &page);
    let per_state = t0.elapsed().as_secs_f64() / 16.0;
    eprintln!("demo capture: {:.2} s per state", per_state);
    let s = idx.summary.as_ref().unwrap();
    assert_eq!((s.states, s.ok, s.page_errors), (16, 16, 0));
    let golden = demo().join("golden");
    let r = compare_dirs(
        &golden,
        &tmp.0.join("a"),
        &CompareOptions::default(),
        &mut |_| {},
    )
    .unwrap();
    assert_eq!(
        r.summary.geometry_equal,
        16,
        "{:?}",
        r.results
            .iter()
            .filter(|x| !x.ok)
            .map(|x| &x.id)
            .collect::<Vec<_>>()
    );
    assert!(r.ok, "pixels within the project tolerance");
    // Geometry files are byte-equal to the reference files.
    for st in &idx.states {
        let name = format!("{}.geom.json", st.id.as_str());
        assert_eq!(
            std::fs::read(golden.join(&name)).unwrap(),
            std::fs::read(tmp.0.join("a").join(&name)).unwrap(),
            "{name}"
        );
    }
    // A second capture equals the first one, bytes of pictures included.
    demo_capture(&tmp.0.join("b"), &page);
    let r2 = compare_dirs(
        &tmp.0.join("a"),
        &tmp.0.join("b"),
        &CompareOptions::default(),
        &mut |_| {},
    )
    .unwrap();
    assert!(r2.ok && r2.summary.pixel_equal == 16);
}

#[test]
fn template_capture_equals_the_reference() {
    if !has_browser() {
        return;
    }
    let _g = serial();
    let jobs: Vec<TemplateJob> =
        serde_json::from_slice(&std::fs::read(expected().join("demo-template-jobs.json")).unwrap())
            .unwrap();
    let want = std::fs::read_to_string(expected().join("demo-templates.json"))
        .unwrap()
        .replace("\r\n", "\n");
    let page = std::fs::read(demo().join("source").join("demo.html")).unwrap();
    let opts = TemplateOptions {
        asset_dirs: vec!["img".to_owned()],
        http_ports: vec![0],
        cdp_port: 0,
        executable: None,
    };
    let r = rt()
        .block_on(capture_templates(&demo(), page, &jobs, &opts, &mut |_| {}))
        .unwrap();
    assert!(r.warnings.is_empty(), "{:?}", r.warnings);
    let got =
        turboux_core::json::to_text(&r.templates, turboux_core::json::JsonStyle::CONTRACT).unwrap();
    assert_eq!(got, want);
}

fn intake_case(name: &str) -> (Value, String, String) {
    let tmp = TempDir::new("intake");
    let proj = tmp.0.join("p");
    copy_dir(&demo(), &proj);
    let fx = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("intake")
        .join(name);
    let read = |f: &str| {
        std::fs::read(fx.join(f))
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
    };
    let rules = |f: &str| {
        read(f).or_else(|| {
            serde_json::from_slice(&std::fs::read(proj.join("rules").join(f)).ok()?).ok()
        })
    };
    let out = proj.join("intake").join(name);
    std::fs::create_dir_all(&out).unwrap();
    std::fs::copy(fx.join("page.html"), out.join("page.html")).unwrap();
    let opts = CheckOptions {
        name: name.to_owned(),
        file: out.join("page.html"),
        out_dir: out.clone(),
        size: [1920, 1080],
        settle_ms: 800,
        http_ports: vec![0],
        cdp_port: 0,
        grid: normalize_grid(rules("grid.json").as_ref()),
        nav: rules("navigation.json"),
        registry: read("tokens.json"),
        time_limit: Duration::from_secs(90),
        memory_limit: 2 << 30,
        executable: None,
    };
    rt().block_on(check(&opts, &mut |_| {})).unwrap();
    let p = proj.display().to_string().replace('\\', "/");
    let norm = |s: String| {
        let s = s.replace(&p, "<PROJECT>");
        let mut out = String::new();
        for line in s.split_inclusive('\n') {
            if line.starts_with(" \"date\": ") {
                out.push_str(" \"date\": \"<DATE>\",\n");
            } else if let Some(rest) = line.strip_prefix("Date ") {
                out.push_str("Date <DATE>.");
                out.push_str(
                    rest.split_once('.')
                        .map_or("", |x| x.1)
                        .split_once('.')
                        .map_or("", |x| x.1),
                );
            } else if line.starts_with("Skeleton written by turboux intake check on ") {
                out.push_str("Skeleton written by turboux intake check on <DATE>. Source");
                out.push_str(line.split_once(". Source").map_or("", |x| x.1));
            } else {
                out.push_str(line);
            }
        }
        out
    };
    let report: Value = serde_json::from_str(&norm(
        std::fs::read_to_string(out.join("report.json")).unwrap(),
    ))
    .unwrap();
    (
        report,
        norm(std::fs::read_to_string(out.join("report.md")).unwrap()),
        norm(std::fs::read_to_string(out.join("spec.md")).unwrap()),
    )
}

#[test]
fn intake_reports_equal_the_reference() {
    if !has_browser() {
        return;
    }
    let _g = serial();
    for name in ["oneshot", "plain"] {
        let (report, md, spec) = intake_case(name);
        let dir = expected().join("intake").join(name);
        let want: Value =
            serde_json::from_slice(&std::fs::read(dir.join("report.json")).unwrap()).unwrap();
        assert_eq!(report, want, "{name} report.json");
        assert_eq!(
            md,
            std::fs::read_to_string(dir.join("report.md"))
                .unwrap()
                .replace("\r\n", "\n"),
            "{name} report.md"
        );
        assert_eq!(
            spec,
            std::fs::read_to_string(dir.join("spec.md"))
                .unwrap()
                .replace("\r\n", "\n"),
            "{name} spec.md"
        );
    }
}

fn hostile(body: &str) -> (Result<Value, CaptureError>, Duration) {
    let tmp = TempDir::new("hostile");
    let file = tmp.0.join("page.html");
    std::fs::write(&file, body).unwrap();
    let opts = CheckOptions {
        name: "hostile".to_owned(),
        file,
        out_dir: tmp.0.join("out"),
        size: [800, 600],
        settle_ms: 100,
        http_ports: vec![0],
        cdp_port: 0,
        grid: None,
        nav: None,
        registry: None,
        time_limit: Duration::from_secs(45),
        memory_limit: 1 << 30,
        executable: None,
    };
    let t0 = Instant::now();
    let r = rt()
        .block_on(check(&opts, &mut |_| {}))
        .map(|r| serde_json::to_value(r.report).unwrap());
    (r, t0.elapsed())
}

#[test]
fn hostile_pages_fail_cleanly_inside_the_time_limit() {
    if !has_browser() {
        return;
    }
    let _g = serial();
    let limit = Duration::from_secs(45 + 20);
    // Endless script loop from the first script: the load never ends.
    let (r, t) = hostile("<!doctype html><title>loop</title><script>for(;;){}</script>");
    eprintln!("endless loop: {:?} in {t:?}", r.as_ref().err());
    assert!(t < limit);
    // Endless DOM growth: memory limit or time limit, never a hang.
    let (r, t) = hostile("<!doctype html><body><script>(function g(){for(var i=0;i<20000;i++){document.body.appendChild(document.createElement('div')).textContent='x'.repeat(100);}setTimeout(g,0);})()</script>");
    eprintln!(
        "DOM growth: {:?} in {t:?}",
        r.as_ref().map(|v| v["page"]["elements"].clone())
    );
    assert!(t < limit);
    // A giant title: refused by the string limit.
    let (r, t) =
        hostile("<!doctype html><body><script>document.title='x'.repeat(5*1024*1024)</script>");
    assert!(matches!(r, Err(CaptureError::Limit(_))), "{r:?}");
    assert!(t < limit);
}

#[test]
fn verify_passes_on_equal_pages_and_fails_on_a_change_then_closes() {
    if !has_browser() {
        return;
    }
    let _g = serial();
    let tmp = TempDir::new("verify");
    let proj = tmp.0.join("p");
    copy_dir(&demo(), &proj);
    std::fs::write(
        proj.join("overrides.json"),
        r##"{ "version": 1, "revision": 3, "records": [
  {"target":{"id":"menu.panel"},"screen":"menu","state":"menu.main","stateKey":"menu","css":{"width":"420px"},"note":"","author":"ann","date":"2026-12-03T10:00:00.000Z","status":"pending","id":"o-210afd47"}
] }
"##,
    )
    .unwrap();
    let page_b = demo().join("source").join("demo.html");
    let html = std::fs::read_to_string(&page_b).unwrap();
    let page_a = tmp.0.join("a.html");
    std::fs::write(
        &page_a,
        html.replacen(
            "</head>",
            "<style>#stage .menu-panel{width:420px !important}</style></head>",
            1,
        ),
    )
    .unwrap();
    let opts = |regression: &str, close: bool| VerifyOptions {
        project_dir: proj.clone(),
        records: vec!["o-210afd47".to_owned()],
        golden: None,
        regression: regression.to_owned(),
        out: Some(tmp.0.join(if close { "out2" } else { "out1" })),
        close,
        http_ports: vec![0],
        cdp_port: 0,
        executable: None,
    };
    // The source does not give what the record asks: A != B, FAIL, nothing closed.
    let fail = rt()
        .block_on(verify(
            &opts("menu.*", true),
            &PageFiles {
                page_b: page_b.clone(),
                page_a: page_a.clone(),
            },
            &CoreRecordSource,
            &mut |l| eprintln!("{l}"),
        ))
        .unwrap();
    assert!(!fail.report.ok);
    assert_eq!(fail.report.affected, ["menu.main"]);
    assert!(fail.closed_revision.is_none());
    assert!(!fail.report.mismatches.is_empty());
    // The edited source gives the record: A = B. The regression part sees the wider panel in the
    // other menu states, so the verify fails there and closes nothing.
    let reg = rt()
        .block_on(verify(
            &opts("menu.*", true),
            &PageFiles {
                page_b: page_a.clone(),
                page_a: page_a.clone(),
            },
            &CoreRecordSource,
            &mut |l| eprintln!("{l}"),
        ))
        .unwrap();
    assert!(reg.report.ab.states == 1 && reg.report.ab.ok == 1);
    assert!(!reg.report.ok && !reg.report.regressions.is_empty());
    assert!(reg.closed_revision.is_none());
    // With no regression state, it passes and --close removes the record (revision + 1).
    let pass = rt()
        .block_on(verify(
            &opts("none", true),
            &PageFiles {
                page_b: page_a.clone(),
                page_a: page_a.clone(),
            },
            &CoreRecordSource,
            &mut |l| eprintln!("{l}"),
        ))
        .unwrap();
    assert!(pass.report.ok);
    assert_eq!(pass.closed_revision, Some(4));
    let doc: Value =
        serde_json::from_slice(&std::fs::read(proj.join("overrides.json")).unwrap()).unwrap();
    assert_eq!(doc["records"].as_array().unwrap().len(), 0);
    let vj: Value =
        serde_json::from_slice(&std::fs::read(pass.out.join("verify.json")).unwrap()).unwrap();
    assert_eq!(vj["records"], json!(["o-210afd47"]));
    assert_eq!(vj["regression"], json!({ "states": 0, "ok": 0 }));
}

#[test]
fn verify_closes_records_when_source_and_records_agree() {
    if !has_browser() {
        return;
    }
    let _g = serial();
    let tmp = TempDir::new("verify2");
    let proj = tmp.0.join("p");
    copy_dir(&demo(), &proj);
    std::fs::write(
        proj.join("overrides.json"),
        r##"{ "version": 1, "revision": 0, "records": [
  {"target":{"id":"menu.panel"},"screen":"menu","state":"menu.main","stateKey":"menu","css":{"width":"410px"},"note":"","author":"ann","date":"2026-12-03T10:00:00.000Z","status":"pending","id":"o-210afd47"}
] }
"##,
    )
    .unwrap();
    let page = demo().join("source").join("demo.html");
    let opts = VerifyOptions {
        project_dir: proj.clone(),
        records: vec!["o-210afd47".to_owned()],
        golden: None,
        regression: "menu.focus.settings".to_owned(),
        out: None,
        close: true,
        http_ports: vec![0],
        cdp_port: 0,
        executable: None,
    };
    let r = rt()
        .block_on(verify(
            &opts,
            &turboux_capture::verify::BuildCrate,
            &CoreRecordSource,
            &mut |l| eprintln!("{l}"),
        ))
        .unwrap();
    let _ = &page;
    assert!(r.report.ok, "{:?}", r.report);
    assert_eq!(r.closed_revision, Some(1));
    assert!(
        r.out.starts_with(proj.join(".turboux").join("verify"))
            || r.out.to_string_lossy().contains(".turboux")
    );
    let doc: Value =
        serde_json::from_slice(&std::fs::read(proj.join("overrides.json")).unwrap()).unwrap();
    assert_eq!(doc["records"].as_array().unwrap().len(), 0);
    assert!(std::fs::read_to_string(proj.join("journal.jsonl"))
        .unwrap()
        .contains("overrides.close"));
}

#[test]
fn build_crate_with_records_equals_the_reference() {
    use turboux_capture::verify::{BuildCrate, Builder};
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let records: Vec<turboux_core::model::records::OverrideRecord> =
        serde_json::from_slice(&std::fs::read(dir.join("verify-records.json")).unwrap()).unwrap();
    let b = std::fs::read(expected().join("verify-page-b.html")).unwrap();
    let a = BuildCrate.with_records(&b, &demo(), &records).unwrap();
    let want = std::fs::read(expected().join("verify-page-a.html")).unwrap();
    assert_eq!(String::from_utf8_lossy(&a), String::from_utf8_lossy(&want));
    assert!(BuildCrate
        .with_records(b"<html></html>", &demo(), &records)
        .is_err());
}

#[test]
fn build_crate_page_b_captures_like_the_golden_set() {
    use turboux_capture::verify::{BuildCrate, Builder};
    if !has_browser() {
        return;
    }
    let _g = serial();
    let tmp = TempDir::new("buildb");
    let page = BuildCrate
        .build_without_records(&demo(), &demo().join("golden"))
        .unwrap();
    std::fs::write(tmp.0.join("index.html"), page).unwrap();
    copy_dir(&demo().join("img"), &tmp.0.join("img"));
    demo_capture(&tmp.0.join("g"), &tmp.0.join("index.html"));
    let r = compare_dirs(
        &demo().join("golden"),
        &tmp.0.join("g"),
        &CompareOptions::default(),
        &mut |_| {},
    )
    .unwrap();
    assert!(r.ok && r.summary.geometry_equal == 16, "{:?}", r.summary);
}
