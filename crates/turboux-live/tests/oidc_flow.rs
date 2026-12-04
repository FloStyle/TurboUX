//! Hosted sign-in against the in-process mock provider: the full flow, every token fault,
//! open redirects, session fixation, cookies, expiry, CSRF, cross-site requests, roles, groups
//! overage, key rotation and refresh.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

mod common;
mod oidc_common;

use std::time::Duration;

use oidc_common::*;
use serde_json::{json, Value};

const TRACKER: &str = "/api/live/demo.mini/tracker";
const FEEDBACK: &str = "/api/live/demo.mini/feedback";
const JOBS: &str = "/api/live/demo.mini/jobs";

fn session_cookie(r: &Reply) -> Option<String> {
    set_cookies(r)
        .into_iter()
        .find(|c| c.starts_with("__Host-turboux_session=") && !c.contains("Max-Age=0"))
}

async fn tracker_write(b: &mut Browser, csrf: &str) -> Reply {
    let rev = b.get(TRACKER).await.json()["revision"]
        .as_u64()
        .unwrap_or(0);
    b.post_json(
        TRACKER,
        csrf,
        &json!({ "expectedRevision": rev, "screen": "shop", "patch": { "evidence": "E2" } }),
    )
    .await
}

fn feedback_body() -> Value {
    json!({ "action": "add", "author": "x", "comment": { "elementId": "a", "text": "b" } })
}

#[tokio::test]
async fn the_full_flow_signs_in_reads_writes_and_signs_out() {
    let h = hosted(Alg::Es256, |_| {}).await;
    let mut b = h.browser();

    // Not signed in: an API call gets 401, a page gets a redirect to the sign-in.
    assert_eq!(b.get("/api/live/projects").await.status, 401);
    let page = b
        .send(
            "GET",
            "/live/demo.mini/play/",
            &[("Accept", "text/html")],
            b"",
        )
        .await;
    assert_eq!(page.status, 302);
    assert_eq!(
        page.header("location"),
        Some("/auth/login?return_to=%2Flive%2Fdemo.mini%2Fplay%2F")
    );

    // Sign-in.
    let login = b
        .get("/auth/login?return_to=%2Flive%2Fdemo.mini%2Fplay%2F")
        .await;
    assert_eq!(login.status, 302);
    let to = login.header("location").unwrap();
    for part in [
        "response_type=code",
        "code_challenge_method=S256",
        "code_challenge=",
        "nonce=",
        "state=",
        &format!(
            "redirect_uri={}",
            turboux_live::oidc::util::url_encode(&format!("{}/auth/callback", h.origin))
        ),
    ] {
        assert!(to.contains(part), "{part} in {to}");
    }
    let login_cookie = set_cookies(&login)
        .into_iter()
        .find(|c| c.starts_with("__Host-turboux_login="))
        .unwrap();
    for flag in [
        "Secure",
        "HttpOnly",
        "SameSite=Lax",
        "Path=/",
        "Max-Age=600",
    ] {
        assert!(login_cookie.contains(flag), "{flag}: {login_cookie}");
    }
    let cb = b.follow_provider(&h.mock, &login).await;
    assert_eq!(cb.status, 303, "{}", cb.text());
    assert_eq!(
        cb.header("location").map(str::to_owned),
        Some(format!("{}/live/demo.mini/play/", h.origin))
    );
    let cookie = session_cookie(&cb).unwrap();
    for flag in ["Secure", "HttpOnly", "SameSite=Lax", "Path=/"] {
        assert!(cookie.contains(flag), "{flag}: {cookie}");
    }
    assert!(!cookie.to_ascii_lowercase().contains("domain="));
    let sid = b.jar["__Host-turboux_session"].clone();
    assert_eq!(sid.len(), 43, "256 bits, base64url");
    assert!(
        !b.jar.contains_key("__Host-turboux_login"),
        "the binding cookie is cleared"
    );

    // Session: the user, the roles, the CSRF token, never a key.
    let s = b.get("/api/session").await;
    assert_eq!(s.status, 200);
    let v = s.json();
    assert_eq!(v["user"]["id"], "tenant-1:oid-1");
    assert_eq!(v["user"]["name"], "Test User");
    assert_eq!(v["roles"], json!(["editor"]));
    assert_eq!(v["mode"], "oidc");
    assert!(v.get("key").is_none());
    let csrf = v["csrf"].as_str().unwrap().to_owned();
    assert_eq!(s.header("cache-control"), Some("no-store"));

    // A read, a write.
    assert_eq!(b.get("/api/live/projects").await.status, 200);
    std::fs::create_dir_all(h.project.join("img")).unwrap();
    std::fs::write(h.project.join("img/a.svg"), "<svg/>").unwrap();
    assert_eq!(b.get("/live/demo.mini/play/img/a.svg").await.status, 200);
    let w = tracker_write(&mut b, &csrf).await;
    assert_eq!(w.status, 200, "{}", w.text());
    let journal = common::journal(&h.project);
    assert_eq!(
        journal.last().unwrap()["actor"],
        "Test User",
        "the actor is the signed-in user"
    );
    let project_audit =
        std::fs::read_to_string(h.project.join(".turboux/audit.jsonl")).unwrap_or_default();
    assert!(project_audit.contains("tenant-1:oid-1"));

    // Sign-out: server-side revocation, RP-initiated logout.
    let out = b
        .send("POST", "/auth/logout", &[("X-TurboUX-CSRF", &csrf)], b"")
        .await;
    assert_eq!(out.status, 200, "{}", out.text());
    let redirect = out.json()["redirect"].as_str().unwrap().to_owned();
    assert!(redirect.starts_with(&format!("{}/logout?", h.mock.issuer)));
    assert!(redirect.contains("post_logout_redirect_uri="));
    assert!(!b.jar.contains_key("__Host-turboux_session"));
    assert_eq!(tracker_write(&mut b, &csrf).await.status, 401);
    // The old cookie value is dead on the server too.
    b.jar.insert("__Host-turboux_session".into(), sid);
    assert_eq!(b.get("/api/live/projects").await.status, 401);

    let events: Vec<String> = h
        .audit()
        .iter()
        .map(|l| l["event"].as_str().unwrap().to_owned())
        .collect();
    for e in ["sign_in", "write", "sign_out"] {
        assert!(events.iter().any(|x| x == e), "{e} in {events:?}");
    }
    let write = h
        .audit()
        .into_iter()
        .find(|l| l["event"] == "write")
        .unwrap();
    assert_eq!(write["user"], "tenant-1:oid-1");
    assert_eq!(write["path"], TRACKER);
    assert_eq!(write["status"], 200);
    h.stop().await;
}

#[tokio::test]
async fn every_token_fault_is_refused_with_its_reason() {
    let h = hosted(Alg::Rs256, |_| {}).await;
    let cases = [
        (Fault::WrongIssuer, "issuer"),
        (Fault::WrongAudience, "audience"),
        (Fault::Expired, "expired"),
        (Fault::NotYetValid, "not_yet_valid"),
        (Fault::BadSignature, "signature"),
        (Fault::AlgNone, "algorithm"),
        (Fault::HmacWithPublicKey, "algorithm"),
        (Fault::NonceMismatch, "nonce"),
        (Fault::ExtraAudienceNoAzp, "azp"),
        (Fault::UnknownKid, "unknown_key"),
        (Fault::SlowToken, "provider_timeout"),
        (Fault::OversizedToken, "provider_oversized"),
        (Fault::CallbackIss, "callback_issuer"),
        (Fault::Denied, "provider_error"),
    ];
    for (fault, reason) in cases {
        h.mock.state.set(|b| b.fault = fault.clone());
        let mut b = h.browser();
        let r = b.sign_in(&h.mock, None).await;
        assert_ne!(r.status, 303, "{fault:?} must not sign in");
        assert!(session_cookie(&r).is_none(), "{fault:?}");
        assert_eq!(
            h.refusals().last().map(String::as_str),
            Some(reason),
            "{fault:?}"
        );
        assert_eq!(b.get("/api/live/projects").await.status, 401);
    }
    // The faults leave the service working.
    h.mock.state.set(|b| b.fault = Fault::None);
    assert_eq!(h.browser().sign_in(&h.mock, None).await.status, 303);
    h.stop().await;
}

#[tokio::test]
async fn provider_faults_at_start_are_refused() {
    let h = hosted_with(
        Alg::Es256,
        |m| m.set(|b| b.fault = Fault::DiscoveryIssuer),
        |_| {},
    )
    .await;
    let r = h.browser().get("/auth/login").await;
    assert_eq!(r.status, 502);
    assert_eq!(h.refusals().last().map(String::as_str), Some("metadata"));
    assert_eq!(h.browser().get("/readyz").await.status, 503);
    h.stop().await;

    let h = hosted_with(
        Alg::Es256,
        |m| m.set(|b| b.fault = Fault::OversizedJwks),
        |_| {},
    )
    .await;
    let r = h.browser().sign_in(&h.mock, None).await;
    assert_ne!(r.status, 303);
    assert_eq!(
        h.refusals().last().map(String::as_str),
        Some("provider_oversized")
    );
    assert_eq!(h.browser().get("/readyz").await.status, 200);
    h.stop().await;
}

#[tokio::test]
async fn codes_and_states_work_once() {
    let h = hosted(Alg::Es256, |_| {}).await;
    let mut b = h.browser();
    let login = b.get("/auth/login").await;
    let at = login
        .header("location")
        .unwrap()
        .strip_prefix(&h.mock.issuer)
        .unwrap()
        .to_owned();
    let a = raw(h.mock.addr, &h.mock.addr.to_string(), "GET", &at, &[], b"").await;
    let callback = a
        .header("location")
        .unwrap()
        .strip_prefix(&h.origin)
        .unwrap()
        .to_owned();
    let binding = b.jar["__Host-turboux_login"].clone();
    assert_eq!(b.get(&callback).await.status, 303);
    // The same callback again: the state is used.
    b.jar.insert("__Host-turboux_login".into(), binding);
    assert_ne!(b.get(&callback).await.status, 303);
    assert_eq!(
        h.refusals().last().map(String::as_str),
        Some("unknown_state")
    );

    // The old code with a new state: the provider refuses the replayed code.
    let mut c = h.browser();
    let login2 = c.get("/auth/login").await;
    let loc = login2.header("location").unwrap().to_owned();
    let state = loc
        .split(['?', '&'])
        .find_map(|kv| kv.strip_prefix("state="))
        .unwrap()
        .to_owned();
    let code = callback
        .split(['?', '&'])
        .find_map(|kv| kv.strip_prefix("code="))
        .unwrap()
        .to_owned();
    let replay = format!("/auth/callback?code={code}&state={state}");
    let r = c.get(&replay).await;
    assert_ne!(r.status, 303);
    assert_eq!(
        h.refusals().last().map(String::as_str),
        Some("token_exchange")
    );

    // A callback from another browser (no binding cookie): login CSRF is refused.
    let mut victim = h.browser();
    let mut attacker = h.browser();
    let l = attacker.get("/auth/login").await;
    let at = l
        .header("location")
        .unwrap()
        .strip_prefix(&h.mock.issuer)
        .unwrap()
        .to_owned();
    let a = raw(h.mock.addr, &h.mock.addr.to_string(), "GET", &at, &[], b"").await;
    let cb = a
        .header("location")
        .unwrap()
        .strip_prefix(&h.origin)
        .unwrap()
        .to_owned();
    assert_ne!(victim.get(&cb).await.status, 303);
    assert_eq!(
        h.refusals().last().map(String::as_str),
        Some("login_binding")
    );
    h.stop().await;
}

#[tokio::test]
async fn return_to_never_leaves_the_service() {
    let h = hosted(Alg::Es256, |_| {}).await;
    for bad in [
        "//evil.example/x",
        "https://evil.example/x",
        "/\\evil.example",
        "\\\\evil.example",
        "http:evil.example",
        "evil.example",
        "/auth/login",
        "/%0d%0aSet-Cookie:x=1",
        "javascript:alert(1)",
    ] {
        let mut b = h.browser();
        let r = b
            .get(&format!(
                "/auth/login?return_to={}",
                turboux_live::oidc::util::url_encode(bad)
            ))
            .await;
        if r.status == 302 {
            // Accepted only as a same-origin path: the final redirect stays on the service.
            let cb = b.follow_provider(&h.mock, &r).await;
            let loc = cb.header("location").unwrap();
            assert!(loc.starts_with(&format!("{}/", h.origin)), "{bad} -> {loc}");
            assert!(!loc[h.origin.len()..].starts_with("//"), "{bad} -> {loc}");
        } else {
            assert_eq!(r.status, 400, "{bad}");
            assert_eq!(h.refusals().last().map(String::as_str), Some("return_to"));
        }
    }
    // The gate does not build a sign-in link from a path that is not a same-origin path.
    let r = h
        .browser()
        .send("GET", "//evil.example/x", &[("Accept", "text/html")], b"")
        .await;
    assert!(
        r.status == 401 || r.header("location") == Some("/auth/login"),
        "{} {:?}",
        r.status,
        r.header("location")
    );
    h.stop().await;
}

#[tokio::test]
async fn a_planted_session_cookie_is_never_adopted() {
    let h = hosted(Alg::Es256, |_| {}).await;
    // A value chosen by an attacker is not a session.
    let mut v = h.browser();
    let forged = "A".repeat(43);
    v.jar
        .insert("__Host-turboux_session".into(), forged.clone());
    assert_eq!(v.get("/api/live/projects").await.status, 401);
    assert_eq!(v.sign_in(&h.mock, None).await.status, 303);
    assert_ne!(v.jar["__Host-turboux_session"], forged);

    // A real session of the attacker, planted in the victim browser before the sign-in, is
    // revoked by the sign-in: the attacker cannot ride the victim session.
    let mut attacker = h.browser();
    assert_eq!(attacker.sign_in(&h.mock, None).await.status, 303);
    let planted = attacker.jar["__Host-turboux_session"].clone();
    let mut victim = h.browser();
    victim
        .jar
        .insert("__Host-turboux_session".into(), planted.clone());
    assert_eq!(victim.sign_in(&h.mock, None).await.status, 303);
    assert_ne!(victim.jar["__Host-turboux_session"], planted);
    assert_eq!(attacker.get("/api/live/projects").await.status, 401);
    assert_eq!(victim.get("/api/live/projects").await.status, 200);
    h.stop().await;
}

#[tokio::test]
async fn sessions_end_after_the_idle_and_the_absolute_time() {
    let h = hosted(Alg::Es256, |c| {
        c.session_idle = Duration::from_secs(2);
        c.session_absolute = Duration::from_secs(60);
    })
    .await;
    let mut b = h.browser();
    assert_eq!(b.sign_in(&h.mock, None).await.status, 303);
    assert_eq!(b.get("/api/live/projects").await.status, 200);
    tokio::time::sleep(Duration::from_millis(3100)).await;
    assert_eq!(b.get("/api/live/projects").await.status, 401);
    let end = h
        .audit()
        .into_iter()
        .find(|l| l["event"] == "session_end")
        .unwrap();
    assert_eq!(end["reason"], "idle");
    h.stop().await;

    let h = hosted(Alg::Es256, |c| {
        c.session_idle = Duration::from_secs(2);
        c.session_absolute = Duration::from_secs(4);
    })
    .await;
    let mut b = h.browser();
    assert_eq!(b.sign_in(&h.mock, None).await.status, 303);
    // Activity keeps the idle time away, not the absolute time.
    let mut last = 200;
    for _ in 0..12 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        last = b.get("/api/live/projects").await.status;
        if last == 401 {
            break;
        }
    }
    assert_eq!(last, 401);
    let end = h
        .audit()
        .into_iter()
        .find(|l| l["event"] == "session_end")
        .unwrap();
    assert_eq!(end["reason"], "absolute");
    h.stop().await;
}

#[tokio::test]
async fn writes_need_the_csrf_token_and_the_service_origin() {
    let h = hosted(Alg::Es256, |_| {}).await;
    let mut b = h.browser();
    assert_eq!(b.sign_in(&h.mock, None).await.status, 303);
    let csrf = b.csrf().await;
    let body = json!({ "expectedRevision": 0, "screen": "shop", "patch": { "evidence": "E2" } })
        .to_string();
    let ct = ("Content-Type", "application/json");

    let r = b.send("POST", TRACKER, &[ct], body.as_bytes()).await;
    assert_eq!(
        (r.status, r.json()["code"].clone()),
        (403, json!("csrf")),
        "missing"
    );
    let r = b
        .send(
            "POST",
            TRACKER,
            &[ct, ("X-TurboUX-CSRF", "wrong")],
            body.as_bytes(),
        )
        .await;
    assert_eq!(r.status, 403, "wrong");
    let r = b
        .send(
            "POST",
            TRACKER,
            &[ct, ("X-TurboUX-CSRF", &csrf), ("X-TurboUX-CSRF", &csrf)],
            body.as_bytes(),
        )
        .await;
    assert_eq!(r.status, 403, "two tokens");

    // The token of another session does not work in this one.
    let mut other = h.browser();
    assert_eq!(other.sign_in(&h.mock, None).await.status, 303);
    let other_csrf = other.csrf().await;
    let r = b
        .send(
            "POST",
            TRACKER,
            &[ct, ("X-TurboUX-CSRF", &other_csrf)],
            body.as_bytes(),
        )
        .await;
    assert_eq!(r.status, 403, "token of another session");

    // Cross-site: another Origin, a cross-site fetch, no origin information at all.
    let r = b
        .send(
            "POST",
            TRACKER,
            &[
                ct,
                ("X-TurboUX-CSRF", &csrf),
                ("Origin", "https://evil.example"),
            ],
            body.as_bytes(),
        )
        .await;
    assert_eq!(r.status, 403, "foreign origin");
    let r = b
        .send(
            "POST",
            TRACKER,
            &[
                ct,
                ("X-TurboUX-CSRF", &csrf),
                ("Sec-Fetch-Site", "cross-site"),
            ],
            body.as_bytes(),
        )
        .await;
    assert_eq!(r.status, 403, "cross-site fetch");
    let r = raw(
        h.addr,
        &h.addr.to_string(),
        "POST",
        TRACKER,
        &[
            ct,
            ("X-TurboUX-CSRF", &csrf),
            ("Cookie", &b.cookie_header()),
        ],
        body.as_bytes(),
    )
    .await;
    assert_eq!(r.status, 403, "no Origin and no Sec-Fetch-Site");
    let r = raw(
        h.addr,
        &h.addr.to_string(),
        "POST",
        TRACKER,
        &[
            ct,
            ("X-TurboUX-CSRF", &csrf),
            ("Cookie", &b.cookie_header()),
            ("Sec-Fetch-Site", "same-origin"),
        ],
        body.as_bytes(),
    )
    .await;
    assert_ne!(
        r.status,
        403,
        "same-origin fetch with the token: {}",
        r.text()
    );
    // Logout needs the token too.
    let r = b.send("POST", "/auth/logout", &[], b"").await;
    assert_eq!(r.status, 403);
    assert_eq!(
        b.get("/api/live/projects").await.status,
        200,
        "still signed in"
    );

    let refused: Vec<Value> = h
        .audit()
        .into_iter()
        .filter(|l| l["event"] == "request_refused")
        .collect();
    assert!(refused.iter().any(|l| l["reason"] == "csrf"));
    assert!(refused.iter().any(|l| l["reason"] == "origin"));
    h.stop().await;
}

async fn as_role(h: &Hosted, role: &str) -> (Browser, String) {
    h.mock.state.set(|b| {
        b.claims = json!({ "sub": format!("sub-{role}"), "name": role, "roles": [role] });
    });
    let mut b = h.browser();
    assert_eq!(b.sign_in(&h.mock, None).await.status, 303, "{role}");
    let csrf = b.csrf().await;
    (b, csrf)
}

#[tokio::test]
async fn roles_limit_what_each_user_can_do() {
    let h = hosted(Alg::Es256, |_| {}).await;
    let sync = json!({ "type": "sync", "args": {} });

    let (mut v, c) = as_role(&h, "TurboUX.Viewer").await;
    assert_eq!(v.get("/api/live/projects").await.status, 200);
    assert_eq!(
        v.post_json(FEEDBACK, &c, &feedback_body()).await.status,
        403
    );
    assert_eq!(tracker_write(&mut v, &c).await.status, 403);

    let (mut cm, c) = as_role(&h, "TurboUX.Commenter").await;
    let r = cm.post_json(FEEDBACK, &c, &feedback_body()).await;
    assert_eq!(r.status, 200, "{}", r.text());
    assert_eq!(tracker_write(&mut cm, &c).await.status, 403);

    let (mut e, c) = as_role(&h, "TurboUX.Editor").await;
    assert_eq!(tracker_write(&mut e, &c).await.status, 200);
    assert_eq!(
        e.post_json(JOBS, &c, &sync).await.status,
        403,
        "owner-only job"
    );

    let (mut o, c) = as_role(&h, "TurboUX.Owner").await;
    let r = o.post_json(JOBS, &c, &sync).await;
    assert!(
        r.status != 401 && r.status != 403,
        "the owner passes the role check: {} {}",
        r.status,
        r.text()
    );

    // No mapped role: no session, a 403 page.
    h.mock
        .state
        .set(|b| b.claims = json!({ "sub": "nobody", "roles": ["Other"] }));
    let mut n = h.browser();
    let r = n.sign_in(&h.mock, None).await;
    assert_eq!(r.status, 403);
    assert!(r.text().contains("no TurboUX role"));
    assert_eq!(h.refusals().last().map(String::as_str), Some("no_role"));
    assert_eq!(n.get("/api/live/projects").await.status, 401);

    // Groups map too.
    h.mock
        .state
        .set(|b| b.claims = json!({ "sub": "g", "groups": ["group-editors"] }));
    let mut g = h.browser();
    assert_eq!(g.sign_in(&h.mock, None).await.status, 303);
    assert_eq!(
        g.get("/api/session").await.json()["roles"],
        json!(["editor"])
    );

    // A role change between two sign-ins of one user is in the audit log.
    h.mock.state.set(|b| {
        b.claims = json!({ "sub": "sub-TurboUX.Viewer", "name": "v", "roles": ["TurboUX.Owner"] })
    });
    assert_eq!(h.browser().sign_in(&h.mock, None).await.status, 303);
    let change = h
        .audit()
        .into_iter()
        .find(|l| l["event"] == "role_change")
        .unwrap();
    assert_eq!(change["user"], "sub-TurboUX.Viewer");
    assert_eq!(change["from"], json!(["viewer"]));
    assert_eq!(change["to"], json!(["owner"]));
    h.stop().await;
}

#[tokio::test]
async fn a_default_role_lets_unmapped_users_read() {
    let h = hosted(Alg::Es256, |c| {
        c.role_map.default = Some(turboux_live::Role::Viewer);
    })
    .await;
    h.mock.state.set(|b| b.claims = json!({ "sub": "plain" }));
    let mut b = h.browser();
    assert_eq!(b.sign_in(&h.mock, None).await.status, 303);
    let csrf = b.csrf().await;
    assert_eq!(b.get("/api/live/projects").await.status, 200);
    assert_eq!(
        b.post_json(FEEDBACK, &csrf, &feedback_body()).await.status,
        403
    );
    h.stop().await;
}

#[tokio::test]
async fn groups_overage_is_refused_with_advice_for_the_administrator() {
    let h = hosted(Alg::Es256, |_| {}).await;
    h.mock.state.set(|b| {
        b.claims = json!({ "sub": "many-groups", "roles": ["TurboUX.Editor"],
            "_claim_names": { "groups": "src1" },
            "_claim_sources": { "src1": { "endpoint": "https://graph.example/v1/users/x/getMemberObjects" } } });
    });
    let mut b = h.browser();
    let r = b.sign_in(&h.mock, None).await;
    assert_eq!(r.status, 403);
    let text = r.text();
    assert!(text.contains("groups overage"), "{text}");
    assert!(text.contains("roles claim"), "{text}");
    assert_eq!(
        h.refusals().last().map(String::as_str),
        Some("groups_overage")
    );
    assert_eq!(b.get("/api/live/projects").await.status, 401);
    h.stop().await;
}

#[tokio::test]
async fn a_rotated_key_is_fetched_once_and_the_fetch_rate_is_limited() {
    let h = hosted(Alg::Es256, |_| {}).await;
    assert_eq!(h.browser().sign_in(&h.mock, None).await.status, 303);
    let before = *h.mock.state.jwks_fetches.lock().unwrap();
    h.mock.state.rotate(Alg::Rs256);
    assert_eq!(h.browser().sign_in(&h.mock, None).await.status, 303);
    assert_eq!(*h.mock.state.jwks_fetches.lock().unwrap(), before + 1);
    assert_eq!(h.browser().sign_in(&h.mock, None).await.status, 303);
    assert_eq!(
        *h.mock.state.jwks_fetches.lock().unwrap(),
        before + 1,
        "the cached set serves the known key"
    );
    h.stop().await;

    // With a minimum refresh time, a token with an unknown key cannot force a new fetch.
    let h = hosted(Alg::Es256, |c| {
        c.jwks_min_refresh = Duration::from_secs(600)
    })
    .await;
    assert_eq!(h.browser().sign_in(&h.mock, None).await.status, 303);
    h.mock.state.rotate(Alg::Es256);
    assert_ne!(h.browser().sign_in(&h.mock, None).await.status, 303);
    assert_eq!(h.refusals().last().map(String::as_str), Some("unknown_key"));
    h.stop().await;
}

#[tokio::test]
async fn the_refresh_token_keeps_the_session_and_updates_the_roles() {
    let h = hosted(Alg::Es256, |c| c.reauth_after = Duration::from_secs(1)).await;
    let mut b = h.browser();
    assert_eq!(b.sign_in(&h.mock, None).await.status, 303);
    h.mock
        .state
        .set(|m| m.claims["roles"] = json!(["TurboUX.Owner"]));
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let s = b.get("/api/session").await;
    assert_eq!(s.status, 200);
    assert_eq!(
        s.json()["roles"],
        json!(["owner"]),
        "roles follow the new token"
    );
    assert!(h.audit().iter().any(|l| l["event"] == "role_change"));

    // The provider refuses the refresh token: the session ends.
    h.mock.state.set(|m| m.fault = Fault::RefreshFails);
    tokio::time::sleep(Duration::from_millis(1100)).await;
    assert_eq!(b.get("/api/live/projects").await.status, 401);
    let end = h
        .audit()
        .into_iter()
        .filter(|l| l["event"] == "session_end")
        .last()
        .unwrap();
    assert_eq!(end["reason"], "token_exchange");
    h.stop().await;

    // No refresh token: the user signs in again.
    let h = hosted(Alg::Es256, |c| c.reauth_after = Duration::from_secs(1)).await;
    h.mock.state.set(|m| m.refresh = false);
    let mut b = h.browser();
    assert_eq!(b.sign_in(&h.mock, None).await.status, 303);
    tokio::time::sleep(Duration::from_millis(1100)).await;
    assert_eq!(b.get("/api/live/projects").await.status, 401);
    let end = h
        .audit()
        .into_iter()
        .filter(|l| l["event"] == "session_end")
        .last()
        .unwrap();
    assert_eq!(end["reason"], "reauthentication");
    h.stop().await;
}

#[tokio::test]
async fn sessions_survive_a_restart_with_the_file_store() {
    let h = hosted(Alg::Es256, |_| {}).await;
    let mut b = h.browser();
    assert_eq!(b.sign_in(&h.mock, None).await.status, 303);
    let sid = b.jar["__Host-turboux_session"].clone();
    // Only the hash of the ID is on disk.
    let names: Vec<String> = std::fs::read_dir(h.data.join("sessions"))
        .unwrap()
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .collect();
    assert!(names.iter().any(|n| n.starts_with("s-")));
    for n in &names {
        assert!(!n.contains(&sid));
        if let Ok(text) = std::fs::read_to_string(h.data.join("sessions").join(n)) {
            assert!(!text.contains(&sid), "the session ID is not stored");
        }
    }
    let store = turboux_live::oidc::session::FileStore::open(&h.data, 100, 7200, 43200).unwrap();
    assert_eq!(store.memory().len(), 1, "a restart loads the session");
    h.stop().await;
}
