//! Find, start and stop the headless browser (Edge, Chrome or Chromium).
//!
//! One browser process per [`launch`], with its own temporary profile folder. The browser is
//! stopped by its process handle only (a job object on Windows, a process group on Linux),
//! never by image name: the user's own browser uses the same executable.[`Browser::close`] is the normal stop; `Drop`
//! stops and cleans up too, so an error or a panic in the caller leaves no process and no folder.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc as std_mpsc, Arc};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::cdp::{Connection, Page};
use crate::error::{CaptureError, CaptureResult};
use crate::proc_guard::{self, Guard};

/// Browser executables tried on Windows, in order (the reference list).
pub const WINDOWS_BROWSERS: [&str; 2] = [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
];

/// Executable names searched in `PATH` on other systems, in order.
pub const PATH_BROWSERS: [&str; 6] = [
    "chromium",
    "chromium-browser",
    "google-chrome",
    "google-chrome-stable",
    "microsoft-edge",
    "microsoft-edge-stable",
];

/// Environment variable that names the browser executable.
pub const BROWSER_ENV: &str = "TURBOUX_BROWSER";

/// Flags of every launch, as in the reference (`cdp.mjs`). Why each one:
/// - `--use-angle=swiftshader` + `--enable-unsafe-swiftshader`: software WebGL, so canvases have
///   ink in headless mode and give the same pixels on each run (a real GPU driver can change
///   pixels between runs and machines). `--disable-gpu` is NOT used: it can turn WebGL off.
/// - `--disable-gpu-rasterization`: page content is rastered by the CPU. With GPU (`SwiftShader`)
///   raster, gradients, blurs and scaled images came out in one of two versions (+-1 per
///   channel) from run to run; CPU raster gave equal bytes.
/// - `--force-device-scale-factor=1`, `--font-render-hinting=none`, `--disable-lcd-text`: text
///   pixels do not depend on the display settings.
/// - background throttling flags: a hidden headless tab must not slow its timers.
/// - `--mute-audio`, `--autoplay-policy`: media can start with no sound and no prompt.
/// - first run, sync, extensions, component update, background networking: off, so the browser
///   is a clean, quiet instance with nothing of the user profile.
pub const DEFAULT_FLAGS: [&str; 24] = [
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-sync",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,msEdgeSidebarV2,msImplicitSignin,EdgeCollections",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
    "--disable-gpu-rasterization",
    "--force-device-scale-factor=1",
    "--font-render-hinting=none",
    "--disable-lcd-text",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--disable-hang-monitor",
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
    "--hide-crash-restore-bubble",
    "--password-store=basic",
    // Two flags that the reference does not set: no crash report upload, no field trials from
    // the network. They do not change pixels (checked against the golden set).
    "--disable-breakpad",
    "--disable-field-trial-config",
];

/// Extra flags for an UNTRUSTED page (intake): every request that is not to loopback goes to a
/// dead proxy, every host name fails to resolve, and WebRTC cannot use a direct UDP route. The
/// CDP request interception and the CSP header of the page server block requests too; these
/// flags also cover what they cannot see (WebSocket, WebRTC, prefetch).
pub const OFFLINE_FLAGS: [&str; 4] = [
    "--proxy-server=http://127.0.0.1:9",
    "--proxy-bypass-list=127.0.0.1",
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
];

/// Options of [`launch`].
#[derive(Clone, Debug)]
pub struct LaunchOptions {
    /// Window width.
    pub width: u32,
    /// Window height.
    pub height: u32,
    /// Headless (`--headless=new`). False opens a window (debug only).
    pub headless: bool,
    /// `DevTools` port; 0 lets the OS choose a free port (preferred).
    pub port: u16,
    /// Browser executable; `None` = [`find_browser`].
    pub executable: Option<PathBuf>,
    /// Flags added after [`DEFAULT_FLAGS`].
    pub extra_args: Vec<String>,
    /// Time limit for the start (endpoint printed).
    pub timeout: Duration,
    /// Memory limit of the whole browser process tree, in bytes (Windows job object).
    pub memory_limit: Option<u64>,
}

impl Default for LaunchOptions {
    fn default() -> Self {
        LaunchOptions {
            width: 1920,
            height: 1080,
            headless: true,
            port: 0,
            executable: None,
            extra_args: Vec::new(),
            timeout: Duration::from_secs(20),
            memory_limit: None,
        }
    }
}

/// The browser executable: `explicit`, else [`BROWSER_ENV`], else the first installed browser
/// of the platform list. Fails with [`CaptureError::NoBrowser`].
pub fn find_browser(explicit: Option<&Path>) -> CaptureResult<PathBuf> {
    if let Some(p) = explicit {
        return if p.is_file() {
            Ok(p.to_path_buf())
        } else {
            Err(CaptureError::NoBrowser(format!(
                "browser not found: {}",
                p.display()
            )))
        };
    }
    if let Some(v) = std::env::var_os(BROWSER_ENV) {
        let p = PathBuf::from(v);
        if p.is_file() {
            return Ok(p);
        }
        return Err(CaptureError::NoBrowser(format!(
            "{BROWSER_ENV} names a file that does not exist: {}",
            p.display()
        )));
    }
    if cfg!(windows) {
        for b in WINDOWS_BROWSERS {
            let p = PathBuf::from(b);
            if p.is_file() {
                return Ok(p);
            }
        }
    } else if let Some(path) = std::env::var_os("PATH") {
        for name in PATH_BROWSERS {
            for dir in std::env::split_paths(&path) {
                let p = dir.join(name);
                if p.is_file() {
                    return Ok(p);
                }
            }
        }
    }
    Err(CaptureError::NoBrowser(
        "no browser found (Edge or Chrome; on Linux chromium or google-chrome in PATH; or set TURBOUX_BROWSER)".to_owned(),
    ))
}

/// A running browser. Create with [`launch`]; stop with [`Browser::close`] (or drop it).
pub struct Browser {
    conn: Arc<Connection>,
    child: Option<Child>,
    guard: Option<Guard>,
    keeper: Option<std_mpsc::Sender<()>>,
    profile: PathBuf,
    pid: u32,
    executable: PathBuf,
    args: Vec<String>,
    width: u32,
    height: u32,
}

static PROFILE_COUNTER: AtomicU32 = AtomicU32::new(0);

fn new_profile_dir() -> CaptureResult<PathBuf> {
    let base = std::env::temp_dir();
    for _ in 0..16 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.subsec_nanos());
        let n = PROFILE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = base.join(format!(
            "turboux-browser-{}-{n}-{nanos:08x}",
            std::process::id()
        ));
        match std::fs::create_dir(&dir) {
            Ok(()) => return Ok(dir),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(CaptureError::io("create profile folder", &dir, e)),
        }
    }
    Err(CaptureError::Launch(
        "cannot create a new profile folder".to_owned(),
    ))
}

/// Removes a profile folder; the browser keeps files locked for a short time after its exit.
fn remove_profile(dir: &Path) {
    for _ in 0..25 {
        match std::fs::remove_dir_all(dir) {
            Ok(()) => return,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
            Err(_) => std::thread::sleep(Duration::from_millis(200)),
        }
    }
}

/// Starts a browser and connects to it. The profile folder is new and removed again on close;
/// on any failure the child is stopped and the folder removed before the error returns.
pub async fn launch(opts: &LaunchOptions) -> CaptureResult<Browser> {
    let exe = find_browser(opts.executable.as_deref())?;
    let profile = new_profile_dir()?;
    let mut args: Vec<String> = Vec::with_capacity(DEFAULT_FLAGS.len() + 8);
    if opts.headless {
        args.push("--headless=new".to_owned());
    }
    args.push(format!("--remote-debugging-port={}", opts.port));
    args.push(format!("--user-data-dir={}", profile.display()));
    args.push(format!("--window-size={},{}", opts.width, opts.height));
    args.extend(DEFAULT_FLAGS.iter().map(|s| (*s).to_owned()));
    args.extend(opts.extra_args.iter().cloned());
    args.push("about:blank".to_owned());

    let mut cmd = Command::new(&exe);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    proc_guard::prepare(&mut cmd);

    // The child is spawned from a keeper thread that lives until the browser is stopped: on
    // Linux the parent-death signal is tied to the spawning thread, not to the process.
    let (tx_child, rx_child) = std_mpsc::channel::<std::io::Result<Child>>();
    let (tx_stop, rx_stop) = std_mpsc::channel::<()>();
    std::thread::Builder::new()
        .name("turboux-browser-keeper".to_owned())
        .spawn(move || {
            let _ = tx_child.send(cmd.spawn());
            let _ = rx_stop.recv();
        })
        .map_err(|e| CaptureError::Launch(format!("keeper thread: {e}")))?;
    let mut child = match rx_child.recv() {
        Ok(Ok(c)) => c,
        Ok(Err(e)) => {
            remove_profile(&profile);
            return Err(CaptureError::Launch(format!("{}: {e}", exe.display())));
        }
        Err(_) => {
            remove_profile(&profile);
            return Err(CaptureError::Launch("keeper thread stopped".to_owned()));
        }
    };
    let pid = child.id();
    let guard = match Guard::attach(&child, opts.memory_limit) {
        Ok(g) => Some(g),
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            remove_profile(&profile);
            return Err(CaptureError::Launch(e));
        }
    };
    let mut browser = Browser {
        conn: Arc::new(Connection::detached()),
        child: Some(child),
        guard,
        keeper: Some(tx_stop),
        profile,
        pid,
        executable: exe,
        args,
        width: opts.width,
        height: opts.height,
    };
    // From here, an early return drops `browser`, which stops the tree and removes the folder.
    let stderr = browser
        .child
        .as_mut()
        .and_then(|c| c.stderr.take())
        .ok_or_else(|| CaptureError::Launch("no stderr pipe".to_owned()))?;
    let endpoint = wait_for_endpoint(stderr, opts.timeout).await?;
    let conn = Connection::open(&endpoint).await?;
    browser.conn = Arc::new(conn);
    Ok(browser)
}

/// Reads "`DevTools` listening on ws://..." from stderr, then keeps draining stderr so the
/// browser never blocks on a full pipe.
async fn wait_for_endpoint(
    mut stderr: std::process::ChildStderr,
    timeout: Duration,
) -> CaptureResult<String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
    std::thread::Builder::new()
        .name("turboux-browser-stderr".to_owned())
        .spawn(move || {
            let mut tail = String::new();
            let mut buf = [0u8; 4096];
            let mut tx = Some(tx);
            loop {
                match stderr.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if tx.is_none() {
                            continue;
                        }
                        tail.push_str(&String::from_utf8_lossy(buf.get(..n).unwrap_or(&[])));
                        if let Some(i) = tail.find("DevTools listening on ws://") {
                            let rest = tail.get(i + 22..).unwrap_or("");
                            if let Some(end) = rest.find(char::is_whitespace) {
                                let url = rest.get(..end).unwrap_or("").to_owned();
                                if let Some(t) = tx.take() {
                                    let _ = t.send(Ok(url));
                                }
                                tail.clear();
                            }
                        } else if tail.len() > 8000 {
                            let cut = tail.len() - 4000;
                            let cut = (cut..tail.len())
                                .find(|i| tail.is_char_boundary(*i))
                                .unwrap_or(0);
                            tail.drain(..cut);
                        }
                    }
                }
            }
            if let Some(t) = tx.take() {
                let start = tail.len().saturating_sub(2000);
                let start = (start..=tail.len())
                    .find(|i| tail.is_char_boundary(*i))
                    .unwrap_or(0);
                let _ = t.send(Err(format!(
                    "browser exited early:\n{}",
                    tail.get(start..).unwrap_or("")
                )));
            }
        })
        .map_err(|e| CaptureError::Launch(format!("stderr thread: {e}")))?;
    match tokio::time::timeout(timeout, rx).await {
        Ok(Ok(Ok(url))) => Ok(url),
        Ok(Ok(Err(e))) => Err(CaptureError::Launch(e)),
        Ok(Err(_)) => Err(CaptureError::Launch("stderr reader stopped".to_owned())),
        Err(_) => Err(CaptureError::Launch(format!(
            "browser did not print its DevTools endpoint in {} ms",
            timeout.as_millis()
        ))),
    }
}

impl Browser {
    /// Process ID of the browser (for logs; never used to stop it).
    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// The executable.
    pub fn executable(&self) -> &Path {
        &self.executable
    }

    /// The command line flags (the profile folder and the port included).
    pub fn args(&self) -> &[String] {
        &self.args
    }

    /// The temporary profile folder (removed on close).
    pub fn profile_dir(&self) -> &Path {
        &self.profile
    }

    /// The flags that a golden index records: every `--` flag except the profile and the port.
    pub fn recorded_flags(&self) -> Vec<String> {
        self.args
            .iter()
            .filter(|a| {
                a.starts_with("--")
                    && !a.starts_with("--user-data-dir")
                    && !a.starts_with("--remote-debugging-port")
            })
            .cloned()
            .collect()
    }

    /// `Browser.getVersion` (product string in `product`).
    pub async fn version(&self) -> CaptureResult<Value> {
        self.conn
            .send(
                "Browser.getVersion",
                json!({}),
                None,
                Duration::from_secs(10),
            )
            .await
    }

    /// The `DevTools` connection (for raw CDP calls).
    pub fn connection(&self) -> &Arc<Connection> {
        &self.conn
    }

    /// Opens a new page (tab) with the window size of the launch, or `size` when given.
    pub async fn new_page(&self, size: Option<(u32, u32)>) -> CaptureResult<Page> {
        let (w, h) = size.unwrap_or((self.width, self.height));
        Page::create(Arc::clone(&self.conn), w, h).await
    }

    /// Stops the browser: `Browser.close`, a wait of up to 5 s, then the process tree is
    /// stopped by its handle; the profile folder is removed. Never fails.
    pub async fn close(mut self) {
        let _ = self
            .conn
            .send("Browser.close", json!({}), None, Duration::from_secs(3))
            .await;
        let t0 = Instant::now();
        while t0.elapsed() < Duration::from_secs(5) {
            let exited = match self.child.as_mut().map(Child::try_wait) {
                Some(Ok(Some(_)) | Err(_)) | None => true,
                Some(Ok(None)) => false,
            };
            if exited {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        self.conn.shutdown().await;
        // Stopping the tree and removing the folder block (process wait, retries on a locked
        // folder): run them off the async threads.
        let _ = tokio::task::spawn_blocking(move || drop(self)).await;
    }

    /// Stops the process tree at once, with no `Browser.close` (a page that loops or grows
    /// with no end may not answer), then removes the profile folder. Never fails.
    pub async fn kill(self) {
        self.conn.abort();
        let _ = tokio::task::spawn_blocking(move || drop(self)).await;
    }

    /// Stops the tree now and removes the profile (sync; used by close and drop).
    fn stop_now(&mut self) {
        if let Some(g) = &self.guard {
            g.kill_tree();
        }
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        self.guard = None;
        self.keeper = None;
        remove_profile(&self.profile);
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        self.conn.abort();
        if self.child.is_some() || self.profile.exists() {
            self.stop_now();
        }
    }
}
