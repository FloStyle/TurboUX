//! Local HTTP server on loopback for a build folder or for pages held in memory.
//!
//! Two uses of the reference in one server:
//! - `static-server.mjs`: a folder, `index.html` for a folder, Range requests (browsers seek
//!   media with them), no cache (a reload must show the files on disk);
//! - `page-server.mjs`: pages from memory (`/index.html`), plus the asset folders of a project
//!   only (`allow`), and for an untrusted page a CSP header that blocks every other origin.
//!
//! Every path from a request goes through [`ProjectPath`] and [`FolderStore::resolve`]: no
//! `..`, no absolute path, no link out of the folder. A refused path is 403. Only `GET` and
//! `HEAD`. A request head is at most 16 KB and must arrive in 10 s; an idle connection closes
//! after 5 s.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::JoinHandle;
use turboux_core::storage::path::ProjectPath;
use turboux_core::storage::FolderStore;

use crate::error::{CaptureError, CaptureResult};

/// Content types by file extension (the reference table).
pub fn mime(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "ogg" => "video/ogg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "txt" | "md" => "text/plain; charset=utf-8",
        "map" => "application/json",
        _ => "application/octet-stream",
    }
}

/// What a server serves.
#[derive(Clone, Default)]
pub struct ServeConfig {
    /// Folder for every path that is not a page (none = pages only).
    pub root: Option<PathBuf>,
    /// Pages from memory by URL path (`/index.html`); `/` is `/index.html`.
    pub pages: HashMap<String, Arc<Vec<u8>>>,
    /// First path segments that may be read from `root` (`None` = any).
    pub allow: Option<Vec<String>>,
    /// Add `Content-Security-Policy: default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'`.
    pub block_external: bool,
}

/// A running server. Dropping it stops it.
pub struct Server {
    url: String,
    port: u16,
    stop: watch::Sender<bool>,
    task: Option<JoinHandle<()>>,
}

impl Server {
    /// Base URL with a final slash (`http://127.0.0.1:<port>/`).
    pub fn url(&self) -> &str {
        &self.url
    }

    /// The port.
    pub fn port(&self) -> u16 {
        self.port
    }

    /// Stops the server and every open connection.
    pub async fn close(mut self) {
        let _ = self.stop.send(true);
        if let Some(t) = self.task.take() {
            t.abort();
            let _ = t.await;
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
        if let Some(t) = self.task.take() {
            t.abort();
        }
    }
}

/// Starts a server on `127.0.0.1`, on the first port of `ports` that is free (0 = any free
/// port, chosen by the OS). Fails when no port is free or the root folder does not exist.
pub async fn serve(cfg: ServeConfig, ports: &[u16]) -> CaptureResult<Server> {
    let store = match &cfg.root {
        Some(r) => Some(FolderStore::open(r)?),
        None => None,
    };
    let ports: Vec<u16> = if ports.is_empty() {
        vec![0]
    } else {
        ports.to_vec()
    };
    let mut last = String::new();
    let mut bound = None;
    for p in &ports {
        match TcpListener::bind(("127.0.0.1", *p)).await {
            Ok(l) => {
                bound = Some(l);
                break;
            }
            Err(e) => last = e.to_string(),
        }
    }
    let listener = bound.ok_or_else(|| {
        CaptureError::Invalid(format!(
            "no free http port in {}: {last}",
            ports
                .iter()
                .map(u16::to_string)
                .collect::<Vec<_>>()
                .join(",")
        ))
    })?;
    let port = listener
        .local_addr()
        .map_err(|e| CaptureError::Invalid(format!("server address: {e}")))?
        .port();
    let (stop, stop_rx) = watch::channel(false);
    let ctx = Arc::new(Ctx { cfg, store });
    let task = tokio::spawn(async move {
        let mut conns: Vec<JoinHandle<()>> = Vec::new();
        let mut stop_rx = stop_rx;
        loop {
            tokio::select! {
                _ = stop_rx.changed() => break,
                acc = listener.accept() => {
                    if let Ok((sock, _)) = acc {
                        conns.retain(|c| !c.is_finished());
                        let ctx = Arc::clone(&ctx);
                        conns.push(tokio::spawn(async move { let _ = handle(ctx, sock).await; }));
                    }
                }
            }
        }
        for c in conns {
            c.abort();
        }
    });
    Ok(Server {
        url: format!("http://127.0.0.1:{port}/"),
        port,
        stop,
        task: Some(task),
    })
}

struct Ctx {
    cfg: ServeConfig,
    store: Option<FolderStore>,
}

struct Request {
    method: String,
    path: String,
    range: Option<String>,
    keep_alive: bool,
}

async fn read_head(r: &mut BufReader<tokio::net::tcp::ReadHalf<'_>>) -> Option<Request> {
    let mut head = Vec::with_capacity(512);
    loop {
        let b = r.read_u8().await.ok()?;
        head.push(b);
        if head.ends_with(b"\r\n\r\n") {
            break;
        }
        if head.len() > 16 * 1024 {
            return None;
        }
    }
    let text = String::from_utf8_lossy(&head);
    let mut lines = text.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let method = first.next()?.to_owned();
    let target = first.next()?.to_owned();
    let version = first.next().unwrap_or("HTTP/1.0");
    let mut range = None;
    let mut keep_alive = version == "HTTP/1.1";
    for l in lines {
        if let Some((k, v)) = l.split_once(':') {
            let k = k.trim().to_ascii_lowercase();
            let v = v.trim();
            if k == "range" {
                range = Some(v.to_owned());
            } else if k == "connection" {
                keep_alive = !v.eq_ignore_ascii_case("close");
            }
        }
    }
    Some(Request {
        method,
        path: target,
        range,
        keep_alive,
    })
}

async fn handle(ctx: Arc<Ctx>, mut sock: TcpStream) -> std::io::Result<()> {
    let (r, mut w) = sock.split();
    let mut r = BufReader::new(r);
    loop {
        let req = match tokio::time::timeout(Duration::from_secs(5), read_head(&mut r)).await {
            Ok(Some(req)) => req,
            _ => return Ok(()),
        };
        let keep = req.keep_alive;
        respond(&ctx, &req, &mut w).await?;
        if !keep {
            return Ok(());
        }
    }
}

/// Decodes `%XX` escapes. Fails on a bad escape or bytes that are not UTF-8.
pub(crate) fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let c = *b.get(i)?;
        if c == b'%' {
            let h = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(h, 16).ok()?);
            i += 3;
        } else {
            out.push(c);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The file of a URL path under the root, or why it is refused.
enum Resolved {
    File(PathBuf, u64),
    Forbidden,
    NotFound,
}

fn resolve(ctx: &Ctx, raw_path: &str) -> Resolved {
    let Some(store) = &ctx.store else {
        return Resolved::NotFound;
    };
    let Some(decoded) = percent_decode(raw_path) else {
        return Resolved::Forbidden;
    };
    if decoded.contains('\0') {
        return Resolved::Forbidden;
    }
    let rel = decoded.trim_start_matches('/');
    if let Some(allow) = &ctx.cfg.allow {
        let seg = rel.split('/').next().unwrap_or("");
        if !allow.iter().any(|a| a == seg) {
            return Resolved::NotFound;
        }
    }
    let rel = rel.trim_end_matches('/');
    let path = if rel.is_empty() {
        store.root().to_path_buf()
    } else {
        let Ok(pp) = ProjectPath::new(rel) else {
            return Resolved::Forbidden;
        };
        match store.resolve(&pp) {
            Ok(p) => p,
            Err(_) => return Resolved::Forbidden,
        }
    };
    let Ok(meta) = std::fs::metadata(&path) else {
        return Resolved::NotFound;
    };
    if meta.is_dir() {
        let index = path.join("index.html");
        return match std::fs::metadata(&index) {
            Ok(m) if m.is_file() => Resolved::File(index, m.len()),
            _ => Resolved::NotFound,
        };
    }
    if meta.is_file() {
        Resolved::File(path, meta.len())
    } else {
        Resolved::NotFound
    }
}

/// Parses `bytes=a-b` for a file of `size` bytes: `Ok(None)` = no range, `Err(())` = 416.
fn parse_range(v: Option<&str>, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(v) = v else { return Ok(None) };
    let Some(spec) = v.strip_prefix("bytes=") else {
        return Ok(None);
    };
    let Some((a, b)) = spec.split_once('-') else {
        return Ok(None);
    };
    let digits = |s: &str| s.bytes().all(|c| c.is_ascii_digit());
    if !digits(a) || !digits(b) || size == 0 {
        return Ok(None);
    }
    let mut end = size - 1;
    let start = if a.is_empty() {
        size.saturating_sub(if b.is_empty() {
            0
        } else {
            b.parse::<u64>().map_err(|_| ())?
        })
    } else {
        let s = a.parse::<u64>().map_err(|_| ())?;
        if !b.is_empty() {
            end = end.min(b.parse::<u64>().map_err(|_| ())?);
        }
        s
    };
    if start > end || start >= size {
        return Err(());
    }
    Ok(Some((start, end)))
}

async fn respond<W: AsyncWriteExt + Unpin>(
    ctx: &Ctx,
    req: &Request,
    w: &mut W,
) -> std::io::Result<()> {
    let mut headers: Vec<(String, String)> = vec![
        ("Cache-Control".into(), "no-store, must-revalidate".into()),
        ("Pragma".into(), "no-cache".into()),
        ("Expires".into(), "0".into()),
        ("Accept-Ranges".into(), "bytes".into()),
    ];
    if ctx.cfg.block_external {
        headers.push((
            "Content-Security-Policy".into(),
            "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'".into(),
        ));
    }
    if !req.keep_alive {
        headers.push(("Connection".into(), "close".into()));
    }
    let head_only = req.method == "HEAD";
    if req.method != "GET" && !head_only {
        return send(w, 405, &headers, &[], head_only).await;
    }
    let path = req.path.split(['?', '#']).next().unwrap_or("/");
    let page_key = if path == "/" { "/index.html" } else { path };
    if let Some(page) = ctx.cfg.pages.get(page_key) {
        headers.push(("Content-Type".into(), "text/html; charset=utf-8".into()));
        return send(w, 200, &headers, page, head_only).await;
    }
    let (file, size) = match resolve(ctx, path) {
        Resolved::File(f, s) => (f, s),
        Resolved::Forbidden => return send(w, 403, &headers, b"forbidden", head_only).await,
        Resolved::NotFound => {
            headers.push(("Content-Type".into(), "text/plain".into()));
            return send(w, 404, &headers, b"not found", head_only).await;
        }
    };
    let ext = file.extension().and_then(|e| e.to_str()).unwrap_or("");
    headers.push(("Content-Type".into(), mime(ext).into()));
    let (status, start, end) = match parse_range(req.range.as_deref(), size) {
        Ok(None) => (200, 0, size.saturating_sub(1)),
        Ok(Some((s, e))) => {
            headers.push(("Content-Range".into(), format!("bytes {s}-{e}/{size}")));
            (206, s, e)
        }
        Err(()) => {
            headers.push(("Content-Range".into(), format!("bytes */{size}")));
            return send(w, 416, &headers, &[], true).await;
        }
    };
    let len = if size == 0 { 0 } else { end - start + 1 };
    headers.push(("Content-Length".into(), len.to_string()));
    write_head(w, status, &headers).await?;
    if head_only || len == 0 {
        return w.flush().await;
    }
    let mut f = match tokio::fs::File::open(&file).await {
        Ok(f) => f,
        Err(e) => return Err(e),
    };
    use tokio::io::AsyncSeekExt;
    f.seek(std::io::SeekFrom::Start(start)).await?;
    let mut left = len;
    let mut buf = vec![0u8; 64 * 1024];
    while left > 0 {
        let want = usize::try_from(left.min(buf.len() as u64)).unwrap_or(buf.len());
        let Some(dst) = buf.get_mut(..want) else {
            break;
        };
        let n = f.read(dst).await?;
        if n == 0 {
            return Err(std::io::Error::from(std::io::ErrorKind::UnexpectedEof));
        }
        w.write_all(buf.get(..n).unwrap_or(&[])).await?;
        left -= n as u64;
    }
    w.flush().await
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        206 => "Partial Content",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        416 => "Range Not Satisfiable",
        _ => "",
    }
}

async fn write_head<W: AsyncWriteExt + Unpin>(
    w: &mut W,
    status: u16,
    headers: &[(String, String)],
) -> std::io::Result<()> {
    let mut head = format!("HTTP/1.1 {status} {}\r\n", reason(status));
    for (k, v) in headers {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    w.write_all(head.as_bytes()).await
}

async fn send<W: AsyncWriteExt + Unpin>(
    w: &mut W,
    status: u16,
    headers: &[(String, String)],
    body: &[u8],
    head_only: bool,
) -> std::io::Result<()> {
    let mut h = headers.to_vec();
    h.push(("Content-Length".into(), body.len().to_string()));
    write_head(w, status, &h).await?;
    if !head_only {
        w.write_all(body).await?;
    }
    w.flush().await
}

/// A GET request to a loopback URL (`http://127.0.0.1:<port>/...` or `localhost`), for the
/// page hash of a capture and for tests. Returns the status and the body (at most `limit`
/// bytes). Fails on another host, a socket error or a body over the limit. Time limit: 30 s.
pub async fn http_get(
    url: &str,
    limit: usize,
) -> CaptureResult<(u16, Vec<u8>, Vec<(String, String)>)> {
    http_request(url, &[], limit).await
}

/// [`http_get`] with extra request headers.
pub async fn http_request(
    url: &str,
    extra: &[(&str, &str)],
    limit: usize,
) -> CaptureResult<(u16, Vec<u8>, Vec<(String, String)>)> {
    let rest = url
        .strip_prefix("http://")
        .ok_or_else(|| CaptureError::Invalid("only http:// URLs".to_owned()))?;
    let (host, path) = match rest.find('/') {
        Some(i) => rest.split_at(i),
        None => (rest, "/"),
    };
    if !(host.starts_with("127.0.0.1:") || host.starts_with("localhost:")) {
        return Err(CaptureError::Invalid("only loopback URLs".to_owned()));
    }
    let fut = async {
        let mut s = TcpStream::connect(host)
            .await
            .map_err(|e| CaptureError::Invalid(format!("connect {host}: {e}")))?;
        let mut req = format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n");
        for (k, v) in extra {
            req.push_str(&format!("{k}: {v}\r\n"));
        }
        req.push_str("\r\n");
        s.write_all(req.as_bytes())
            .await
            .map_err(|e| CaptureError::Invalid(format!("write: {e}")))?;
        let mut buf = Vec::new();
        let mut chunk = [0u8; 16 * 1024];
        loop {
            let n = s
                .read(&mut chunk)
                .await
                .map_err(|e| CaptureError::Invalid(format!("read: {e}")))?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(chunk.get(..n).unwrap_or(&[]));
            if buf.len() > limit + 16 * 1024 {
                return Err(CaptureError::Limit(format!(
                    "answer larger than {limit} bytes"
                )));
            }
        }
        let end = buf
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .ok_or_else(|| CaptureError::Invalid("no HTTP head".to_owned()))?;
        let head = String::from_utf8_lossy(buf.get(..end).unwrap_or(&[])).into_owned();
        let body = buf.get(end + 4..).unwrap_or(&[]).to_vec();
        let mut lines = head.split("\r\n");
        let status = lines
            .next()
            .and_then(|l| l.split(' ').nth(1))
            .and_then(|c| c.parse::<u16>().ok())
            .ok_or_else(|| CaptureError::Invalid("bad HTTP status line".to_owned()))?;
        let headers = lines
            .filter_map(|l| l.split_once(':'))
            .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_owned()))
            .collect();
        Ok((status, body, headers))
    };
    tokio::time::timeout(Duration::from_secs(30), fut)
        .await
        .map_err(|_| CaptureError::Timeout(format!("GET {url}: no answer in 30 s")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_follow_the_reference() {
        assert_eq!(parse_range(Some("bytes=2-4"), 10), Ok(Some((2, 4))));
        assert_eq!(parse_range(Some("bytes=-3"), 10), Ok(Some((7, 9))));
        assert_eq!(parse_range(Some("bytes=5-"), 10), Ok(Some((5, 9))));
        assert_eq!(parse_range(Some("bytes=5-100"), 10), Ok(Some((5, 9))));
        assert_eq!(parse_range(Some("bytes=20-"), 10), Err(()));
        assert_eq!(parse_range(Some("bytes=x-1"), 10), Ok(None));
        assert_eq!(parse_range(None, 10), Ok(None));
    }

    #[test]
    fn percent_decoding_refuses_bad_escapes() {
        assert_eq!(percent_decode("/a%26b.txt").as_deref(), Some("/a&b.txt"));
        assert_eq!(percent_decode("/%2e%2e/x").as_deref(), Some("/../x"));
        assert_eq!(percent_decode("/%zz"), None);
        assert_eq!(percent_decode("/%ff"), None);
    }
}
