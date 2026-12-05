# Status of the live projects work

> Updated by the orchestrator after each merge.

[Orchestration](README.md) | [Playbook](playbook.md) | [Phase contract](phase-contract.md)

All the work of this page is merged in `main` (pull request 1). Phase branch of the next phase:
`feat/quality-ux` (section 6).

## 1. Merged in `main` through `feat/live-projects`

"Verified" means that the orchestrator ran the check on the merged tree, not that an agent
claimed it.

| Branch | Content | Verification |
|---|---|---|
| `feat/live-port` | Live features ported to the public base, Node server; demo project `examples/live-demo` | A private project of 44 screens and 119 states through the application: 117 of 117 original states equal. |
| `feat/core-contracts` | `crates/turboux-core`: types, validation, storage; generated TypeScript types in `typed/generated/` | Verified. |
| `feat/runtime-ts` | Page runtime in strict TypeScript (`typed/runtime/`); override CSS in a cascade layer | Verified: tooling suite 140 of 140. |
| `feat/core-lint` | `crates/turboux-lint` | Verified. |
| `feat/panels-react` | React live panels in `typed/live/`; the JavaScript panels removed | Verified: 32 tests. |
| `feat/core-build` | `crates/turboux-build` | Verified. |
| `feat/core-contract` | `crates/turboux-contract` | Verified. |
| `feat/live-server` | `crates/turboux-live` (axum router, identity seam, jobs, server-sent events, MCP functions) | Verified: reference HTTP suites 13 of 13. |
| `feat/capture` | `crates/turboux-capture` (CDP, golden, intake, verify) | Demo verified. Private project: 118 of 119 states per run, with one random timeout under load. Run again on a quiet machine. |
| `feat/oidc` | Hosted sign-in in `crates/turboux-live/src/oidc` | Verified: tests pass on the merged branch. |
| `feat/cli` | `crates/turboux-cli` (binary `turboux`, 19 commands), `crates/turboux-text` | Verified: format and clippy clean; workspace tests 312 of 312 at that merge. |
| `feat/host-mount` | Live router mounted in `rust-host`; 11 job kinds in process; packaging updated; fixes of the `rust-http` and `assets-http` tests | Verified: full gate list of the [playbook](playbook.md) section 6; `rust-host` builds, 8 of 8 tests. The agent reported the application run 27 of 27 on the Rust host alone. |
| `feat/host-ts` | Live host in strict TypeScript (`typed/live/host/`); `src/live-host.js`, `live-view.js` and `live-tools.js` removed; `src/live-layout.js` emitted by `tools/package-typed.mjs` | Verified: full gate list; no merge conflict; generated files fresh. The agent reported end-to-end 44 of 44 on the Node server. |
| `feat/events-align` | The live host reads the events stream of `turboux-live` (ticket, `hello`, `revision`, `presence`, `job`, `drop`) and falls back to polling; `events` and `exports` capabilities in `turboux-core` | Verified: full gate list. The agent reported 13 of 13 checks in a browser against the Rust host and 8 of 8 against the Node server (`tests/live-host/events-e2e.mjs`). |
| `feat/orchestration-docs` | The pages of this folder; the citations of the contracts in source files point at them | Verified: tree gate, private marker scan, ASCII scan. |

Known failing tests of public `main`, not caused by this work: the `handoff` shared presets
test.

## 2. Reported done, not merged

None.

## 3. Next steps

The owner set the direction of the next phase: reach a good level of quality and UX of the tool
itself. A new capture of the private project is parked. Data work on the private project is
parked too.

Work on the phase branch `feat/quality-ux` (section 6 gives the branch rules). A private project
is not available to an agent that runs away from the machine of the owner: use the demo project
`examples/live-demo`. The tests that need a private project skip when `TURBOUX_PRIVATE_PROJECT`
is not set.

### 3.1 Step 0: prove the tree on Linux (only if the agent runs on Linux)

All verification so far ran on Windows. Do this step before any other change.

1. `npm ci`, then the three type checks (`npm run typecheck`).
2. `cargo build --workspace`, then `cargo test --workspace`. `crates/turboux-capture` has Linux code paths that nobody compiled yet (gap 6): fix what does not compile, keep the Windows behavior.
3. Build and test `rust-host` (`--manifest-path rust-host/Cargo.toml`).
4. The Node suites of the [playbook](playbook.md) section 6.
5. Report each failure with its cause. Fix a failure only when the cause is a platform assumption (path separator, line end, process handling).

### 3.2 Step 1: audit of the application (read-only)

Goal: one ranked list of defects and UX problems. The audit changes no source file.

1. Start the Rust host on a temporary copy of `examples/live-demo` ([Rust live service](../rust-live-service.md) gives the flags).
2. In a real browser, go through every flow: open a project, canvas, live frames, Play, Edit mode, comments, each panel (tokens, components, bindings, tracker, lint, contracts, concepts, intake, sync), the tools, the Layers tree, a reload, a second session for presence.
3. Record for each problem: the flow, the steps, what happens, what the user expects, a screenshot, a severity (blocker, major, minor, polish), and a kind (defect or UX).
4. Write the result to `docs/orchestration/audit.md`, ranked by severity. Keep the screenshots out of the repository unless the owner asks for them.
5. Use the existing reviews as the baseline: [UX review](../ux-review.md), [consolidated review](../consolidated-review.md), [compact shell feedback](../compact-shell-feedback.md).

### 3.3 Step 2: quality rests (can run in parallel with step 1, one branch each)

| # | Work | Done when |
|---|---|---|
| 1 | Run `tests/live-host/app-e2e.mjs` against the Rust host and fix what fails | The run passes on the Rust host with no Node server. |
| 2 | Tracker draft loss (gap 3) | A remote write does not drop an unsaved draft; a unit test covers it. |
| 3 | Half-open events stream (gap 2) | The server sends a named `ping` event; the client reconnects when no event arrives in time; tests cover both sides. |
| 4 | Wire capture and the live service into the `turboux` binary (gaps 4 and 5) | `turboux golden`, `intake`, `overrides verify` and `serve` run; `jobs::browser_tools()` returns the browser tools; a browser job does not need the JavaScript worker. Gate by target if step 0 is not done. |
| 5 | Format the files of `rust-host` (gap 12) | `cargo fmt --check` passes in `rust-host`; one commit with no other change. |

### 3.4 Step 3: UX pass

The owner decides the UX priorities from the audit list. Do not start UX changes before the owner
chose the items. Then implement in small batches, one branch per batch, each with a before and
after screenshot and the gates of the [playbook](playbook.md) section 6.

### 3.5 Later phases (not now)

- Frontend of hosted mode: a cookie and `X-TurboUX-CSRF` instead of the session key; mount the sign-in routes and the gate in `rust-host`. Fix the same-origin gap (gap 1) before any multi-user hosting.
- Remove the JavaScript reference once Rust runs everything, including the browser jobs.
- Rename to TurboUX everywhere, with a one-time data migration; update `AGENTS.md`.
- Containers and Kubernetes manifests (`deploy/`), release packaging of the three targets, Rust gates in the CI workflow.
- Parked by the owner: a full capture of the private project on a quiet machine (118 of 119 states in the last run, one random timeout under load).

## 4. Known gaps

| # | Gap | Detail |
|---|---|---|
| 1 | Same-origin gap in hosted mode | The live page shares the application origin, so a mockup script runs with the rights of the viewer. Proposed fix: a separate host name, a short-lived read-only token, and `postMessage` only. Estimate: 3 to 5 days. See [hosted sign-in](../hosted-sign-in.md) section 5.2. |
| 2 | Half-open events stream | The heartbeat of the server is a comment line, which `EventSource` does not show to the client. The client cannot detect a half-open connection. Fix: a named `ping` event from the server. |
| 3 | Tracker draft loss | The tracker editor of the React panels drops an unsaved draft when a remote write arrives (`typed/live/panels/inspector.tsx`, `tracker.tsx`). |
| 4 | Capture not wired into the binary | `turboux golden`, `intake` and `overrides verify` answer "not available in this build". `jobs::browser_tools()` returns no tool, so the browser jobs still need the JavaScript worker. |
| 5 | Live service not wired into the binary | `turboux serve` answers "not available in this build". `rust-host` serves the live service. |
| 6 | Linux build of capture | `crates/turboux-capture` has Linux code paths, but nobody compiled it on Linux yet. |
| 7 | JavaScript reference still present | `server/live*.js` and `tux/**/*.mjs` stay as the behavior reference. |
| 8 | Rename not done | `TURBOUI_*` names, `turboui-host`, `turboui-desktop` and other old identifiers remain. |
| 9 | Hosted sign-in not mounted in `rust-host` | The sign-in code is in `turboux-live/src/oidc`. The host does not mount its routes and gate yet. |
| 10 | Slow answers during a capture | While a capture job runs, the Node server answers slowly, and the live host shows "Server not reachable" for a while. |
| 11 | Data of the private project | One screen exports a scene with duplicate IDs. The owner must review `rules/grid.json`, `flow.json`, the provenance values, and 15 states with double navigation. |
| 12 | Format of `rust-host` | `cargo fmt --check` fails in `rust-host` on files that public `main` already holds unformatted. It is not a CI gate. |

## 5. Decisions waiting on the owner

1. Fix the same-origin gap before any multi-user hosting?
2. Keep the tooling as a Rust binary that uses a browser found on the machine (done), or bundle a browser in the container image?
3. The identity provider tenant data for the real sign-in test (tenant ID, client ID, redirect URL, role mapping).
4. Restart a review server, and on which version (the Rust host can now serve it)?
5. Where the private originals of the specs and briefs go: a private repository, or local only.

## 6. Branches

| Branch | Role |
|---|---|
| `main` | Holds all the work of sections 1 and 2. Protected: a change needs a pull request and a passing `offline-checks` validation. Only the owner gives the go to merge. |
| `feat/quality-ux` | Phase branch of the quality and UX phase. Cut from `main`. Agent branches are cut from it and merged back into it. |

The repository deletes a head branch when its pull request merges. Cut a new phase branch from
`main` after each merge. `feat/live-projects` was the phase branch of the first phase: it is
merged and deleted.
