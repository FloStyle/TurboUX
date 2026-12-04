//! The route walk of a hosted service: every route of the router needs a session (except the
//! sign-in routes and the health routes), and no `GET` route changes state.
//!
//! The route table below names every route pattern of `src/http.rs` and `src/standalone.rs`;
//! a test reads those sources and fails when a route is added without an entry here.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;
mod oidc_common;

use std::collections::BTreeMap;
use std::path::Path;

use oidc_common::*;
use sha2::Digest;

/// Every route pattern, with concrete paths that reach it.
const ROUTES: &[(&str, &[&str])] = &[
    ("/api/live/projects", &["/api/live/projects"]),
    ("/api/live/{id}/summary", &["/api/live/demo.mini/summary"]),
    (
        "/api/live/{id}/canvas",
        &[
            "/api/live/demo.mini/canvas",
            "/api/live/demo.mini/canvas?strict=1",
        ],
    ),
    (
        "/api/live/{id}/contracts",
        &[
            "/api/live/demo.mini/contracts",
            "/api/live/demo.mini/contracts?pack=1",
        ],
    ),
    (
        "/api/live/{id}/contracts/{screen}",
        &["/api/live/demo.mini/contracts/shop"],
    ),
    (
        "/api/live/{id}/contracts/{screen}/{rev}",
        &["/api/live/demo.mini/contracts/shop/1"],
    ),
    (
        "/api/live/{id}/scene/{screen}",
        &["/api/live/demo.mini/scene/shop"],
    ),
    (
        "/api/live/{id}/spec/{screen}",
        &["/api/live/demo.mini/spec/shop"],
    ),
    (
        "/api/live/{id}/concepts/{screen}",
        &["/api/live/demo.mini/concepts/shop"],
    ),
    (
        "/api/live/{id}/concepts/{screen}/{cid}/image",
        &["/api/live/demo.mini/concepts/shop/c-1a2b3c4d/image"],
    ),
    (
        "/api/live/{id}/intake/{name}",
        &["/api/live/demo.mini/intake/page-1"],
    ),
    (
        "/api/live/{id}/intake/{name}/page",
        &["/api/live/demo.mini/intake/page-1/page"],
    ),
    (
        "/api/live/{id}/jobs/{job}",
        &["/api/live/demo.mini/jobs/j-1"],
    ),
    ("/api/live/{id}/events", &["/api/live/demo.mini/events"]),
    (
        "/api/live/{id}/events/ticket",
        &["/api/live/demo.mini/events/ticket"],
    ),
    (
        "/api/live/{id}/{kind}",
        &[
            "/api/live/demo.mini/flow",
            "/api/live/demo.mini/states",
            "/api/live/demo.mini/ids",
            "/api/live/demo.mini/provenance",
            "/api/live/demo.mini/rules",
            "/api/live/demo.mini/tracker",
            "/api/live/demo.mini/feedback",
            "/api/live/demo.mini/overrides",
            "/api/live/demo.mini/lint",
            "/api/live/demo.mini/tokens",
            "/api/live/demo.mini/components",
            "/api/live/demo.mini/bindings",
            "/api/live/demo.mini/decisions",
            "/api/live/demo.mini/concepts",
            "/api/live/demo.mini/intake",
            "/api/live/demo.mini/pulse",
            "/api/live/demo.mini/jobs",
            "/api/live/demo.mini/exports",
            "/api/live/demo.mini/unreal-index?query=w",
            "/api/live/demo.mini/presence",
        ],
    ),
    ("/api/live", &["/api/live"]),
    ("/live/{id}", &["/live/demo.mini"]),
    (
        "/live/{id}/{*rest}",
        &[
            "/live/demo.mini/play",
            "/live/demo.mini/play/",
            "/live/demo.mini/play/img/a.svg",
            "/live/demo.mini/thumb/home.main.png",
            "/live/demo.mini/thumb/home.main.png?w=96",
            "/live/demo.mini/template/button.html",
            "/live/demo.mini/report/lint.html",
            "/live/demo.mini/share/index.html",
            "/live/demo.mini/concept/shop/c-1a2b3c4d/image.png",
            "/live/demo.mini/intake/page-1/",
        ],
    ),
    // The host routes of the standalone server.
    ("/api/projects/save", &["/api/projects/save"]),
    ("/api/projects", &["/api/projects"]),
    ("/api/projects/{id}", &["/api/projects/demo.mini"]),
    // Local mode only: in hosted mode the sign-in module serves /api/session.
    ("/api/session", &["/api/session"]),
];

/// Paths that no route pattern names: the application files (the fallback), the MCP endpoint
/// of the local mode, and unknown paths.
const OTHER: &[&str] = &[
    "/",
    "/index.html",
    "/assets/app.js",
    "/local-examples/a/index.html",
    "/mcp",
    "/nothing/here",
    "/api/unknown",
    "/auth/unknown",
    "/healthz/x",
];

const METHODS: [&str; 6] = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"];

fn all_paths() -> Vec<&'static str> {
    ROUTES
        .iter()
        .flat_map(|(_, p)| p.iter().copied())
        .chain(OTHER.iter().copied())
        .collect()
}

/// The first string literal after each `.route(` of a source file.
fn route_patterns(source: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = source;
    while let Some(i) = rest.find(".route(") {
        rest = &rest[i + 7..];
        let Some(q) = rest.find('"') else { break };
        // Only a literal right after the call (spaces and new lines between).
        if !rest[..q].trim().is_empty() {
            continue;
        }
        let tail = &rest[q + 1..];
        let Some(end) = tail.find('"') else { break };
        out.push(tail[..end].to_owned());
    }
    out
}

#[test]
fn the_route_table_names_every_route_of_the_router() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let known: Vec<&str> = ROUTES.iter().map(|(p, _)| *p).collect();
    let mut seen = 0;
    for file in ["http.rs", "standalone.rs"] {
        let text = std::fs::read_to_string(root.join(file)).unwrap();
        for pattern in route_patterns(&text) {
            seen += 1;
            assert!(
                known.contains(&pattern.as_str()),
                "{file}: route {pattern} is missing from the route walk of tests/oidc_routes.rs"
            );
        }
    }
    assert!(seen >= 22, "the route parser found {seen} routes");
    // The sign-in routes are exactly the public paths plus /api/session.
    let oidc = std::fs::read_to_string(root.join("oidc/mod.rs")).unwrap();
    assert_eq!(
        oidc.matches("        .route(").count(),
        turboux_live::oidc::PUBLIC_PATHS.len() + 1,
        "the sign-in routes are the public paths and /api/session"
    );
}

#[tokio::test]
async fn no_route_answers_without_a_session() {
    let h = hosted(Alg::Es256, |_| {}).await;
    let mut checked = 0;
    for path in all_paths() {
        for method in METHODS {
            for cookie in [
                None,
                Some("__Host-turboux_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
            ] {
                let mut headers: Vec<(&str, &str)> = vec![("Origin", &h.origin)];
                if let Some(c) = cookie {
                    headers.push(("Cookie", c));
                }
                eprintln!("{method} {path} {cookie:?}");
                let r = raw(h.addr, &h.addr.to_string(), method, path, &headers, b"{}").await;
                assert_eq!(r.status, 401, "{method} {path} {cookie:?}: {}", r.text());
                assert!(
                    !r.text().contains("demo.mini\""),
                    "{method} {path} leaks data"
                );
                checked += 1;
            }
            // A page navigation gets the sign-in redirect instead.
            if method == "GET" {
                let r = raw(
                    h.addr,
                    &h.addr.to_string(),
                    "GET",
                    path,
                    &[("Accept", "text/html")],
                    b"",
                )
                .await;
                if path.starts_with("/api/") {
                    assert_eq!(r.status, 401, "{path}");
                } else {
                    assert_eq!(r.status, 302, "{path}");
                    assert!(r.header("location").unwrap().starts_with("/auth/login"));
                }
            }
        }
    }
    assert!(checked > 500, "{checked}");

    // The public routes give no project data.
    let mut b = h.browser();
    assert_eq!(b.get("/healthz").await.status, 200);
    assert_eq!(b.get("/readyz").await.status, 200);
    assert_eq!(b.get("/auth/signed-out").await.status, 200);
    assert_eq!(b.get("/auth/login").await.status, 302);
    assert_eq!(b.get("/auth/callback").await.status, 400);
    assert_eq!(b.send("POST", "/auth/logout", &[], b"").await.status, 200);
    assert_eq!(b.send("DELETE", "/auth/login", &[], b"").await.status, 405);
    // A probe reaches the health routes with the Host of the pod address.
    let r = raw(h.addr, "10.1.2.3:8080", "GET", "/healthz", &[], b"").await;
    assert_eq!(r.status, 200);
    let r = raw(h.addr, "10.1.2.3:8080", "GET", "/auth/login", &[], b"").await;
    assert_eq!(r.status, 403, "every other route checks the Host");
    h.stop().await;
}

/// Hashes of every file under a folder, by relative path.
fn snapshot(root: &Path) -> BTreeMap<String, String> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, String>) {
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                walk(root, &p, out);
            } else if let Ok(bytes) = std::fs::read(&p) {
                let rel = p
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                out.insert(rel, b64(&sha2::Sha256::digest(&bytes)));
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, &mut out);
    out
}

/// Derived caches that a read may fill: they hold no project state.
fn is_cache(rel: &str) -> bool {
    rel.starts_with(".turboux/build/")
        || rel.starts_with(".turboux/cache/")
        || rel.ends_with("write.lock")
}

#[tokio::test]
async fn no_get_route_changes_state() {
    let h = hosted(Alg::Es256, |_| {}).await;
    h.mock
        .state
        .set(|b| b.claims["roles"] = serde_json::json!(["TurboUX.Owner"]));
    let mut b = h.browser();
    assert_eq!(b.sign_in(&h.mock, None).await.status, 303);
    let _ = b.csrf().await;
    std::fs::create_dir_all(h.project.join("img")).unwrap();
    std::fs::write(h.project.join("img/a.svg"), "<svg/>").unwrap();
    let project_before = snapshot(&h.project);
    let data_before = snapshot(&h.data);
    let audit_before = h.audit().len();
    for path in all_paths() {
        if path == "/api/live/demo.mini/events" {
            // A stream: its first event is enough to prove the route; it never writes.
            continue;
        }
        for method in ["GET", "HEAD"] {
            // The status does not matter here (the play page build needs a worker that this
            // test has not); only the files do.
            let _ = b.send(method, path, &[], b"").await;
        }
    }
    let changed = |before: &BTreeMap<String, String>, after: &BTreeMap<String, String>| {
        let mut out: Vec<String> = Vec::new();
        for (k, v) in after {
            if !is_cache(k) && before.get(k) != Some(v) {
                out.push(k.clone());
            }
        }
        for k in before.keys() {
            if !is_cache(k) && !after.contains_key(k) {
                out.push(k.clone());
            }
        }
        out
    };
    let p = changed(&project_before, &snapshot(&h.project));
    assert!(p.is_empty(), "GET changed project files: {p:?}");
    let d = changed(&data_before, &snapshot(&h.data));
    assert!(d.is_empty(), "GET changed service data: {d:?}");
    assert_eq!(h.audit().len(), audit_before, "no write line for a read");
    h.stop().await;
}
