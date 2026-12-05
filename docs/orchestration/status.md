# Status of the live projects work

> Updated by the orchestrator after each merge.

[Orchestration](README.md) | [Playbook](playbook.md) | [Phase contract](phase-contract.md)

Integration branch: `feat/live-projects`. Last merge on this page: `feat/events-align`.

## 1. Merged in `feat/live-projects`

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

## 3. What is left

In order:

1. Quiet-machine run: full capture of the private project with `turboux-capture` (expect 119 of 119).
2. Wire `turboux-capture` into the binary and the host: the `capture` feature in `crates/turboux-cli/Cargo.toml`, and `jobs::browser_tools()` in `turboux-live`. Gate it by target until the Linux build is proven.
3. Run `tests/live-host/app-e2e.mjs` against the Rust host.

After the owner's go, the next phase:

- Frontend of hosted mode: a cookie and `X-TurboUX-CSRF` instead of the session key; mount the sign-in routes and the gate in `rust-host`.
- Remove the JavaScript reference once Rust runs everything, including the browser jobs.
- Rename to TurboUX everywhere, with a one-time data migration; update `AGENTS.md`.
- Containers and Kubernetes manifests (`deploy/`), release packaging of the three targets, a CI workflow.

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
