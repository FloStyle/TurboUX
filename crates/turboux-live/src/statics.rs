//! Static live routes (`server/live-static.js`): the live page from the build cache, its asset
//! folders with `Range`, golden thumbnails, and the files that jobs and uploads write. No
//! session key: this is the content of the application. Every name is checked and resolved
//! under a fixed folder of the project; a link that leaves that folder is refused.
//!
//! The live page. The tooling builds the dev page into `.turboux/build/dev/index.html` (the
//! build cache of `SPEC_TURBOUX2` 10.1). The service keeps a signature of the source files
//! (names, sizes, modified times) and asks the runner for a new build when it changed, one
//! build per project at a time. The service base of the page config is added when the page is
//! served (`Object.assign(window.__TUX__, { service })` right after the config script), so the
//! build itself holds no data of this server.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use turboux_core::storage::ProjectPath;

use crate::error::{ApiError, ApiResult};
use crate::project::{Project, Stamp};
use crate::state::LiveState;

/// Reports that jobs write.
pub const REPORTS: [&str; 5] = ["lint", "flow", "tracker", "golden", "sync"];
/// Folders of uploaded, untrusted content: never served by the play route.
pub const UNTRUSTED_DIRS: [&str; 2] = ["intake", "concepts"];
/// Widths of the thumbnails.
pub const THUMB_WIDTHS: [u32; 8] = [96, 192, 256, 320, 384, 480, 640, 960];
/// Largest golden picture that a thumbnail reads.
pub const MAX_PNG: u64 = 64 * 1024 * 1024;
/// Longest live page build.
pub const BUILD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);
/// The page config of the build: the service base goes right after it.

/// Media type of a file name (`MIME` of the reference).
pub fn mime(name: &str) -> &'static str {
    let ext = name
        .rsplit_once('.')
        .map_or("", |(_, e)| e)
        .to_ascii_lowercase();
    match ext.as_str() {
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

/// `decodeURIComponent`: `None` for a bad escape or bytes that are not UTF-8.
pub fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while let Some(&c) = b.get(i) {
        if c == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(c);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A file under a fixed folder of the project: `rel` is `/` separated, decoded, and must pass
/// the path rules; the resolved file must stay inside `base` after links are followed.
pub fn file_under(p: &Project, base: &str, rel: &str) -> Option<PathBuf> {
    if rel.is_empty()
        || rel
            .split('/')
            .any(|s| s.is_empty() || s == "." || s == ".." || s.contains(['\\', ':', '\0']))
    {
        return None;
    }
    let joined = if base.is_empty() {
        rel.to_owned()
    } else {
        format!("{base}/{rel}")
    };
    let path = ProjectPath::new(&joined).ok()?;
    let abs = p.resolve(&path).ok()?;
    let real = std::fs::canonicalize(&abs).ok()?;
    let root = if base.is_empty() {
        p.root().to_path_buf()
    } else {
        std::fs::canonicalize(p.resolve(&ProjectPath::new(base).ok()?).ok()?).ok()?
    };
    (real.starts_with(&root) && real != root && real.is_file()).then_some(real)
}

fn base_headers(h: &mut HeaderMap) {
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
}

fn not_found() -> ApiError {
    ApiError::NotFound
}

/// Sends a file with `Range` support (the browser seeks a video with it). The body streams
/// from the file in chunks.
pub async fn send_file(
    file: &Path,
    content_type: &str,
    method: &Method,
    headers: &HeaderMap,
    extra: &[(&'static str, String)],
) -> ApiResult<Response> {
    let mut f = tokio::fs::File::open(file).await.map_err(|_| not_found())?;
    let size = f.metadata().await.map_err(|_| not_found())?.len();
    let mut start = 0u64;
    let mut end = size.saturating_sub(1);
    let mut status = StatusCode::OK;
    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|r| r.strip_prefix("bytes="))
        .and_then(|r| r.split_once('-'));
    let mut res_headers = HeaderMap::new();
    base_headers(&mut res_headers);
    res_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(content_type)
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    res_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    for (k, v) in extra {
        if let Ok(v) = HeaderValue::from_str(v) {
            res_headers.insert(*k, v);
        }
    }
    if let Some((a, b)) = range {
        let digits = |s: &str| s.bytes().all(|c| c.is_ascii_digit());
        if size > 0 && digits(a) && digits(b) && !(a.is_empty() && b.is_empty()) {
            if a.is_empty() {
                start = size.saturating_sub(b.parse().unwrap_or(0));
            } else {
                start = a.parse().unwrap_or(u64::MAX);
                if !b.is_empty() {
                    end = end.min(b.parse().unwrap_or(u64::MAX));
                }
            }
            if start > end || start >= size {
                if let Ok(v) = HeaderValue::from_str(&format!("bytes */{size}")) {
                    res_headers.insert(header::CONTENT_RANGE, v);
                }
                let mut res = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
                res.headers_mut().extend(res_headers);
                return Ok(res);
            }
            status = StatusCode::PARTIAL_CONTENT;
            if let Ok(v) = HeaderValue::from_str(&format!("bytes {start}-{end}/{size}")) {
                res_headers.insert(header::CONTENT_RANGE, v);
            }
        }
    }
    let len = if size == 0 { 0 } else { end - start + 1 };
    res_headers.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
    let body = if *method == Method::HEAD || len == 0 {
        Body::empty()
    } else {
        f.seek(std::io::SeekFrom::Start(start))
            .await
            .map_err(|_| not_found())?;
        let stream = futures_util::stream::unfold((f, len), |(mut f, left)| async move {
            if left == 0 {
                return None;
            }
            let want = usize::try_from(left.min(64 * 1024)).unwrap_or(64 * 1024);
            let mut buf = vec![0u8; want];
            match f.read(&mut buf).await {
                Ok(0) | Err(_) => None,
                Ok(n) => {
                    buf.truncate(n);
                    Some((
                        Ok::<_, std::io::Error>(bytes::Bytes::from(buf)),
                        (f, left - n as u64),
                    ))
                }
            }
        });
        Body::from_stream(stream)
    };
    let mut res = (status, body).into_response();
    res.headers_mut().extend(res_headers);
    Ok(res)
}

/// The live page of a project: the cached build of `turboux-build` (`.turboux/build/dev`),
/// built again when one of its inputs changed, with the service base of this server and no
/// per-request data (the page reads overrides, comments and provenance from the service). One
/// build per project at a time. Returns the page bytes and the build date.
async fn play_page(st: &LiveState, p: Arc<Project>) -> ApiResult<(Vec<u8>, String)> {
    let lock = {
        let mut builds = crate::state::lock(&st.inner().builds);
        builds.entry(p.id.as_str().to_owned()).or_default().clone()
    };
    let _one = lock.lock().await;
    let runtime = st.inner().runtime.clone();
    let dir = p.root().to_path_buf();
    let base = format!("/api/live/{}", p.id);
    let page = tokio::task::spawn_blocking(move || turboux_build::live_page(&dir, &base, &runtime))
        .await
        .map_err(|_| ApiError::status(500, "The live page build failed"))?
        .map_err(|e| {
            eprintln!("turboux-live: live page build of {} failed: {e}", p.id);
            ApiError::status(500, "The live page build failed: see the server log")
        })?;
    let bytes = tokio::fs::read(&page.file)
        .await
        .map_err(|_| ApiError::status(500, "The live page build is missing"))?;
    let date = Stamp::of(&page.file).map_or_else(String::new, |s| {
        turboux_core::validate::iso_from_millis(s.millis())
    });
    Ok((bytes, date))
}

fn with_headers(mut res: Response, extra: &[(&'static str, &str)]) -> Response {
    for (k, v) in extra {
        if let Ok(v) = HeaderValue::from_str(v) {
            res.headers_mut().insert(*k, v);
        }
    }
    res
}

const SANDBOX: [(&str, &str); 2] = [
    ("content-security-policy", "sandbox allow-scripts"),
    ("referrer-policy", "no-referrer"),
];

fn sandbox_extra() -> Vec<(&'static str, String)> {
    SANDBOX.iter().map(|(k, v)| (*k, (*v).to_owned())).collect()
}

/// Handles `/live/<id>/<rest>`. `rest` is the raw (still encoded) path after the project ID,
/// with its leading `/`.
#[allow(clippy::too_many_lines)]
pub async fn handle(
    st: &LiveState,
    p: Arc<Project>,
    rest: &str,
    query: Option<&str>,
    method: &Method,
    headers: &HeaderMap,
) -> ApiResult<Response> {
    if *method != Method::GET && *method != Method::HEAD {
        return Err(ApiError::status(405, "Method not allowed"));
    }
    let id = p.id.as_str().to_owned();
    let has =
        |k: &str| query.is_some_and(|q| q.split('&').any(|kv| kv.split('=').next() == Some(k)));
    let qget = |k: &str| {
        query.and_then(|q| {
            q.split('&').find_map(|kv| {
                kv.split_once('=')
                    .filter(|(a, _)| *a == k)
                    .map(|(_, v)| v.to_owned())
                    .or_else(|| (kv == k).then(String::new))
            })
        })
    };
    if rest == "/play" {
        let loc = format!(
            "/live/{id}/play/{}",
            query.map_or_else(String::new, |q| format!("?{q}"))
        );
        let mut res = StatusCode::MOVED_PERMANENTLY.into_response();
        base_headers(res.headers_mut());
        if let Ok(v) = HeaderValue::from_str(&loc) {
            res.headers_mut().insert(header::LOCATION, v);
        }
        return Ok(res);
    }
    if rest == "/play/" || rest == "/play/index.html" {
        let (page, date) = play_page(st, p.clone()).await?;
        let len = page.len();
        let body = if *method == Method::HEAD {
            Body::empty()
        } else {
            Body::from(page)
        };
        let mut res = (StatusCode::OK, body).into_response();
        let h = res.headers_mut();
        base_headers(h);
        h.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        );
        h.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
        h.insert(
            "content-security-policy",
            HeaderValue::from_static("frame-ancestors 'self'"),
        );
        if let Ok(v) = HeaderValue::from_str(&date) {
            h.insert("x-turboux-build", v);
        }
        return Ok(res);
    }
    if let Some(raw) = rest.strip_prefix("/play/") {
        let rel = percent_decode(raw).ok_or_else(|| ApiError::bad("Bad path"))?;
        let top = rel.split('/').next().unwrap_or("");
        let m = p.manifest()?;
        if !m.value.asset_dirs.iter().any(|d| d == top) || UNTRUSTED_DIRS.contains(&top) {
            return Err(not_found());
        }
        let pp = p.clone();
        let file = tokio::task::spawn_blocking(move || file_under(&pp, "", &rel))
            .await
            .ok()
            .flatten()
            .ok_or_else(not_found)?;
        let ct = mime(&file.to_string_lossy());
        return send_file(&file, ct, method, headers, &[]).await;
    }
    let segs: Vec<&str> = rest.trim_start_matches('/').split('/').collect();
    let dec = |s: &str| percent_decode(s).ok_or_else(not_found);
    match segs.as_slice() {
        ["thumb", file] => {
            let Some(raw) = file.strip_suffix(".png") else {
                return Err(not_found());
            };
            let state = dec(raw)?;
            if !turboux_core::validate::is_safe_name(&state) {
                return Err(not_found());
            }
            let pp = p.clone();
            let s2 = state.clone();
            let png = tokio::task::spawn_blocking(move || {
                file_under(&pp, "golden", &format!("{s2}.png"))
            })
            .await
            .ok()
            .flatten()
            .ok_or_else(not_found)?;
            if !has("w") {
                return send_file(&png, "image/png", method, headers, &[]).await;
            }
            let w: u32 = qget("w")
                .and_then(|v| v.parse().ok())
                .filter(|w| THUMB_WIDTHS.contains(w))
                .ok_or_else(|| {
                    ApiError::bad(format!(
                        "w must be one of {}",
                        THUMB_WIDTHS.map(|w| w.to_string()).join(", ")
                    ))
                })?;
            let (dw, dh) = p.manifest()?.design_size();
            let h = (f64::from(w) * dh / dw).round().max(1.0);
            // The guard keeps the height in the u32 range of a thumbnail.
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let h = h.min(f64::from(crate::derive::thumb::MAX_THUMB_SIDE)) as u32;
            let _permit = st.permit(&st.inner().thumbs, "thumbnails").await?;
            let cache = p.resolve(&ProjectPath::new(".turboux/thumbs")?)?;
            let jpg = tokio::task::spawn_blocking(move || {
                crate::derive::thumb::cached_jpeg_thumbnail(&png, &cache, w, h, 72, MAX_PNG)
            })
            .await
            .map_err(|_| ApiError::status(500, "thumbnail failed"))?
            .map_err(|e| ApiError::status(500, e.to_string()))?;
            let len = jpg.len();
            let body = if *method == Method::HEAD {
                Body::empty()
            } else {
                Body::from(jpg)
            };
            let mut res = (StatusCode::OK, body).into_response();
            base_headers(res.headers_mut());
            res.headers_mut()
                .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
            res.headers_mut()
                .insert(header::CONTENT_LENGTH, HeaderValue::from(len));
            Ok(res)
        }
        ["share", name] => {
            let name = dec(name)?;
            if !turboux_core::validate::is_safe_name(&name)
                || !crate::tree::ends_with_exact(&name, ".html")
            {
                return Err(not_found());
            }
            let file = blocking_under(&p, ".turboux/share", &name).await?;
            let extra = if has("download") {
                vec![(
                    "content-disposition",
                    format!("attachment; filename=\"{name}\""),
                )]
            } else {
                Vec::new()
            };
            let res = send_file(&file, "text/html; charset=utf-8", method, headers, &extra).await?;
            Ok(with_headers(
                res,
                &[("content-security-policy", "frame-ancestors 'self'")],
            ))
        }
        ["intake", name, last] if last.is_empty() || *last == "index.html" => {
            let name = dec(name)?;
            if !turboux_core::ids::ItemName::is_valid(&name) {
                return Err(not_found());
            }
            let file = blocking_under(&p, "intake", &format!("{name}/page.html")).await?;
            send_file(
                &file,
                "text/html; charset=utf-8",
                method,
                headers,
                &sandbox_extra(),
            )
            .await
        }
        ["report", "intake", name, f] => {
            let (name, f) = (dec(name)?, dec(f)?);
            let ct = match f.as_str() {
                "report.json" => "application/json; charset=utf-8",
                "report.md" | "spec.md" => "text/plain; charset=utf-8",
                _ => return Err(not_found()),
            };
            if !turboux_core::ids::ItemName::is_valid(&name) {
                return Err(not_found());
            }
            let file = blocking_under(&p, "intake", &format!("{name}/{f}")).await?;
            send_file(&file, ct, method, headers, &sandbox_extra()).await
        }
        ["concept", screen, cid, f] => {
            let (screen, cid, f) = (dec(screen)?, dec(cid)?, dec(f)?);
            let ct = match f.as_str() {
                "image.png" => "image/png",
                "image.jpg" => "image/jpeg",
                "layers.json" | "diff.json" => "application/json; charset=utf-8",
                _ => return Err(not_found()),
            };
            if !turboux_core::validate::is_safe_name(&screen)
                || !turboux_core::ids::ItemName::is_valid(&cid)
            {
                return Err(not_found());
            }
            let file = blocking_under(&p, "concepts", &format!("{screen}/{cid}/{f}")).await?;
            send_file(
                &file,
                ct,
                method,
                headers,
                &[("content-security-policy", "default-src 'none'".to_owned())],
            )
            .await
        }
        ["template", file] => {
            let Some(raw) = file.strip_suffix(".html") else {
                return Err(not_found());
            };
            let cid = dec(raw)?;
            if !turboux_core::validate::is_safe_name(&cid) {
                return Err(not_found());
            }
            let file = blocking_under(&p, "components/templates", &format!("{cid}.html")).await?;
            send_file(
                &file,
                "text/plain; charset=utf-8",
                method,
                headers,
                &[("content-security-policy", "default-src 'none'".to_owned())],
            )
            .await
        }
        [kind @ ("kit" | "page"), name] => {
            let name = dec(name)?;
            let lower = name.to_ascii_lowercase();
            if !turboux_core::validate::is_safe_name(&name) || !crate::tree::is_html_name(&lower) {
                return Err(not_found());
            }
            let base = if *kind == "kit" {
                ".turboux/kit"
            } else {
                ".turboux/page"
            };
            let file = blocking_under(&p, base, &name).await?;
            let mut extra = vec![(
                "content-security-policy",
                "frame-ancestors 'self'".to_owned(),
            )];
            if *kind == "page" || has("download") {
                extra.push((
                    "content-disposition",
                    format!("attachment; filename=\"{name}\""),
                ));
            }
            send_file(&file, "text/html; charset=utf-8", method, headers, &extra).await
        }
        ["report", file] => {
            let Some(name) = file.strip_suffix(".html") else {
                return Err(not_found());
            };
            if !REPORTS.contains(&name) {
                return Err(not_found());
            }
            let file = blocking_under(&p, ".turboux/report", &format!("{name}.html")).await?;
            let res = send_file(&file, "text/html; charset=utf-8", method, headers, &[]).await?;
            Ok(with_headers(
                res,
                &[("content-security-policy", "frame-ancestors 'self'")],
            ))
        }
        _ => Err(not_found()),
    }
}

async fn blocking_under(p: &Arc<Project>, base: &'static str, rel: &str) -> ApiResult<PathBuf> {
    let pp = p.clone();
    let rel = rel.to_owned();
    tokio::task::spawn_blocking(move || file_under(&pp, base, &rel))
        .await
        .ok()
        .flatten()
        .ok_or_else(not_found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_decoding_follows_decode_uri_component() {
        assert_eq!(percent_decode("a%2Fb").as_deref(), Some("a/b"));
        assert_eq!(percent_decode("%E2%82%AC").as_deref(), Some("\u{20ac}"));
        assert_eq!(percent_decode("%ZZ"), None);
        assert_eq!(percent_decode("%C3"), None);
        assert_eq!(percent_decode("%"), None);
    }
}
