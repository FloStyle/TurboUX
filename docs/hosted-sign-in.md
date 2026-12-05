# Hosted sign-in (OpenID Connect)

TurboUX runs in three ways: a desktop application, a local web application, and a hosted
service for a team. The first two have one user on loopback and use a local session key. The
hosted service has several users. They sign in through the identity provider of the company
with OpenID Connect (OIDC). This page describes the hosted sign-in: the flow, the
configuration, the registration in Microsoft Entra ID, the threat model and the operations.

The code is in `crates/turboux-live/src/oidc/`. The tests use a mock provider in the test code
(`crates/turboux-live/tests/oidc_*.rs`). No test contacts a real provider.

## 1. The flow

1. The browser opens a page of the service with no session. The service redirects it to
   `/auth/login?return_to=<path>`. An API call gets `401` instead.
2. `GET /auth/login` makes a random `state`, `nonce` and PKCE verifier (256 bits each). It
   keeps them on the server under the hash of `state`, for 10 minutes, for one use. It sets the
   cookie `__Host-turboux_login` (a random value that binds the sign-in to this browser) and
   redirects to the authorization endpoint of the provider: `response_type=code`,
   `code_challenge_method=S256`, the exact redirect URI.
3. The provider signs the user in and redirects to `GET /auth/callback?code=...&state=...`.
4. The service takes the pending sign-in of `state` (one use), checks the binding cookie,
   checks `iss` when the provider sends it, and exchanges the code at the token endpoint with
   the PKCE verifier (and the client secret of a confidential client).
5. The service validates the ID token: the signature against the key set of the provider,
   `iss`, `aud`, `azp`, `exp`, `nbf`, `iat`, `nonce`, and the tenant. It maps the claims to
   roles. A user with no role gets a 403 page and no session.
6. The service makes a new session ID (256 bits from the OS), stores the session under the
   SHA-256 of the ID, and sets `__Host-turboux_session` with `Secure; HttpOnly; SameSite=Lax;
   Path=/`. It redirects to `return_to` on its own origin.
7. Every later request passes the gate: a valid session, and for a state-changing request the
   origin rule and the CSRF header.
8. When the re-authentication time is over, the service uses the refresh token (kept on the
   server only). The roles follow the new ID token. With no refresh token, the session ends
   and the user signs in again.
9. `POST /auth/logout` revokes the session on the server and returns the URL of the
   RP-initiated logout of the provider when the provider has one.

## 2. Routes in hosted mode

| Route | Session | What it does |
|---|---|---|
| `GET /auth/login?return_to=/path` | no | Starts a sign-in. `return_to` must be a path of this service (400 otherwise). 302 to the provider. Rate limit: 30 a minute per client address. |
| `GET /auth/callback` | no | Ends a sign-in. 303 to `return_to` with the session cookie, or an error page (400, 403, 502). |
| `POST /auth/logout` | optional | With a session: needs the CSRF header, revokes the session. Always clears the cookie. Answer: `{ "signedOut": true, "redirect": "<url>" }`. |
| `GET /auth/signed-out` | no | A page with a sign-in link. |
| `GET /api/session` | yes | `{ "user": { "id", "name" }, "roles": [...], "mode": "oidc", "csrf": "<token>", "logout": "/auth/logout" }`. Never a key. |
| `GET /healthz` | no | `{ "status": "ok" }`. No Host check (probes use the pod address). |
| `GET /readyz` | no | 200 when the discovery document is loaded, else 503. No Host check. |
| Every other route | yes | The live API, the live pages, thumbnails, reports, concept pictures, intake pages, the application files, `/api/projects`. 401 JSON with no session (302 to `/auth/login` for a page navigation). |

The MCP endpoint `/mcp` of the local application does not exist in hosted mode: its single
bearer token would give every right to every caller.

## 3. Configuration

The service reads environment variables at start and stops with a message that names the
variable when a value is not valid. Flags of the `turboux-live` binary replace three of them.

| Variable | Flag | Default | Rule |
|---|---|---|---|
| `TURBOUX_AUTH` | `--auth` | `local` | `local` or `oidc`. |
| `TURBOUX_PUBLIC_URL` | `--public-url` | (required) | The external origin, for example `https://turboux.example.com`. `https` only; `http` only for a loopback host (development). No path. The redirect URI is `<origin>/auth/callback`. The Host and Origin checks use this origin. |
| `TURBOUX_OIDC_ISSUER` | - | (required) | The issuer, for example `https://login.microsoftonline.com/<tenant-id>/v2.0`. The discovery document and the `iss` claim must match it exactly. It may hold `{tenantid}` only with `TURBOUX_OIDC_ALLOWED_TENANTS` and `TURBOUX_OIDC_DISCOVERY_URL`. |
| `TURBOUX_OIDC_DISCOVERY_URL` | - | issuer + `/.well-known/openid-configuration` | Needed for a multi-tenant issuer template. |
| `TURBOUX_OIDC_CLIENT_ID` | - | (required) | The application (client) ID. |
| `TURBOUX_OIDC_CLIENT_SECRET` | - | none | The client secret of a confidential client. Prefer the file variable. |
| `TURBOUX_OIDC_CLIENT_SECRET_FILE` | - | none | A file of at most 4 KiB with the secret (a mounted Kubernetes secret). Set one of the two secret variables, or none for a public client (PKCE only). There is no flag: a flag shows in the process list. |
| `TURBOUX_OIDC_SCOPES` | - | `openid profile offline_access` | Must hold `openid`. `offline_access` asks for a refresh token. |
| `TURBOUX_ROLE_MAP` | - | (required) | JSON, see below. |
| `TURBOUX_OIDC_ALLOWED_TENANTS` | - | none | Comma-separated tenant IDs. When set, the `tid` claim must be one of them. |
| `TURBOUX_SESSION_IDLE_SECONDS` | - | 7200 | A session ends after this time with no request. 60 to 2592000. |
| `TURBOUX_SESSION_ABSOLUTE_SECONDS` | - | 43200 | A session ends after this time. Not less than the idle time. |
| `TURBOUX_SESSION_REAUTH_SECONDS` | - | 3600 | Time between two checks of the user with the provider (refresh token). |
| `TURBOUX_TRUST_PROXY` | `--trust-proxy` | 0 | Proxy hops that the service trusts for `X-Forwarded-For` (0 to 5). Only the client address of the audit log and of the sign-in rate limit use it. The service never reads `X-Forwarded-Host` or `X-Forwarded-Proto`: the public URL gives them. |

Other flags of the binary keep their meaning: `--data-root` holds `sessions/` (the session
files) and `audit/auth.jsonl` (the sign-in audit log). In `oidc` mode `--host` may be a
wildcard address (`0.0.0.0`): the service is behind a TLS proxy and checks the Host of the
public URL. In `local` mode the Host rule of the local application stays.

The role map:

```json
{
  "roles":  { "TurboUX.Viewer": "viewer", "TurboUX.Commenter": "commenter",
              "TurboUX.Editor": "editor", "TurboUX.Owner": "owner" },
  "groups": { "00000000-0000-0000-0000-000000000000": "viewer" },
  "default": "viewer"
}
```

| Key | Meaning |
|---|---|
| `roles` | Values of the `roles` claim (app roles) to a role. |
| `groups` | Values of the `groups` claim (group object IDs) to a role. |
| `default` | The role of a signed-in user that no rule matches. Without `default`, that user gets no access. |

A user gets every mapped role. A role includes the weaker ones: viewer, commenter, editor,
owner.

| Role | Rights |
|---|---|
| `viewer` | Reads. |
| `commenter` | Reads, comments (`feedback`), reports presence. |
| `editor` | Changes project data, uploads, starts jobs. |
| `owner` | Also the jobs that publish or follow an outside page (`sync`, `publish-page`). |

## 4. Register the application in Microsoft Entra ID

1. In the Entra admin center, open App registrations, then New registration. Supported account
   types: "Accounts in this organizational directory only" (single tenant).
2. Redirect URI: platform Web, `https://<public host>/auth/callback`. Add a second Web redirect
   URI `https://<public host>/auth/signed-out` (Entra accepts a `post_logout_redirect_uri`
   only when it is registered). Do not set a front-channel logout URL.
3. Certificates and secrets: make a client secret. Put it in the secret store of the cluster
   and mount it as a file for `TURBOUX_OIDC_CLIENT_SECRET_FILE`. Write down its expiry date.
4. App roles: make four roles with the values `TurboUX.Viewer`, `TurboUX.Commenter`,
   `TurboUX.Editor`, `TurboUX.Owner` (allowed member types: users and groups).
5. Enterprise applications, the same application, Properties: set "Assignment required" to
   Yes. Then Users and groups: assign the app roles to users or groups. An unassigned user
   cannot get a token.
6. Token configuration: do not add the groups claim. App roles give the same result with no
   "groups overage". If you must map groups, select "Groups assigned to the application".
7. API permissions: Microsoft Graph delegated `openid`, `profile`, `offline_access`. Grant
   admin consent.
8. Configure the service:

| Variable | Value |
|---|---|
| `TURBOUX_OIDC_ISSUER` | `https://login.microsoftonline.com/<tenant-id>/v2.0` |
| `TURBOUX_OIDC_CLIENT_ID` | the Application (client) ID |
| `TURBOUX_OIDC_ALLOWED_TENANTS` | `<tenant-id>` (an extra check) |
| `TURBOUX_ROLE_MAP` | the four app roles to the four roles (section 3) |

The service uses `oid` and `tid` as the stable user ID (`<tid>:<oid>`) when both claims are
present, else `sub`. The display name comes from `name`, else `preferred_username`, else
`email`.

## 5. Threat model

### 5.1 What the design protects against

| Threat | Protection | Test |
|---|---|---|
| Token substitution (an ID token for another client, another tenant, or an old one) | `aud` must hold the client ID; `azp` must be the client ID when present or when there are several audiences; `iss` exact; `tid` in the allow-list; `exp`, `nbf`, `iat` (at most 10 minutes old) with 60 s of clock skew; `nonce` of this sign-in. The service uses the ID token only, never an access token. | `oidc_flow`: `every_token_fault_is_refused_with_its_reason` |
| Forged signature, `alg: none`, algorithm confusion (HMAC with the public key) | Only RS256/384/512, PS256/384/512, ES256/384. The header algorithm must fit the key type and the `alg` of the key. `jsonwebtoken` verifies the signature (aws-lc-rs). | same test |
| Key rotation | An unknown key ID causes one new fetch of the key set, at most once per minimum refresh time. | `a_rotated_key_is_fetched_once_and_the_fetch_rate_is_limited` |
| CSRF | Every state-changing request needs (a) `Origin` equal to the public origin, or `Sec-Fetch-Site: same-origin` with no `Origin`, and (b) `X-TurboUX-CSRF` equal to the token of the session (constant-time compare). A cross-site page cannot read the token, and a custom header forces a CORS preflight that the service never grants. `SameSite=Lax` adds a third layer. `GET` routes never change state. | `writes_need_the_csrf_token_and_the_service_origin`, `no_get_route_changes_state` |
| Login CSRF (an attacker makes the victim finish the attacker's sign-in) | The callback needs the binding cookie of the browser that started the sign-in. | `codes_and_states_work_once` |
| Open redirect | `return_to` must be a same-origin path: one leading `/`, no `//`, no `\`, printable ASCII. The service redirects to `<public origin><path>`. | `return_to_never_leaves_the_service` |
| Session fixation | The service never adopts a session ID from the browser. A sign-in revokes any session that the browser presents and makes a new ID. | `a_planted_session_cookie_is_never_adopted` |
| Session theft | `HttpOnly` (no script reads the cookie), `Secure`, `__Host-` prefix (no subdomain can set it), the store keeps only the SHA-256 of the ID, idle and absolute lifetimes, server-side revocation at sign-out. | `the_full_flow...`, `sessions_end_after_the_idle_and_the_absolute_time` |
| Replay of a code or a state | `state` is single use and expires after 10 minutes; PKCE binds the code to the verifier; the provider refuses a used code. | `codes_and_states_work_once` |
| Mix-up (a response from another provider) | One provider per service; the discovery document must name the configured issuer exactly; the `iss` parameter of the callback must match when present (and must be present when the provider says it sends it, RFC 9207). | `provider_faults_at_start_are_refused`, the `callback_issuer` case |
| A slow or hostile provider answer | 10 s timeout on every outbound call, size limits (64 KiB discovery and token answers, 256 KiB key set), no redirect, `https` only. | `SlowToken`, `OversizedToken`, `OversizedJwks` cases |
| Secrets in logs | Errors keep a reason class only. The client secret has no `Display` and a hidden `Debug`. The audit log never holds a token, a code, a cookie or a CSRF token. | `oidc_process`: `no_secret_reaches_the_logs_or_the_audit` |
| An unauthenticated read of a confidential mockup | The gate stands in front of every route. Only the six public paths of section 2 answer with no session. | `oidc_routes`: `no_route_answers_without_a_session` |
| Clickjacking of the application | Application pages and sign-in pages send `frame-ancestors 'none'`; the live page sends `frame-ancestors 'self'`. | not tested by the sign-in tests |

### 5.2 A hostile mockup page in the live frame

A live mockup is HTML and script of the project. The Live view shows it in a frame at
`/live/<project>/play/`. That page has the same origin as the application.

What a script in the frame CANNOT do:
- read the session cookie (`HttpOnly`);
- send a write from another site (the CSRF rules);
- reach the intake pages with the session: intake pages are served with
  `Content-Security-Policy: sandbox allow-scripts`, so their origin is opaque, the
  `SameSite=Lax` cookie does not go with their requests, and the guard refuses
  `Origin: null`.

What a script in the frame CAN do today: it runs in the origin of the service. It can call
`fetch('/api/session')`, read the CSRF token, and then send any request that the role of the
viewing user allows. It can also read and change the document of the parent window. The CSRF
header does not stop it: CSRF rules stop other sites, not script in the same origin.

The real risk: an editor puts a script in a mockup; an owner opens the mockup; the script runs
the owner-only jobs as the owner. Today only the trust in the people who change mockups
protects against this.

Proposed fixes:

| Fix | What changes | Cost |
|---|---|---|
| A separate origin for live pages (recommended) | Serve `/live/*` from a second host name (for example `live.turboux.example.com`) that has no session cookie. The frame gets its files with a short-lived, read-only, project-bound token in the path, made by the application origin. The parent and the frame talk only through `postMessage` with an exact origin check. | A second DNS name and TLS certificate, an ingress rule, the token route, changes in the page runtime bridge and the Live host. About 3 to 5 days with tests. |
| A sandboxed frame with a broker | Add `sandbox="allow-scripts"` to the frame (an opaque origin). The parent forwards an allow-list of read messages to the API. | The frame cannot load its files with the session cookie, so it needs the same token route; every API call of the page runtime goes through the broker. About the same cost, and slower page loads. |

### 5.3 What is not covered

1. The live frame shares the origin of the application (section 5.2).
2. Several replicas: the file store and the pending sign-ins are local to one process. Run one
   replica, or write a shared `SessionStore` (the trait is async and holds sessions, pending
   sign-ins and last roles for that reason).
3. No back-channel or front-channel logout: a user that the provider disables keeps the session
   until the next re-authentication (`TURBOUX_SESSION_REAUTH_SECONDS`, default 1 hour) or the
   end of the session.
4. The session files hold the refresh tokens with no encryption. The data volume must be
   private to the service account.
5. The sign-in rate limit is per client address on `/auth/login` only. General request rate
   limits belong to the proxy.
6. The service trusts the proxy to pass the original `Host` header.
7. Groups overage: the service refuses the sign-in and does not call Microsoft Graph.
8. The audit log is append-only by convention. It has no rotation and no integrity check: ship
   it to a log system.
9. No MCP endpoint in hosted mode (it needs per-user tokens).

## 6. What the browser client does in hosted mode

1. At start, `GET /api/session`. When the answer has `mode: "oidc"`, do not send
   `X-TurboUX-Key`. Keep `csrf` in memory only (not in local storage).
2. On `401` with `code: "unauthorized"`: navigate the top window to
   `/auth/login?return_to=<encodeURIComponent(location.pathname + location.search)>`.
3. On every request that is not `GET` or `HEAD` (writes, uploads with `PUT`, the event ticket
   `POST`): send `X-TurboUX-CSRF: <csrf>`. Keep the default `credentials: 'same-origin'`.
4. On `403` with `code: "csrf"`: read `/api/session` again and retry the request once.
5. On `403` with `code: "forbidden"`: the role is too weak. Use `roles` of `/api/session` to
   hide the controls that the user cannot use.
6. Sign-out: `POST /auth/logout` with the CSRF header, then `location.assign(redirect)`.
7. The event stream is unchanged: `POST /api/live/<id>/events/ticket` (with the CSRF header),
   then `new EventSource(url)`.
8. Do not send `author` as the identity: the service records the signed-in user.

## 7. Operations checklist

- [ ] TLS ends at the proxy; the proxy passes `Host`, adds `X-Forwarded-For`, and does not
      buffer server-sent events.
- [ ] `TURBOUX_PUBLIC_URL` is the exact external origin; the redirect URIs of the provider
      match it.
- [ ] The client secret is a mounted file, not a variable in a manifest; its expiry date is in
      the calendar; it rotates before it expires.
- [ ] `TURBOUX_ROLE_MAP` maps app roles; "Assignment required" is on.
- [ ] `TURBOUX_OIDC_ALLOWED_TENANTS` holds the tenant ID.
- [ ] The data volume (`--data-root`) is private to the service account and is backed up; the
      backup is as confidential as the sessions.
- [ ] One replica (until a shared session store exists).
- [ ] `/healthz` is the liveness probe, `/readyz` the readiness probe.
- [ ] `audit/auth.jsonl` goes to the log system; alerts on many `sign_in_refused` lines.
- [ ] The container trusts the system certificate store of the image (`ca-certificates`).
- [ ] The people who can change mockup files are trusted (section 5.2) until the live pages
      move to a separate origin.

## 8. Dependencies of the sign-in

| Crate | Version | License | Why |
|---|---|---|---|
| `jsonwebtoken` | 12.0.0 | MIT | JWT decode, signature verification and JWK keys; the most used Rust JWT crate. Feature `aws_lc_rs` only. |
| `reqwest` | 0.13.5 | MIT OR Apache-2.0 | Outbound HTTPS with timeouts and no redirects; builds on `hyper`, which axum already uses. Feature `rustls` only (no OpenSSL). |
| `url` | 2.5.9 | MIT OR Apache-2.0 | Parses the public URL and the provider URLs; already a dependency of `reqwest`. |
| `getrandom` | 0.4.3 | MIT OR Apache-2.0 | 256-bit values from the OS random source; already in the lock file. |
| `base64` | 0.23.1 | MIT OR Apache-2.0 | base64url of the random values and of the PKCE challenge; already used by `turboux-build`. |
| `aws-lc-rs` (test only) | 1.19.0 | ISC AND (Apache-2.0 OR ISC) | Keys and signatures of the mock provider. The same library as the runtime crypto. |

The crypto provider is aws-lc-rs for both TLS (rustls) and JWT signatures: one library,
maintained by AWS, with a FIPS mode, and the default provider of rustls. It builds on Windows
with the C compiler of Visual Studio (no NASM, no CMake needed by `aws-lc-sys` 0.47) and on
Linux in a container. `ring` is not compiled for Windows or Linux.
