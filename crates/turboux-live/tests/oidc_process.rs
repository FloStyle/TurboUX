//! The `turboux-live` binary in hosted mode, configured by the environment only, through a
//! full sign-in flow with refusals. Then no secret value (client secret, codes, tokens,
//! cookies, CSRF token, state) may appear in the process output or in the audit log.
//!
//! Port: 4471 (the range of this work is 4471 to 4479).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;
mod oidc_common;

use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use oidc_common::*;
use serde_json::json;

const PORT: u16 = 4471;

/// Stops the child process by its handle when the test ends early (a failed assertion).
struct Child(std::process::Child);

impl Drop for Child {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

fn pump(mut from: impl Read + Send + 'static, into: Arc<Mutex<Vec<u8>>>) {
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n) = from.read(&mut buf) {
            if n == 0 {
                break;
            }
            into.lock().unwrap().extend_from_slice(&buf[..n]);
        }
    });
}

#[tokio::test]
async fn no_secret_reaches_the_logs_or_the_audit() {
    let mock = Mock::start(Alg::Es256).await;
    let project = common::fixture();
    let data = temp("process");
    let secret_file = data.join("client-secret.txt");
    std::fs::write(&secret_file, format!("{}\n", mock.state.secret)).unwrap();
    let origin = format!("http://127.0.0.1:{PORT}");
    let role_map = json!({ "roles": { "TurboUX.Editor": "editor" } }).to_string();
    let mut child = Child(
        Command::new(env!("CARGO_BIN_EXE_turboux-live"))
            .args([
                "--project",
                project.to_str().unwrap(),
                "--port",
                &PORT.to_string(),
                "--host",
                "127.0.0.1",
                "--data-root",
                data.to_str().unwrap(),
                "--stop-on-stdin-eof",
            ])
            .env("TURBOUX_AUTH", "oidc")
            .env("TURBOUX_PUBLIC_URL", &origin)
            .env("TURBOUX_OIDC_ISSUER", &mock.issuer)
            .env("TURBOUX_OIDC_CLIENT_ID", CLIENT_ID)
            .env("TURBOUX_OIDC_CLIENT_SECRET_FILE", &secret_file)
            .env("TURBOUX_ROLE_MAP", &role_map)
            .env("TURBOUX_SESSION_REAUTH_SECONDS", "60")
            .env_remove("TURBOUX_OIDC_CLIENT_SECRET")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let out = Arc::new(Mutex::new(Vec::new()));
    pump(child.0.stdout.take().unwrap(), out.clone());
    pump(child.0.stderr.take().unwrap(), out.clone());
    let started = std::time::Instant::now();
    while !String::from_utf8_lossy(&out.lock().unwrap()).contains("TurboUX live") {
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "no start line: {}",
            String::from_utf8_lossy(&out.lock().unwrap())
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let addr: std::net::SocketAddr = format!("127.0.0.1:{PORT}").parse().unwrap();
    let mut b = Browser {
        addr,
        host: addr.to_string(),
        origin: origin.clone(),
        jar: Default::default(),
    };
    let mut seen: Vec<String> = Vec::new();

    // A refused sign-in (bad signature), then a good one.
    mock.state.set(|m| m.fault = Fault::BadSignature);
    let r = b.sign_in(&mock, None).await;
    assert_ne!(r.status, 303);
    mock.state.set(|m| m.fault = Fault::None);
    let login = b.get("/auth/login").await;
    let loc = login.header("location").unwrap().to_owned();
    for kv in loc.split(['?', '&']) {
        for key in ["state=", "nonce="] {
            if let Some(v) = kv.strip_prefix(key) {
                seen.push(v.to_owned());
            }
        }
    }
    seen.push(b.jar["__Host-turboux_login"].clone());
    let cb = b.follow_provider(&mock, &login).await;
    assert_eq!(cb.status, 303, "{}", cb.text());
    seen.push(b.jar["__Host-turboux_session"].clone());
    let csrf = b.csrf().await;
    seen.push(csrf.clone());

    // A read, a refused write (no CSRF token), a write, the sign-out.
    assert_eq!(b.get("/api/live/projects").await.status, 200);
    let body = json!({ "expectedRevision": 0, "screen": "shop", "patch": { "evidence": "E2" } });
    assert_eq!(
        b.send(
            "POST",
            "/api/live/demo.mini/tracker",
            &[("Content-Type", "application/json")],
            body.to_string().as_bytes()
        )
        .await
        .status,
        403
    );
    let rev = b.get("/api/live/demo.mini/tracker").await.json()["revision"]
        .as_u64()
        .unwrap();
    let body = json!({ "expectedRevision": rev, "screen": "shop", "patch": { "evidence": "E2" } });
    assert_eq!(
        b.post_json("/api/live/demo.mini/tracker", &csrf, &body)
            .await
            .status,
        200
    );
    assert_eq!(
        b.send("POST", "/auth/logout", &[("X-TurboUX-CSRF", &csrf)], b"")
            .await
            .status,
        200
    );

    // Stop the process cleanly: the standard input closes.
    drop(child.0.stdin.take());
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    loop {
        if child.0.try_wait().unwrap().is_some() {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "the process did not stop"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;

    let output = String::from_utf8_lossy(&out.lock().unwrap()).into_owned();
    let audit = std::fs::read_to_string(data.join("audit").join("auth.jsonl")).unwrap();
    let project_audit =
        std::fs::read_to_string(project.join(".turboux/audit.jsonl")).unwrap_or_default();
    let journal = std::fs::read_to_string(project.join("journal.jsonl")).unwrap_or_default();
    seen.extend(mock.state.handed_out.lock().unwrap().iter().cloned());
    assert!(seen.len() >= 8, "{}", seen.len());
    for value in &seen {
        for (name, text) in [
            ("process output", &output),
            ("audit log", &audit),
            ("project audit", &project_audit),
            ("journal", &journal),
        ] {
            assert!(
                !text.contains(value.as_str()),
                "a secret value is in the {name}"
            );
        }
    }
    // The audit has the events, with reason classes.
    for needle in [
        "\"event\":\"sign_in_refused\"",
        "\"reason\":\"signature\"",
        "\"event\":\"sign_in\"",
        "\"event\":\"request_refused\"",
        "\"event\":\"write\"",
        "\"event\":\"sign_out\"",
    ] {
        assert!(audit.contains(needle), "{needle} in the audit log");
    }
    mock.stop().await;
    let _ = std::fs::remove_dir_all(&project);
    let _ = std::fs::remove_dir_all(&data);
}
