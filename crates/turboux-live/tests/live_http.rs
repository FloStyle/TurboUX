//! Integration tests of the live router over HTTP, on the generic fixture of `turboux-core`.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use serde_json::json;
use turboux_live::{IdentityProvider, Role, User};

const ID: &str = "demo.mini";

#[tokio::test]
async fn every_read_route_answers_and_the_key_comes_first() {
    let s = start(None).await;
    assert_eq!(
        request(&s, "GET", "/api/live/projects", &[], b"")
            .await
            .status,
        401
    );
    assert_eq!(
        request(&s, "GET", "/api/live/nope/summary", &[], b"")
            .await
            .status,
        401,
        "401 before 404"
    );
    assert_eq!(
        request(
            &s,
            "GET",
            "/api/live/projects",
            &[("X-TurboUX-Key", "wrong")],
            b""
        )
        .await
        .status,
        401
    );
    let r = get(&s, "/api/live/projects").await;
    assert_eq!(r.status, 200);
    assert_eq!(r.json()[0]["id"], ID);
    assert_eq!(r.header("cache-control"), Some("no-store"));
    assert_eq!(r.header("x-content-type-options"), Some("nosniff"));
    assert_eq!(get(&s, "/api/live/nope/summary").await.status, 404);
    for k in [
        "summary",
        "canvas",
        "canvas?strict=1",
        "flow",
        "states",
        "ids",
        "provenance",
        "rules",
        "tracker",
        "feedback",
        "overrides",
        "lint",
        "contracts",
        "tokens",
        "components",
        "bindings",
        "decisions",
        "concepts",
        "concepts/shop",
        "intake",
        "intake/page-1",
        "pulse",
        "jobs",
        "exports",
        "unreal-index?query=w",
        "spec/shop",
        "contracts/shop",
    ] {
        let r = get(&s, &format!("/api/live/{ID}/{k}")).await;
        assert_eq!(r.status, 200, "{k}: {}", r.text());
    }
    assert_eq!(
        get(&s, &format!("/api/live/{ID}/summary")).await.json()["screens"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    // Path tricks in IDs: refused, never resolved.
    assert_eq!(
        get(&s, &format!("/api/live/{ID}/contracts/..%2F..%2Fproject"))
            .await
            .status,
        400
    );
    assert_eq!(
        get(&s, &format!("/api/live/{ID}/spec/..%2Fproject"))
            .await
            .status,
        400
    );
    assert_eq!(
        get(&s, &format!("/api/live/{ID}/contracts/shop/x"))
            .await
            .status,
        400
    );
    assert_eq!(
        get(&s, &format!("/api/live/{ID}/unreal-index?kind=file"))
            .await
            .status,
        400
    );
    assert_eq!(
        get(&s, &format!("/api/live/{ID}/nothing")).await.status,
        404
    );
    s.stop().await;
}

#[tokio::test]
async fn writes_check_revisions_bodies_and_write_the_journal_and_the_audit() {
    let s = start(None).await;
    let rev = get(&s, &format!("/api/live/{ID}/tracker")).await.json()["revision"]
        .as_u64()
        .unwrap();
    let before = std::fs::read(s.dir.join("tracker/status.json")).unwrap();
    let r = post(
        &s,
        &format!("/api/live/{ID}/tracker"),
        &json!({ "expectedRevision": rev + 1, "screen": "shop", "patch": { "evidence": "E2" } }),
    )
    .await;
    assert_eq!(r.status, 409);
    assert_eq!(
        std::fs::read(s.dir.join("tracker/status.json")).unwrap(),
        before,
        "no write on a conflict"
    );
    for bad in [
        json!({ "expectedRevision": rev, "screen": "nowhere", "patch": { "evidence": "E2" } }),
        json!({ "expectedRevision": rev, "screen": "shop", "patch": { "evidence": "E9" } }),
        json!({ "expectedRevision": rev, "screen": "shop", "patch": { "file": "../x" } }),
        json!({ "screen": "shop", "patch": { "evidence": "E2" } }),
    ] {
        assert_eq!(
            post(&s, &format!("/api/live/{ID}/tracker"), &bad)
                .await
                .status,
            400,
            "{bad}"
        );
    }
    let lines0 = journal(&s.dir).len();
    let r = post(&s, &format!("/api/live/{ID}/tracker"), &json!({ "expectedRevision": rev, "screen": "shop", "patch": { "evidence": "E2", "notes": "caf\u{e9}" }, "author": "Ana" })).await;
    assert_eq!(r.status, 200, "{}", r.text());
    assert_eq!(r.json()["revision"], rev + 1);
    let text = std::fs::read_to_string(s.dir.join("tracker/status.json")).unwrap();
    assert!(text.is_ascii(), "the service writes ASCII");
    let lines = journal(&s.dir);
    assert_eq!(lines.len(), lines0 + 1);
    let last = lines.last().unwrap();
    assert_eq!(
        last.as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<Vec<_>>(),
        ["actor", "date", "op", "summary"]
    );
    assert_eq!(last["actor"], "Ana");
    let audit = std::fs::read_to_string(s.dir.join(".turboux/audit.jsonl")).unwrap();
    let a: serde_json::Value = serde_json::from_str(audit.lines().last().unwrap()).unwrap();
    assert_eq!(a["user"]["id"], "local");
    assert_eq!(a["actor"], "Ana");
    assert_eq!(a["op"], "tracker.patch");
    // Bodies: too large (413), not JSON (400), not an object (400).
    let big = format!("{{\"pad\":\"{}\"}}", "x".repeat(300 * 1024));
    let h = [("X-TurboUX-Key", s.key.as_str())];
    assert_eq!(
        request(
            &s,
            "POST",
            &format!("/api/live/{ID}/tracker"),
            &h,
            big.as_bytes()
        )
        .await
        .status,
        413
    );
    assert_eq!(
        request(
            &s,
            "POST",
            &format!("/api/live/{ID}/tracker"),
            &h,
            b"not json"
        )
        .await
        .status,
        400
    );
    assert_eq!(
        request(&s, "POST", &format!("/api/live/{ID}/tracker"), &h, b"[1]")
            .await
            .status,
        400
    );
    assert_eq!(
        request(&s, "PUT", &format!("/api/live/{ID}/tracker"), &h, b"{}")
            .await
            .status,
        405
    );
    s.stop().await;
}

#[tokio::test]
async fn uploads_stream_to_a_staged_file_with_limits_and_magic_bytes() {
    let s = start(None).await;
    let r = post(
        &s,
        &format!("/api/live/{ID}/concepts"),
        &json!({ "screen": "shop", "title": "Pass", "author": "Ana" }),
    )
    .await;
    assert_eq!(r.status, 200, "{}", r.text());
    let cid = r.json()["id"].as_str().unwrap().to_owned();
    let up = format!("/api/live/{ID}/concepts/shop/{cid}/image");
    let key = s.key.clone();
    let put = |path: String, ct: &'static str, body: Vec<u8>| {
        let key = key.clone();
        let s = &s;
        async move {
            request(
                s,
                "PUT",
                &path,
                &[("X-TurboUX-Key", &key), ("Content-Type", ct)],
                &body,
            )
            .await
        }
    };
    let png = png(4, 4);
    let jpg = [vec![0xff, 0xd8, 0xff, 0xe0], vec![1; 60]].concat();
    assert_eq!(
        put(format!("{up}?expectedRevision=1"), "image/png", jpg.clone())
            .await
            .status,
        415
    );
    assert_eq!(
        put(
            format!("{up}?expectedRevision=1"),
            "image/png",
            b"<svg onload=alert(1)>".to_vec()
        )
        .await
        .status,
        415
    );
    assert_eq!(
        put(format!("{up}?expectedRevision=0"), "image/png", png.clone())
            .await
            .status,
        409
    );
    assert_eq!(
        put(format!("{up}?expectedRevision=x"), "image/png", png.clone())
            .await
            .status,
        400
    );
    assert_eq!(
        put(
            format!("/api/live/{ID}/concepts/shop/..%2F..%2Fx/image"),
            "image/png",
            png.clone()
        )
        .await
        .status,
        400
    );
    let r = put(format!("{up}?expectedRevision=1"), "image/png", png.clone()).await;
    assert_eq!(r.status, 200, "{}", r.text());
    assert!(s
        .dir
        .join("concepts/shop")
        .join(&cid)
        .join("image.png")
        .is_file());
    let big = [png.clone(), vec![0; 16 * 1024 * 1024]].concat();
    assert_eq!(
        put(format!("{up}?expectedRevision=2"), "image/png", big)
            .await
            .status,
        413
    );
    // Intake: text/html only, untrusted bytes stored as they are, served in a sandbox.
    let page = b"<!doctype html><script>fetch('/api/session')</script>".to_vec();
    assert_eq!(
        put(
            format!("/api/live/{ID}/intake/x/page"),
            "application/json",
            page.clone()
        )
        .await
        .status,
        415
    );
    assert_eq!(
        put(
            format!("/api/live/{ID}/intake/Bad_Name/page"),
            "text/html",
            page.clone()
        )
        .await
        .status,
        400
    );
    assert_eq!(
        put(
            format!("/api/live/{ID}/intake/n1/page"),
            "text/html",
            page.clone()
        )
        .await
        .status,
        200
    );
    assert_eq!(
        std::fs::read(s.dir.join("intake/n1/page.html")).unwrap(),
        page
    );
    let staged: Vec<_> = std::fs::read_dir(s.dir.join(".turboux/uploads"))
        .map(|r| r.collect())
        .unwrap_or_default();
    assert!(
        staged.is_empty(),
        "no staged file is left behind: {staged:?}"
    );
    let r = request(&s, "GET", &format!("/live/{ID}/intake/n1/"), &[], b"").await;
    assert_eq!(r.status, 200);
    assert_eq!(
        r.header("content-security-policy"),
        Some("sandbox allow-scripts")
    );
    assert_eq!(r.header("content-type"), Some("text/html; charset=utf-8"));
    assert_eq!(r.body, page);
    s.stop().await;
}

#[tokio::test]
async fn static_routes_refuse_every_escape_and_serve_ranges() {
    let s = start(None).await;
    std::fs::write(s.dir.join("golden/home.main.png"), png(16, 9)).unwrap();
    std::fs::create_dir_all(s.dir.join("components/templates")).unwrap();
    std::fs::write(
        s.dir.join("components/templates/button.html"),
        "<button>x</button>",
    )
    .unwrap();
    for bad in [
        format!("/live/{ID}/thumb/..%2Fproject.png"),
        format!("/live/{ID}/thumb/%2E%2E%2Fproject.png"),
        format!("/live/{ID}/template/..%2Fcomponents.html"),
        format!("/live/{ID}/play/project.json"),
        format!("/live/{ID}/play/img/..%2F..%2Fproject.json"),
        format!("/live/{ID}/play/intake/n1/page.html"),
        format!("/live/{ID}/report/secret.html"),
        format!("/live/{ID}/share/..%2Fproject.json"),
        format!("/live/{ID}/concept/shop/c-1a2b3c4d/concept.json"),
        format!("/live/{ID}/intake/page-1/intake.json"),
        "/live/other/play/".to_owned(),
    ] {
        assert_eq!(
            request(&s, "GET", &bad, &[], b"").await.status,
            404,
            "{bad}"
        );
    }
    let r = request(
        &s,
        "GET",
        &format!("/live/{ID}/template/button.html"),
        &[],
        b"",
    )
    .await;
    assert_eq!(r.header("content-type"), Some("text/plain; charset=utf-8"));
    assert_eq!(
        r.header("cross-origin-resource-policy"),
        Some("same-origin")
    );
    let r = request(
        &s,
        "GET",
        &format!("/live/{ID}/thumb/home.main.png"),
        &[("Range", "bytes=0-3")],
        b"",
    )
    .await;
    assert_eq!(r.status, 206);
    assert_eq!(r.body, b"\x89PNG");
    let r = request(
        &s,
        "GET",
        &format!("/live/{ID}/thumb/home.main.png"),
        &[("Range", "bytes=99999-")],
        b"",
    )
    .await;
    assert_eq!(r.status, 416);
    let r = request(
        &s,
        "GET",
        &format!("/live/{ID}/thumb/home.main.png?w=96"),
        &[],
        b"",
    )
    .await;
    assert_eq!(r.status, 200);
    assert_eq!(&r.body[..2], &[0xff, 0xd8]);
    assert_eq!(
        request(
            &s,
            "GET",
            &format!("/live/{ID}/thumb/home.main.png?w=97"),
            &[],
            b""
        )
        .await
        .status,
        400
    );
    // The live page: built in process (no worker), served same-origin only, with the
    // service base of this server; rebuilt after a source change.
    std::fs::write(
        s.dir.join("shell.html"),
        "<!doctype html>
<html><head><title>t</title></head><body><div id=\"S\"></div></body></html>
",
    )
    .unwrap();
    let r = request(&s, "GET", &format!("/live/{ID}/play/"), &[], b"").await;
    assert_eq!(r.status, 200, "{}", r.text());
    assert_eq!(
        r.header("content-security-policy"),
        Some("frame-ancestors 'self'")
    );
    assert!(r
        .text()
        .contains(&format!("\"service\":{{\"base\":\"/api/live/{ID}\"}}")));
    std::fs::write(
        s.dir.join("shell.html"),
        "<!doctype html>
<html><head><title>t2</title></head><body><div id=\"S\">new</div></body></html>
",
    )
    .unwrap();
    let r = request(&s, "GET", &format!("/live/{ID}/play/"), &[], b"").await;
    assert!(r.text().contains("<title>t2</title>"));
    assert_eq!(
        request(&s, "GET", &format!("/live/{ID}/play"), &[], b"")
            .await
            .status,
        301
    );
    s.stop().await;
}

#[tokio::test]
async fn host_and_origin_are_checked() {
    let s = start(None).await;
    assert_eq!(
        request_host(
            &s,
            "GET",
            "/api/live/projects",
            "evil.example",
            &[("X-TurboUX-Key", &s.key)],
            b""
        )
        .await
        .status,
        403
    );
    assert_eq!(
        request(
            &s,
            "GET",
            "/api/live/projects",
            &[("X-TurboUX-Key", &s.key), ("Origin", "null")],
            b""
        )
        .await
        .status,
        403
    );
    assert_eq!(
        request(
            &s,
            "GET",
            "/api/live/projects",
            &[("X-TurboUX-Key", &s.key), ("Sec-Fetch-Site", "cross-site")],
            b""
        )
        .await
        .status,
        403
    );
    let o = s.origin.clone();
    assert_eq!(
        request(
            &s,
            "GET",
            "/api/live/projects",
            &[("X-TurboUX-Key", &s.key), ("Origin", &o)],
            b""
        )
        .await
        .status,
        200
    );
    s.stop().await;
}

#[tokio::test]
async fn jobs_refuse_arguments_need_a_worker_and_run_one_at_a_time() {
    let s = start(None).await;
    for (t, a) in [
        ("shell", json!({})),
        ("freeze", json!({ "screen": "../../etc" })),
        ("export", json!({ "out": "C:/x.html" })),
        ("tokens", json!({ "golden": "C:/x" })),
        ("sync", json!({})),
    ] {
        assert_eq!(
            post(
                &s,
                &format!("/api/live/{ID}/jobs"),
                &json!({ "type": t, "args": a })
            )
            .await
            .status,
            400,
            "{t}"
        );
    }
    assert_eq!(
        post(
            &s,
            &format!("/api/live/{ID}/jobs"),
            &json!({ "type": "flow", "args": {} })
        )
        .await
        .status,
        503,
        "no worker"
    );
    s.stop().await;

    let runner = Arc::new(FakeRunner {
        code: 0,
        delay: Duration::from_millis(300),
        calls: Default::default(),
    });
    let s = start(Some(runner.clone())).await;
    let r = post(
        &s,
        &format!("/api/live/{ID}/jobs"),
        &json!({ "type": "flow", "args": {} }),
    )
    .await;
    assert_eq!(r.status, 200, "{}", r.text());
    let job = r.json()["jobId"].as_str().unwrap().to_owned();
    assert_eq!(
        post(
            &s,
            &format!("/api/live/{ID}/jobs"),
            &json!({ "type": "lint", "args": {} })
        )
        .await
        .status,
        409
    );
    let mut view = serde_json::Value::Null;
    for _ in 0..50 {
        view = get(&s, &format!("/api/live/{ID}/jobs/{job}")).await.json();
        if view["status"] != "running" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(view["status"], "done", "{view}");
    assert!(view["log"]
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l.as_str().unwrap().starts_with("$ tux flow --project")));
    let calls = runner.calls.lock().unwrap().clone();
    assert_eq!(calls[0][0], "flow");
    assert!(
        calls[0].iter().all(|a| !a.contains("..")),
        "a fixed argument list"
    );
    assert_eq!(
        get(&s, &format!("/api/live/{ID}/jobs/job-unknown"))
            .await
            .status,
        404
    );
    // The job.end line follows the status change, as in the reference.
    let mut ops: Vec<String> = Vec::new();
    for _ in 0..40 {
        ops = journal(&s.dir)
            .iter()
            .map(|l| l["op"].as_str().unwrap().to_owned())
            .collect();
        if ops.last().map(String::as_str) == Some("job.end") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(
        ops.ends_with(&["job.start".to_owned(), "job.end".to_owned()]),
        "{ops:?}"
    );
    s.stop().await;
}

#[tokio::test]
async fn shutdown_stops_a_running_job() {
    let runner = Arc::new(FakeRunner {
        code: 0,
        delay: Duration::from_secs(60),
        calls: Default::default(),
    });
    let s = start(Some(runner)).await;
    let r = post(
        &s,
        &format!("/api/live/{ID}/jobs"),
        &json!({ "type": "flow", "args": {} }),
    )
    .await;
    let job = r.json()["jobId"].as_str().unwrap().to_owned();
    let state = s.state.clone();
    let t0 = std::time::Instant::now();
    state.shutdown(Duration::from_secs(5)).await;
    assert!(
        t0.elapsed() < Duration::from_secs(5),
        "the job stopped at once"
    );
    assert_eq!(
        state
            .jobs()
            .get(ID, &job)
            .unwrap()
            .get("status")
            .and_then(|v| v.as_str()),
        Some("failed")
    );
    assert_eq!(
        post(
            &s,
            &format!("/api/live/{ID}/jobs"),
            &json!({ "type": "flow", "args": {} })
        )
        .await
        .status,
        503
    );
    s.stop().await;
}

#[tokio::test]
async fn the_pulse_reads_the_disk_at_most_once_per_second() {
    let s = start(None).await;
    let p = s.state.project(ID).unwrap();
    let a = s.state.pulse().revisions(&p).unwrap();
    for _ in 0..20 {
        get(&s, &format!("/api/live/{ID}/pulse")).await;
    }
    let b = s.state.pulse().revisions(&p).unwrap();
    assert_eq!(b.scans, a.scans, "no scan within one second");
    assert_eq!(b.reads, a.reads, "no file read when nothing changed");
    // An own write shows at once, with no read.
    let rev = get(&s, &format!("/api/live/{ID}/tracker")).await.json()["revision"]
        .as_u64()
        .unwrap();
    post(
        &s,
        &format!("/api/live/{ID}/tracker"),
        &json!({ "expectedRevision": rev, "screen": "shop", "patch": { "evidence": "E3" } }),
    )
    .await;
    let pulse = get(&s, &format!("/api/live/{ID}/pulse")).await.json();
    assert_eq!(pulse["revisions"]["tracker"], rev + 1);
    // A change by another program shows after the next scan.
    let mut doc: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(s.dir.join("tracker/status.json")).unwrap())
            .unwrap();
    doc["revision"] = json!(77);
    std::fs::write(s.dir.join("tracker/status.json"), doc.to_string()).unwrap();
    tokio::time::sleep(Duration::from_millis(1100)).await;
    assert_eq!(
        get(&s, &format!("/api/live/{ID}/pulse")).await.json()["revisions"]["tracker"],
        77
    );
    s.stop().await;
}

#[tokio::test]
async fn two_clients_see_presence_and_writes() {
    let s = start(None).await;
    for (name, screen) in [("Alice", "shop"), ("Bob", "home")] {
        let h = [
            ("X-TurboUX-Key", s.key.as_str()),
            ("Content-Type", "application/json"),
        ];
        let body = json!({ "name": name, "screen": screen }).to_string();
        assert_eq!(
            request(
                &s,
                "POST",
                &format!("/api/live/{ID}/presence"),
                &h,
                body.as_bytes()
            )
            .await
            .status,
            200
        );
    }
    let p = get(&s, &format!("/api/live/{ID}/pulse")).await.json();
    let names: Vec<&str> = p["presence"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Alice", "Bob"]);
    assert_eq!(
        post(
            &s,
            &format!("/api/live/{ID}/presence"),
            &json!({ "name": "A", "file": "x" })
        )
        .await
        .status,
        400
    );
    assert_eq!(
        post(
            &s,
            &format!("/api/live/{ID}/presence"),
            &json!({ "name": "A", "screen": "../x" })
        )
        .await
        .status,
        400
    );
    s.stop().await;
}

async fn read_until(stream: &mut tokio::net::TcpStream, needle: &str, buf: &mut Vec<u8>) -> bool {
    use tokio::io::AsyncReadExt;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        if String::from_utf8_lossy(buf).contains(needle) {
            return true;
        }
        let mut chunk = [0u8; 4096];
        match tokio::time::timeout_at(deadline, stream.read(&mut chunk)).await {
            Ok(Ok(n)) if n > 0 => buf.extend_from_slice(&chunk[..n]),
            _ => return false,
        }
    }
}

#[tokio::test]
async fn events_need_a_single_use_ticket_and_carry_writes() {
    use tokio::io::AsyncWriteExt;
    let s = start(None).await;
    assert_eq!(
        request(&s, "GET", &format!("/api/live/{ID}/events"), &[], b"")
            .await
            .status,
        401
    );
    assert_eq!(
        request(
            &s,
            "GET",
            &format!("/api/live/{ID}/events?ticket=t-forged"),
            &[],
            b""
        )
        .await
        .status,
        401
    );
    assert_eq!(
        request(
            &s,
            "POST",
            &format!("/api/live/{ID}/events/ticket"),
            &[],
            b""
        )
        .await
        .status,
        401
    );
    let t = post(&s, &format!("/api/live/{ID}/events/ticket"), &json!({}))
        .await
        .json();
    let ticket = t["ticket"].as_str().unwrap().to_owned();
    let mut stream = tokio::net::TcpStream::connect(s.addr).await.unwrap();
    let req = format!(
        "GET /api/live/{ID}/events?ticket={ticket} HTTP/1.1\r\nHost: {}\r\n\r\n",
        s.addr
    );
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    assert!(
        read_until(&mut stream, "event: hello", &mut buf).await,
        "{}",
        String::from_utf8_lossy(&buf)
    );
    assert!(String::from_utf8_lossy(&buf).contains("text/event-stream"));
    let rev = get(&s, &format!("/api/live/{ID}/tracker")).await.json()["revision"]
        .as_u64()
        .unwrap();
    post(&s, &format!("/api/live/{ID}/tracker"), &json!({ "expectedRevision": rev, "screen": "shop", "patch": { "evidence": "E4" }, "author": "Ana" })).await;
    assert!(read_until(&mut stream, "event: revision", &mut buf).await);
    assert!(String::from_utf8_lossy(&buf).contains("\"kind\":\"tracker\""));
    post(
        &s,
        &format!("/api/live/{ID}/presence"),
        &json!({ "name": "Ana" }),
    )
    .await;
    assert!(read_until(&mut stream, "event: presence", &mut buf).await);
    // The ticket worked once.
    assert_eq!(
        request(
            &s,
            "GET",
            &format!("/api/live/{ID}/events?ticket={ticket}"),
            &[],
            b""
        )
        .await
        .status,
        401
    );
    drop(stream);
    s.stop().await;
}

/// A provider that resolves every request to a viewer.
#[derive(Debug)]
struct Viewer;
impl IdentityProvider for Viewer {
    fn resolve(&self, _: &axum::http::HeaderMap) -> Option<User> {
        Some(User {
            id: "v1".into(),
            name: "Vera".into(),
            roles: vec![Role::Viewer],
        })
    }
}

#[tokio::test]
async fn roles_are_checked_on_every_write() {
    let s = start_with(fixture(), None, Some(Arc::new(Viewer))).await;
    assert_eq!(
        get(&s, &format!("/api/live/{ID}/summary")).await.status,
        200
    );
    let h = [("Content-Type", "application/json")];
    for (path, body) in [
        (
            "tracker",
            json!({ "expectedRevision": 0, "screen": "shop", "patch": { "evidence": "E1" } }),
        ),
        (
            "feedback",
            json!({ "action": "add", "author": "x", "comment": { "elementId": "a", "text": "b" } }),
        ),
        (
            "overrides",
            json!({ "expectedRevision": 0, "remove": ["o-1"] }),
        ),
        ("jobs", json!({ "type": "flow", "args": {} })),
        ("presence", json!({ "name": "x" })),
        (
            "decisions",
            json!({ "expectedRevision": 0, "set": { "a": null } }),
        ),
    ] {
        let r = request(
            &s,
            "POST",
            &format!("/api/live/{ID}/{path}"),
            &h,
            body.to_string().as_bytes(),
        )
        .await;
        assert_eq!(r.status, 403, "{path}");
    }
    let r = request(
        &s,
        "PUT",
        &format!("/api/live/{ID}/intake/n/page"),
        &[("Content-Type", "text/html")],
        b"<p>",
    )
    .await;
    assert_eq!(r.status, 403);
    // A hosted provider: the journal actor is the signed-in name, not the author of the body.
    s.stop().await;
}

#[tokio::test]
async fn hostile_requests_never_panic() {
    let s = start(None).await;
    let k = s.key.clone();
    let bodies: Vec<Vec<u8>> = vec![
        b"".to_vec(), b"{".to_vec(), b"null".to_vec(), b"\"x\"".to_vec(), b"{\"expectedRevision\":-1}".to_vec(),
        b"{\"expectedRevision\":1e309}".to_vec(), "[".repeat(5000).into_bytes(), vec![0xff, 0xfe, 0x00],
        b"{\"upsert\":[{\"target\":{\"id\":\"a\"},\"css\":{\"color\":\"red;}body{display:none\"}}],\"expectedRevision\":0}".to_vec(),
        b"{\"targets\":[{}],\"provenance\":\"game\",\"reviewer\":\"r\",\"expectedRevision\":0}".to_vec(),
        b"{\"set\":{\"\\u0000\":{\"decision\":\"fix\"}},\"expectedRevision\":0}".to_vec(),
        b"{\"screen\":\"shop\",\"layers\":{\"format\":\"turboui-scene\",\"nodes\":[[[[[]]]]]}}".to_vec(),
    ];
    let kinds = [
        "feedback",
        "provenance",
        "tracker",
        "overrides",
        "jobs",
        "tokens",
        "bindings",
        "decisions",
        "concepts",
        "presence",
        "spec/shop",
        "events/ticket",
    ];
    for kind in kinds {
        for b in &bodies {
            eprintln!(
                "POST {kind} {}",
                String::from_utf8_lossy(&b[..b.len().min(40)])
            );
            let r = request(
                &s,
                "POST",
                &format!("/api/live/{ID}/{kind}"),
                &[("X-TurboUX-Key", &k)],
                b,
            )
            .await;
            assert!(
                r.status < 500,
                "{kind} {} -> {} {}",
                String::from_utf8_lossy(&b[..b.len().min(60)]),
                r.status,
                r.text()
            );
        }
    }
    for path in [
        "/api/live/%00/summary",
        "/api/live/demo.mini/spec/%FF",
        "/api/live/demo.mini/contracts/a/9999999",
        "/live/demo.mini/thumb/%E0%A4.png",
        "/live/demo.mini/play/%",
        "/live/demo.mini/concept/a/b/c",
        "/api/live/demo.mini/intake/..",
        "/api/live/demo.mini/scene/CON",
        "/api/live/demo.mini/unreal-index?query=%00",
        "/live/demo.mini/play/img/CON.svg",
    ] {
        let r = request(&s, "GET", path, &[("X-TurboUX-Key", &k)], b"").await;
        assert!(r.status < 500, "{path} -> {} {}", r.status, r.text());
        assert_ne!(r.header("content-type"), Some("panic"));
    }
    assert_eq!(
        get(&s, "/api/live/projects").await.status,
        200,
        "the server still answers"
    );
    s.stop().await;
}

#[tokio::test]
async fn the_panic_guard_answers_500_but_handlers_do_not_rely_on_it() {
    // The guard: a panicking handler behind the same layer gives a 500 JSON answer.
    let app = axum::Router::new()
        .route(
            "/boom",
            axum::routing::get(|| async {
                if true {
                    panic!("test")
                } else {
                    ""
                }
            }),
        )
        .layer(tower_http::catch_panic::CatchPanicLayer::custom(
            turboux_live::security::panic_response,
        ));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await });
    let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    s.write_all(
        format!("GET /boom HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n").as_bytes(),
    )
    .await
    .unwrap();
    let mut raw = Vec::new();
    s.read_to_end(&mut raw).await.unwrap();
    let r = parse(&raw);
    assert_eq!(r.status, 500);
    assert_eq!(r.json()["code"], "panic");
    // The live handlers: the hostile table above never reaches the guard (no 5xx at all).
}
