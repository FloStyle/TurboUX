//! Chrome `DevTools` Protocol connection and pages.
//!
//! One WebSocket to the browser endpoint. Pages talk through flat sessions
//! (`Target.attachToTarget` with `flatten`), so one socket serves every page. Every call has a
//! time limit; a call that times out is removed from the pending table, so a late answer is
//! dropped. When the socket closes, every pending call fails at once.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;
use turboux_core::model::capture::PageError;

use crate::error::{CaptureError, CaptureResult};
use crate::ws::{self, Message, WsWriter};

/// Time limit of a plain CDP call.
pub const CALL_TIMEOUT: Duration = Duration::from_secs(30);
/// Most page errors kept per page between two resets.
pub const MAX_PAGE_ERRORS: usize = 1000;
/// Most request URLs kept per page (the count goes on).
pub const MAX_REQUEST_URLS: usize = 100_000;
/// Largest decoded screenshot accepted, in bytes.
pub const MAX_SCREENSHOT: usize = 48 << 20;

type Reply = oneshot::Sender<CaptureResult<Value>>;

#[derive(Default)]
struct Shared {
    pending: Mutex<HashMap<u64, (String, Reply)>>,
    sessions: Mutex<HashMap<String, Arc<PageState>>>,
    closed: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Shared {
    fn fail_all(&self, why: &str) {
        self.closed.store(true, Ordering::SeqCst);
        let pending: Vec<_> = lock(&self.pending).drain().collect();
        for (_, (_, tx)) in pending {
            let _ = tx.send(Err(CaptureError::Connection(why.to_owned())));
        }
    }
}

/// A `DevTools` connection.
pub struct Connection {
    writer: tokio::sync::Mutex<Option<WsWriter>>,
    next_id: AtomicU64,
    shared: Arc<Shared>,
    reader: Mutex<Option<JoinHandle<()>>>,
}

impl Connection {
    /// A connection with no socket: every call fails. Used before the browser is connected.
    pub(crate) fn detached() -> Self {
        let shared = Arc::new(Shared::default());
        shared.closed.store(true, Ordering::SeqCst);
        Connection {
            writer: tokio::sync::Mutex::new(None),
            next_id: AtomicU64::new(1),
            shared,
            reader: Mutex::new(None),
        }
    }

    /// Connects to a `ws://127.0.0.1:<port>/devtools/browser/<id>` endpoint.
    pub(crate) async fn open(url: &str) -> CaptureResult<Self> {
        let (mut reader, writer) = tokio::time::timeout(Duration::from_secs(10), ws::connect(url))
            .await
            .map_err(|_| CaptureError::Connection("connect timeout".to_owned()))?
            .map_err(CaptureError::Connection)?;
        let shared = Arc::new(Shared::default());
        let task_shared = Arc::clone(&shared);
        let task = tokio::spawn(async move {
            let why = loop {
                match reader.next().await {
                    Ok(Message::Text(t)) => dispatch(&task_shared, &t),
                    Ok(Message::Close) => break "the browser closed the connection".to_owned(),
                    Err(e) => break e,
                }
            };
            task_shared.fail_all(&why);
        });
        Ok(Connection {
            writer: tokio::sync::Mutex::new(Some(writer)),
            next_id: AtomicU64::new(1),
            shared,
            reader: Mutex::new(Some(task)),
        })
    }

    /// Sends one call and waits for its answer, at most `timeout`. Fails with
    /// [`CaptureError::Protocol`] on a browser error, [`CaptureError::Timeout`], or
    /// [`CaptureError::Connection`] when the socket is closed.
    pub async fn send(
        &self,
        method: &str,
        params: Value,
        session: Option<&str>,
        timeout: Duration,
    ) -> CaptureResult<Value> {
        if self.shared.closed.load(Ordering::SeqCst) {
            return Err(CaptureError::Connection("CDP connection closed".to_owned()));
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut msg = json!({ "id": id, "method": method, "params": params });
        if let (Some(s), Some(obj)) = (session, msg.as_object_mut()) {
            obj.insert("sessionId".to_owned(), Value::String(s.to_owned()));
        }
        let text = msg.to_string();
        let (tx, rx) = oneshot::channel();
        lock(&self.shared.pending).insert(id, (method.to_owned(), tx));
        {
            let mut w = self.writer.lock().await;
            let Some(writer) = w.as_mut() else {
                lock(&self.shared.pending).remove(&id);
                return Err(CaptureError::Connection("CDP connection closed".to_owned()));
            };
            if let Err(e) = writer.send_text(&text).await {
                lock(&self.shared.pending).remove(&id);
                return Err(CaptureError::Connection(e));
            }
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err(CaptureError::Connection("CDP connection closed".to_owned())),
            Err(_) => {
                lock(&self.shared.pending).remove(&id);
                Err(CaptureError::Timeout(format!(
                    "{method}: no answer in {} ms",
                    timeout.as_millis()
                )))
            }
        }
    }

    /// Closes the socket and fails every pending call.
    pub(crate) async fn shutdown(&self) {
        if let Some(mut w) = self.writer.lock().await.take() {
            let _ = tokio::time::timeout(Duration::from_secs(1), w.close()).await;
        }
        self.abort();
    }

    /// Stops the reader task (sync; used by drop).
    pub(crate) fn abort(&self) {
        if let Some(t) = lock(&self.reader).take() {
            t.abort();
        }
        self.shared.fail_all("CDP connection closed");
    }

    fn register(&self, session: &str, state: Arc<PageState>) {
        lock(&self.shared.sessions).insert(session.to_owned(), state);
    }

    fn unregister(&self, session: &str) {
        lock(&self.shared.sessions).remove(session);
    }
}

fn dispatch(shared: &Shared, text: &str) {
    let Ok(msg) = serde_json::from_str::<Value>(text) else {
        return;
    };
    if let Some(id) = msg.get("id").and_then(Value::as_u64) {
        let Some((method, tx)) = lock(&shared.pending).remove(&id) else {
            return;
        };
        let r = if let Some(err) = msg.get("error") {
            let mut message = err
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("error")
                .to_owned();
            if let Some(d) = err.get("data").and_then(Value::as_str) {
                message.push_str(&format!(" ({d})"));
            }
            Err(CaptureError::Protocol { method, message })
        } else {
            Ok(msg.get("result").cloned().unwrap_or(Value::Null))
        };
        let _ = tx.send(r);
        return;
    }
    let Some(session) = msg.get("sessionId").and_then(Value::as_str) else {
        return;
    };
    let state = lock(&shared.sessions).get(session).cloned();
    if let (Some(state), Some(method)) = (state, msg.get("method").and_then(Value::as_str)) {
        let params = msg.get("params").unwrap_or(&Value::Null);
        state.on_event(method, params);
    }
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_owned)
}

fn cut(text: &str, n: usize) -> String {
    text.chars().take(n).collect()
}

/// State that the reader task updates from the events of one page.
pub(crate) struct PageState {
    inner: Mutex<PageInner>,
    load: watch::Sender<u64>,
    events: Mutex<Option<mpsc::Sender<(String, Value)>>>,
}

struct PageInner {
    errors: Vec<PageError>,
    inflight: HashMap<String, String>,
    last_net: Instant,
    request_count: u64,
    request_urls: Vec<String>,
}

impl PageState {
    fn new() -> Self {
        PageState {
            inner: Mutex::new(PageInner {
                errors: Vec::new(),
                inflight: HashMap::new(),
                last_net: Instant::now(),
                request_count: 0,
                request_urls: Vec::new(),
            }),
            load: watch::channel(0).0,
            events: Mutex::new(None),
        }
    }

    fn on_event(&self, method: &str, p: &Value) {
        {
            let mut g = lock(&self.inner);
            match method {
                "Runtime.exceptionThrown" => {
                    let d = p.get("exceptionDetails").unwrap_or(&Value::Null);
                    let text = d
                        .get("exception")
                        .and_then(|e| {
                            e.get("description")
                                .and_then(Value::as_str)
                                .map(str::to_owned)
                                .or_else(|| e.get("value").map(value_text))
                        })
                        .or_else(|| s(d, "text"))
                        .unwrap_or_else(|| "exception".to_owned());
                    let text = text.split('\n').take(3).collect::<Vec<_>>().join(" | ");
                    push_error(
                        &mut g,
                        PageError {
                            kind: "exception".to_owned(),
                            source: None,
                            text,
                            url: Some(s(d, "url").unwrap_or_default()),
                            line: d.get("lineNumber").and_then(Value::as_f64),
                        },
                    );
                }
                "Runtime.consoleAPICalled" => {
                    let t = p.get("type").and_then(Value::as_str).unwrap_or("");
                    if t == "error" || t == "assert" {
                        let args = p.get("args").and_then(Value::as_array);
                        let text = args
                            .map(|a| {
                                a.iter()
                                    .map(|x| match x.get("value") {
                                        Some(v) => value_text(v),
                                        None => s(x, "description")
                                            .or_else(|| s(x, "type"))
                                            .unwrap_or_default(),
                                    })
                                    .collect::<Vec<_>>()
                                    .join(" ")
                            })
                            .unwrap_or_default();
                        push_error(
                            &mut g,
                            PageError {
                                kind: "console".to_owned(),
                                source: None,
                                text: cut(&text, 500),
                                url: None,
                                line: None,
                            },
                        );
                    }
                }
                "Log.entryAdded" => {
                    if let Some(e) = p.get("entry") {
                        if e.get("level").and_then(Value::as_str) == Some("error") {
                            let text = e.get("text").map(value_text).unwrap_or_default();
                            push_error(
                                &mut g,
                                PageError {
                                    kind: "log".to_owned(),
                                    source: s(e, "source"),
                                    text: cut(&text, 500),
                                    url: Some(s(e, "url").unwrap_or_default()),
                                    line: None,
                                },
                            );
                        }
                    }
                }
                "Network.requestWillBeSent" => {
                    let url = p
                        .get("request")
                        .and_then(|r| r.get("url"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    g.request_count += 1;
                    if g.request_urls.len() < MAX_REQUEST_URLS {
                        g.request_urls.push(cut(url, 2048));
                    }
                    // Media and streams keep their request open while the element exists: they
                    // never become idle.
                    let t = p.get("type").and_then(Value::as_str).unwrap_or("");
                    if !matches!(t, "Media" | "EventSource" | "WebSocket") {
                        if let Some(id) = s(p, "requestId") {
                            g.inflight.insert(id, cut(url, 300));
                            g.last_net = Instant::now();
                        }
                    }
                }
                "Network.loadingFinished" | "Network.loadingFailed" => {
                    if let Some(id) = p.get("requestId").and_then(Value::as_str) {
                        g.inflight.remove(id);
                    }
                    g.last_net = Instant::now();
                }
                "Page.loadEventFired" => {
                    self.load.send_modify(|n| *n += 1);
                }
                _ => {}
            }
        }
        if let Some(tx) = lock(&self.events).as_ref() {
            // A full queue drops the event: the subscriber is behind, and an unbounded queue
            // would let a hostile page grow the memory of this process.
            let _ = tx.try_send((method.to_owned(), p.clone()));
        }
    }
}

fn push_error(g: &mut PageInner, e: PageError) {
    if g.errors.len() < MAX_PAGE_ERRORS {
        g.errors.push(e);
    }
}

/// `String(value)` of JavaScript for a JSON value from the browser.
fn value_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".to_owned(),
        other => other.to_string(),
    }
}

/// A screenshot clip in CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Clip {
    /// Left.
    pub x: f64,
    /// Top.
    pub y: f64,
    /// Width.
    pub width: f64,
    /// Height.
    pub height: f64,
    /// Scale (1 = CSS pixels).
    pub scale: f64,
}

/// Sends CDP calls in the session of one page. See [`Page::sender`].
#[derive(Clone)]
pub struct PageSender {
    conn: Arc<Connection>,
    session: String,
}

impl PageSender {
    /// Sends one call with a time limit.
    pub async fn send(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> CaptureResult<Value> {
        self.conn
            .send(method, params, Some(&self.session), timeout)
            .await
    }
}

/// One page (tab) of the browser.
pub struct Page {
    conn: Arc<Connection>,
    target_id: String,
    session: String,
    state: Arc<PageState>,
    width: u32,
    height: u32,
}

impl Page {
    pub(crate) async fn create(
        conn: Arc<Connection>,
        width: u32,
        height: u32,
    ) -> CaptureResult<Page> {
        let r = conn
            .send(
                "Target.createTarget",
                json!({ "url": "about:blank" }),
                None,
                CALL_TIMEOUT,
            )
            .await?;
        let target_id = s(&r, "targetId")
            .ok_or_else(|| CaptureError::Invalid("Target.createTarget: no targetId".to_owned()))?;
        let r = conn
            .send(
                "Target.attachToTarget",
                json!({ "targetId": target_id, "flatten": true }),
                None,
                CALL_TIMEOUT,
            )
            .await?;
        let session = s(&r, "sessionId").ok_or_else(|| {
            CaptureError::Invalid("Target.attachToTarget: no sessionId".to_owned())
        })?;
        let state = Arc::new(PageState::new());
        conn.register(&session, Arc::clone(&state));
        let mut page = Page {
            conn,
            target_id,
            session,
            state,
            width,
            height,
        };
        for m in [
            "Page.enable",
            "Runtime.enable",
            "Log.enable",
            "Network.enable",
        ] {
            page.send(m, json!({})).await?;
        }
        page.set_viewport(width, height).await?;
        Ok(page)
    }

    /// Sends a CDP call in the session of this page, with [`CALL_TIMEOUT`].
    pub async fn send(&self, method: &str, params: Value) -> CaptureResult<Value> {
        self.conn
            .send(method, params, Some(&self.session), CALL_TIMEOUT)
            .await
    }

    /// Sends a CDP call with a time limit.
    pub async fn send_with(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> CaptureResult<Value> {
        self.conn
            .send(method, params, Some(&self.session), timeout)
            .await
    }

    /// A cloneable handle that sends calls in the session of this page (for a task that
    /// answers events, such as request interception).
    pub fn sender(&self) -> PageSender {
        PageSender {
            conn: Arc::clone(&self.conn),
            session: self.session.clone(),
        }
    }

    /// The current viewport size.
    pub fn viewport(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    /// Sets the viewport (CSS pixels, scale 1, desktop).
    pub async fn set_viewport(&mut self, width: u32, height: u32) -> CaptureResult<()> {
        self.width = width;
        self.height = height;
        self.send(
            "Emulation.setDeviceMetricsOverride",
            json!({ "width": width, "height": height, "deviceScaleFactor": 1, "mobile": false, "screenWidth": width, "screenHeight": height }),
        )
        .await
        .map(|_| ())
    }

    /// Adds a script that runs before the page scripts on each later navigation.
    pub async fn add_init_script(&self, source: &str) -> CaptureResult<String> {
        let r = self
            .send(
                "Page.addScriptToEvaluateOnNewDocument",
                json!({ "source": source }),
            )
            .await?;
        Ok(s(&r, "identifier").unwrap_or_default())
    }

    /// Navigates, waits for the load event, then polls `ready` (a JavaScript expression) every
    /// 50 ms until it is truthy. Fails on a navigation error or after `timeout`.
    pub async fn goto(
        &self,
        url: &str,
        ready: Option<&str>,
        timeout: Duration,
    ) -> CaptureResult<()> {
        let mut load = self.state.load.subscribe();
        load.borrow_and_update();
        lock(&self.state.inner).inflight.clear();
        let t0 = Instant::now();
        // The load event, not the answer of `Page.navigate`, ends the wait: the browser can send
        // the answer late (or never) when the page starts a navigation of its own at the same
        // time, while the new document loads normally.
        let nav = self.send_with("Page.navigate", json!({ "url": url }), timeout);
        tokio::pin!(nav);
        let mut nav_done = false;
        let deadline = tokio::time::sleep(timeout);
        tokio::pin!(deadline);
        loop {
            tokio::select! {
                r = &mut nav, if !nav_done => {
                    nav_done = true;
                    match r {
                        Ok(v) => {
                            if let Some(e) = s(&v, "errorText") {
                                return Err(CaptureError::Invalid(format!(
                                    "navigate {}: {e}",
                                    cut(url, 200)
                                )));
                            }
                        }
                        Err(CaptureError::Timeout(_)) => {}
                        Err(e) => return Err(e),
                    }
                }
                c = load.changed() => {
                    if c.is_err() {
                        return Err(CaptureError::Connection("page closed".to_owned()));
                    }
                    break;
                }
                () = &mut deadline => {
                    return Err(CaptureError::Timeout(format!(
                        "load timeout ({} ms): {}",
                        timeout.as_millis(),
                        cut(url, 200)
                    )));
                }
            }
        }
        if let Some(ready) = ready {
            let expr = format!("!!({ready})");
            loop {
                let left = timeout
                    .saturating_sub(t0.elapsed())
                    .max(Duration::from_millis(100));
                let v = self
                    .eval(&expr, left.min(Duration::from_secs(15)), true)
                    .await;
                if matches!(v, Ok(Value::Bool(true))) {
                    break;
                }
                if t0.elapsed() > timeout {
                    return Err(CaptureError::Timeout(format!(
                        "ready timeout ({} ms): {}",
                        timeout.as_millis(),
                        cut(ready, 200)
                    )));
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
        Ok(())
    }

    /// Evaluates an expression in the page global scope (script-scoped `let`/`const` are
    /// visible) and awaits a promise. `by_value` false does not copy the result back. On a time
    /// out, the running script is stopped (`Runtime.terminateExecution`), so a page that loops
    /// can still be navigated or closed. Fails with [`CaptureError::PageException`] when the
    /// expression throws.
    pub async fn eval(
        &self,
        expression: &str,
        timeout: Duration,
        by_value: bool,
    ) -> CaptureResult<Value> {
        let r = self
            .send_with(
                "Runtime.evaluate",
                json!({ "expression": expression, "awaitPromise": true, "returnByValue": by_value, "userGesture": true, "allowUnsafeEvalBlockedByCSP": true }),
                timeout,
            )
            .await;
        let r = match r {
            Err(CaptureError::Timeout(_)) => {
                let _ = self
                    .send_with(
                        "Runtime.terminateExecution",
                        json!({}),
                        Duration::from_secs(2),
                    )
                    .await;
                return Err(CaptureError::Timeout(format!(
                    "eval timeout ({} ms): {}",
                    timeout.as_millis(),
                    cut(expression, 120)
                )));
            }
            other => other?,
        };
        if let Some(d) = r.get("exceptionDetails") {
            let text = d
                .get("exception")
                .and_then(|e| s(e, "description").or_else(|| e.get("value").map(value_text)))
                .or_else(|| s(d, "text"))
                .unwrap_or_default();
            return Err(CaptureError::PageException(
                text.split('\n').next().unwrap_or("").to_owned(),
            ));
        }
        if !by_value {
            return Ok(Value::Null);
        }
        Ok(r.get("result")
            .and_then(|x| x.get("value"))
            .cloned()
            .unwrap_or(Value::Null))
    }

    /// Waits until no request is in flight for `idle` (real time). Returns false on timeout.
    pub async fn wait_network_idle(&self, idle: Duration, timeout: Duration) -> bool {
        let t0 = Instant::now();
        loop {
            {
                let g = lock(&self.state.inner);
                if g.inflight.is_empty() && g.last_net.elapsed() >= idle {
                    return true;
                }
            }
            if t0.elapsed() > timeout {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }

    /// The URLs still in flight.
    pub fn inflight(&self) -> Vec<String> {
        lock(&self.state.inner).inflight.values().cloned().collect()
    }

    /// The page errors since the last [`Page::clear_errors`].
    pub fn errors(&self) -> Vec<PageError> {
        lock(&self.state.inner).errors.clone()
    }

    /// Forgets the page errors.
    pub fn clear_errors(&self) {
        lock(&self.state.inner).errors.clear();
    }

    /// Adds an error to the page list (a failed load seen by the caller).
    pub fn push_error(&self, e: PageError) {
        push_error(&mut lock(&self.state.inner), e);
    }

    /// Count of requests since the page opened, and the first [`MAX_REQUEST_URLS`] URLs.
    pub fn requests(&self) -> (u64, Vec<String>) {
        let g = lock(&self.state.inner);
        (g.request_count, g.request_urls.clone())
    }

    /// Every later event of this page, on a bounded queue (events are dropped when it is full).
    pub fn subscribe(&self, capacity: usize) -> mpsc::Receiver<(String, Value)> {
        let (tx, rx) = mpsc::channel(capacity.max(1));
        *lock(&self.state.events) = Some(tx);
        rx
    }

    /// A PNG screenshot of the viewport or of a clip. Fails above [`MAX_SCREENSHOT`] bytes.
    pub async fn screenshot(&self, clip: Option<Clip>) -> CaptureResult<Vec<u8>> {
        let mut params =
            json!({ "format": "png", "fromSurface": true, "captureBeyondViewport": false });
        if let (Some(c), Some(obj)) = (clip, params.as_object_mut()) {
            obj.insert(
                "clip".to_owned(),
                json!({ "x": c.x, "y": c.y, "width": c.width, "height": c.height, "scale": c.scale }),
            );
        }
        let r = self
            .send_with("Page.captureScreenshot", params, Duration::from_secs(60))
            .await?;
        let data = r.get("data").and_then(Value::as_str).unwrap_or("");
        if data.len() / 4 * 3 > MAX_SCREENSHOT {
            return Err(CaptureError::Limit(format!(
                "screenshot larger than {} MB",
                MAX_SCREENSHOT >> 20
            )));
        }
        base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|e| CaptureError::Invalid(format!("screenshot data: {e}")))
    }

    /// Presses and releases a key (names of `KeyboardEvent.key`, plus `Space`).
    pub async fn press(&self, name: &str) -> CaptureResult<()> {
        let k = key_info(name);
        let mut down = json!({
            "type": if k.text.is_some() { "keyDown" } else { "rawKeyDown" },
            "key": k.key, "code": k.code,
            "windowsVirtualKeyCode": k.key_code, "nativeVirtualKeyCode": k.key_code,
        });
        if let (Some(t), Some(obj)) = (&k.text, down.as_object_mut()) {
            obj.insert("text".to_owned(), Value::String(t.clone()));
            obj.insert("unmodifiedText".to_owned(), Value::String(t.clone()));
        }
        self.send("Input.dispatchKeyEvent", down).await?;
        self.send(
            "Input.dispatchKeyEvent",
            json!({ "type": "keyUp", "key": k.key, "code": k.code, "windowsVirtualKeyCode": k.key_code, "nativeVirtualKeyCode": k.key_code }),
        )
        .await?;
        Ok(())
    }

    /// A left click at a viewport point.
    pub async fn click(&self, x: f64, y: f64) -> CaptureResult<()> {
        self.send(
            "Input.dispatchMouseEvent",
            json!({ "type": "mouseMoved", "x": x, "y": y }),
        )
        .await?;
        for t in ["mousePressed", "mouseReleased"] {
            self.send(
                "Input.dispatchMouseEvent",
                json!({ "type": t, "x": x, "y": y, "button": "left", "clickCount": 1 }),
            )
            .await?;
        }
        Ok(())
    }

    /// Closes the tab. Never fails.
    pub async fn close(self) {
        self.conn.unregister(&self.session);
        let _ = self
            .conn
            .send(
                "Target.closeTarget",
                json!({ "targetId": self.target_id }),
                None,
                Duration::from_secs(5),
            )
            .await;
    }
}

/// CDP key fields of a key name (`keyInfo` of the reference).
#[derive(Debug, PartialEq)]
pub(crate) struct KeyInfo {
    pub key: String,
    pub code: String,
    pub key_code: u32,
    pub text: Option<String>,
}

pub(crate) fn key_info(name: &str) -> KeyInfo {
    let named: Option<(&str, &str, u32, Option<&str>)> = match name {
        "Enter" => Some(("Enter", "Enter", 13, Some("\r"))),
        "Escape" => Some(("Escape", "Escape", 27, None)),
        "Backspace" => Some(("Backspace", "Backspace", 8, None)),
        "Tab" => Some(("Tab", "Tab", 9, None)),
        " " | "Space" => Some((" ", "Space", 32, Some(" "))),
        "ArrowUp" => Some(("ArrowUp", "ArrowUp", 38, None)),
        "ArrowDown" => Some(("ArrowDown", "ArrowDown", 40, None)),
        "ArrowLeft" => Some(("ArrowLeft", "ArrowLeft", 37, None)),
        "ArrowRight" => Some(("ArrowRight", "ArrowRight", 39, None)),
        "PageUp" => Some(("PageUp", "PageUp", 33, None)),
        "PageDown" => Some(("PageDown", "PageDown", 34, None)),
        "Delete" => Some(("Delete", "Delete", 46, None)),
        "Control" => Some(("Control", "ControlLeft", 17, None)),
        _ => None,
    };
    if let Some((key, code, key_code, text)) = named {
        return KeyInfo {
            key: key.to_owned(),
            code: code.to_owned(),
            key_code,
            text: text.map(str::to_owned),
        };
    }
    let mut chars = name.chars();
    if let (Some(c), None) = (chars.next(), chars.next()) {
        if c.len_utf16() == 1 {
            let up: String = c.to_uppercase().collect();
            let code = if up.len() == 1 && up.chars().all(|u| u.is_ascii_uppercase()) {
                format!("Key{up}")
            } else if c.is_ascii_digit() {
                format!("Digit{c}")
            } else {
                String::new()
            };
            let key_code = up.encode_utf16().next().map_or(0, u32::from);
            return KeyInfo {
                key: name.to_owned(),
                code,
                key_code,
                text: Some(name.to_owned()),
            };
        }
    }
    KeyInfo {
        key: name.to_owned(),
        code: name.to_owned(),
        key_code: 0,
        text: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_names_map_like_the_reference() {
        let k = key_info("ArrowDown");
        assert_eq!(
            (k.code.as_str(), k.key_code, k.text),
            ("ArrowDown", 40, None)
        );
        let k = key_info("e");
        assert_eq!(
            (k.code.as_str(), k.key_code, k.text.as_deref()),
            ("KeyE", 69, Some("e"))
        );
        let k = key_info("7");
        assert_eq!((k.code.as_str(), k.key_code), ("Digit7", 55));
        let k = key_info("Space");
        assert_eq!((k.key.as_str(), k.code.as_str()), (" ", "Space"));
        let k = key_info("F5");
        assert_eq!((k.code.as_str(), k.key_code), ("F5", 0));
    }
}
