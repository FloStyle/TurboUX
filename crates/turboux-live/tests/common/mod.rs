//! Test harness: a copy of the generic fixture project of `turboux-core`, the live router on a
//! free port, and a small HTTP/1.1 client (no client dependency).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic,
    dead_code
)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use turboux_live::jobs::{BoxFuture, LogSink, ToolRunner};
use turboux_live::{HostPolicy, IdentityProvider, LiveConfig, LiveState, LocalKey};

static N: AtomicU64 = AtomicU64::new(0);

/// A fresh copy of `crates/turboux-core/tests/fixtures/mini`.
pub fn fixture() -> PathBuf {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../turboux-core/tests/fixtures/mini");
    let n = N.fetch_add(1, Ordering::Relaxed);
    let dst = std::env::temp_dir().join(format!("turboux-live-test-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dst);
    copy(&src, &dst);
    dst
}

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

/// A runner that records the commands and answers with a fixed exit code after a delay.
#[derive(Debug)]
pub struct FakeRunner {
    pub code: i32,
    pub delay: Duration,
    pub calls: std::sync::Mutex<Vec<Vec<String>>>,
}

impl ToolRunner for FakeRunner {
    fn run<'a>(
        &'a self,
        args: &'a [String],
        log: LogSink,
        mut cancel: tokio::sync::watch::Receiver<bool>,
    ) -> BoxFuture<'a, i32> {
        Box::pin(async move {
            self.calls.lock().unwrap().push(args.to_vec());
            log.line(&format!(
                "fake {}",
                args.first().cloned().unwrap_or_default()
            ));
            tokio::select! {
                () = tokio::time::sleep(self.delay) => self.code,
                _ = cancel.wait_for(|v| *v) => -1,
            }
        })
    }
}

pub struct Server {
    pub origin: String,
    pub addr: std::net::SocketAddr,
    pub key: String,
    pub state: LiveState,
    pub dir: PathBuf,
    pub runner: Option<Arc<FakeRunner>>,
    stop: tokio::sync::watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}

impl Server {
    pub async fn stop(self) {
        let _ = self.stop.send(true);
        let _ = self.task.await;
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Starts the live router on a free port with a local key, the Host guard of the origin, and
/// an optional fake runner.
pub async fn start(runner: Option<Arc<FakeRunner>>) -> Server {
    start_with(fixture(), runner, None).await
}

pub async fn start_with(
    dir: PathBuf,
    runner: Option<Arc<FakeRunner>>,
    identity: Option<Arc<dyn IdentityProvider>>,
) -> Server {
    let key = Arc::new(LocalKey::generate());
    let identity = identity.unwrap_or_else(|| key.clone() as Arc<dyn IdentityProvider>);
    let state = LiveState::new(LiveConfig {
        projects: vec![dir.clone()],
        identity,
        runner: runner.clone().map(|r| r as Arc<dyn ToolRunner>),
        canvas_store: None,
        tool_root: None,
        limits: turboux_live::Limits::default(),
    })
    .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let origin = format!("http://{addr}");
    let policy = Arc::new(HostPolicy::for_origin(&origin));
    let app = turboux_live::router(state.clone()).layer(axum::middleware::from_fn_with_state(
        policy,
        turboux_live::security::host_origin_guard,
    ));
    let (stop, mut rx) = tokio::sync::watch::channel(false);
    let st2 = state.clone();
    let task = tokio::spawn(async move {
        let signal = async move {
            let _ = rx.wait_for(|v| *v).await;
            st2.shutdown(Duration::from_secs(5)).await;
        };
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(signal)
            .await;
    });
    Server {
        origin,
        addr,
        key: key.key().to_owned(),
        state,
        dir,
        runner,
        stop,
        task,
    }
}

#[derive(Debug)]
pub struct Reply {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Reply {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
    pub fn json(&self) -> serde_json::Value {
        serde_json::from_slice(&self.body).unwrap_or(serde_json::Value::Null)
    }
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

/// One request (`Connection: close`). `headers` are added after Host.
pub async fn request(
    s: &Server,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &[u8],
) -> Reply {
    request_host(s, method, path, &s.addr.to_string(), headers, body).await
}

pub async fn request_host(
    s: &Server,
    method: &str,
    path: &str,
    host: &str,
    headers: &[(&str, &str)],
    body: &[u8],
) -> Reply {
    let mut stream = tokio::net::TcpStream::connect(s.addr).await.unwrap();
    let mut head = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nContent-Length: {}\r\n",
        body.len()
    );
    for (k, v) in headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).await.unwrap();
    // A refused upload may close before the whole body is sent: a write error is fine then.
    let _ = stream.write_all(body).await;
    let mut raw = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(30), stream.read_to_end(&mut raw)).await;
    parse(&raw)
}

pub fn parse(raw: &[u8]) -> Reply {
    let end = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .expect("no header end");
    let head = String::from_utf8_lossy(&raw[..end]).into_owned();
    let mut lines = head.split("\r\n");
    let status: u16 = lines
        .next()
        .unwrap()
        .split(' ')
        .nth(1)
        .unwrap()
        .parse()
        .unwrap();
    let headers: Vec<(String, String)> = lines
        .filter_map(|l| {
            l.split_once(": ")
                .map(|(a, b)| (a.to_owned(), b.to_owned()))
        })
        .collect();
    let mut body = raw[end + 4..].to_vec();
    let chunked = headers
        .iter()
        .any(|(k, v)| k.eq_ignore_ascii_case("transfer-encoding") && v.contains("chunked"));
    if chunked {
        let mut out = Vec::new();
        let mut rest = &body[..];
        while let Some(i) = rest.windows(2).position(|w| w == b"\r\n") {
            let size =
                usize::from_str_radix(String::from_utf8_lossy(&rest[..i]).trim(), 16).unwrap_or(0);
            if size == 0 {
                break;
            }
            out.extend_from_slice(&rest[i + 2..i + 2 + size]);
            rest = &rest[i + 2 + size + 2..];
        }
        body = out;
    }
    Reply {
        status,
        headers,
        body,
    }
}

pub async fn get(s: &Server, path: &str) -> Reply {
    request(s, "GET", path, &[("X-TurboUX-Key", &s.key)], b"").await
}

pub async fn post(s: &Server, path: &str, body: &serde_json::Value) -> Reply {
    request(
        s,
        "POST",
        path,
        &[
            ("X-TurboUX-Key", &s.key),
            ("Content-Type", "application/json"),
        ],
        body.to_string().as_bytes(),
    )
    .await
}

pub fn journal(dir: &Path) -> Vec<serde_json::Value> {
    std::fs::read_to_string(dir.join("journal.jsonl"))
        .unwrap_or_default()
        .lines()
        .filter(|l| !l.is_empty())
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

/// A small PNG (RGBA).
pub fn png(w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut wr = enc.write_header().unwrap();
        wr.write_image_data(&vec![120u8; (w * h * 4) as usize])
            .unwrap();
    }
    out
}
