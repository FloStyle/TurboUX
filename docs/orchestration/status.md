# Status of the live projects work

> Updated by the orchestrator after each merge.

[Orchestration](README.md) | [Playbook](playbook.md) | [Phase contract](phase-contract.md)

Integration branch: `feat/live-projects` (local). Last merge on this page: `c3c994c`
(`feat/host-mount`).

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
| `feat/cli` (`a58514c`) | `crates/turboux-cli` (binary `turboux`, 19 commands), `crates/turboux-text` | After the merge, `cargo fmt --check` and clippy were clean. The workspace test totals are not recorded on this page yet. |
| `feat/host-mount` (`c3c994c`) | Live router mounted in `rust-host`; 11 job kinds in process; packaging updated; fixes of the `rust-http` and `assets-http` tests | Merged. The agent reported the application run 27 of 27 on the Rust host alone. The full gate list of the [playbook](playbook.md) section 6 is not recorded on this page yet. |

Known failing tests of public `main`, not caused by this work: the `handoff` shared presets
test.

## 2. Reported done, not merged

| Branch | Content | Watch at merge |
|---|---|---|
| `feat/host-ts` | Live host in strict TypeScript (`typed/live/host/`); removes `src/live-host.js`, `live-view.js`, `live-tools.js`. The agent reported end-to-end 44 of 44 on the Node server, and a private project smoke run 5 of 5. | Conflicts with `feat/host-mount` in `tests/live-panels/app-run.mjs`. Regenerate `index.html`, `assets/vendor/react-assets.js` and `src/live-layout.js` (then emitted by `tools/package-typed.mjs`). |

The orchestrator updates this page after the `feat/host-ts` merge.

## 3. What is left

In order:

1. Merge `feat/host-ts`, then verify ([playbook](playbook.md) section 6).
2. Fix the events stream mismatch (section 4, item 2).
3. Wire `turboux-capture` into the binary and the host: the `capture` feature in `crates/turboux-cli/Cargo.toml`, and `jobs::browser_tools()` in `turboux-live`. If the change is more than a few lines, it goes to the next phase.
4. Full verification of the merged branch ([playbook](playbook.md) section 6).
5. Quiet-machine run: full capture of the private project with `turboux-capture` (expect 119 of 119).
6. Pre-push checks ([playbook](playbook.md) section 8). Then one report to the owner.

After the owner's go, the next phase:

- Frontend of hosted mode: a cookie and `X-TurboUX-CSRF` instead of the session key; mount the sign-in routes and the gate in `rust-host`.
- Remove the JavaScript reference once Rust runs everything, including the browser jobs.
- Rename to TurboUX everywhere, with a one-time data migration; update `AGENTS.md`.
- Containers and Kubernetes manifests (`deploy/`), release packaging of the three targets, a CI workflow.
- Rewrite the `SPEC_TURBOUX2` and `SPEC_TURBOUX3` citations in source files as links to the [live contract](live-contract.md) and the [phase contract](phase-contract.md).

## 4. Known gaps

| # | Gap | Detail |
|---|---|---|
| 1 | Same-origin gap in hosted mode | The live page shares the application origin, so a mockup script runs with the rights of the viewer. Proposed fix: a separate host name, a short-lived read-only token, and `postMessage` only. Estimate: 3 to 5 days. See [hosted sign-in](../hosted-sign-in.md) section 5.2. |
| 2 | Events stream mismatch | Server (`turboux-live`): ticket `POST /api/live/<id>/events/ticket`; events `hello`, `revision`, `presence`, `job`, `drop`; capability `events`. Client (`typed/live/host/events.ts`, on `feat/host-ts`): ticket `POST /api/live/<id>/events` with body `{}`; expects the events `pulse` (the JSON of `GET /pulse`) and `ping`. Proposal: keep the server routes, and send a `pulse` event with the pulse JSON on each change, or adapt the client. Add `events` and `exports` to the `Capability` type of `turboux-core`, regenerate the TypeScript types, and test the client against the Rust server. |
| 3 | Tracker draft loss | The tracker editor of the React panels drops an unsaved draft when a remote write arrives (`typed/live/panels/inspector.tsx`, `tracker.tsx`). |
| 4 | Capture not wired into the binary | `turboux golden`, `intake` and `overrides verify` answer "not available in this build". `jobs::browser_tools()` returns no tool, so the browser jobs still need the JavaScript worker. |
| 5 | Live service not wired into the binary | `turboux serve` answers "not available in this build". `rust-host` serves the live service. |
| 6 | Linux build of capture | `crates/turboux-capture` has Linux code paths, but nobody compiled it on Linux yet. |
| 7 | JavaScript reference still present | `server/live*.js` and `tux/**/*.mjs` stay as the behavior reference. |
| 8 | Rename not done | `TURBOUI_*` names, `turboui-host`, `turboui-desktop` and other old identifiers remain. |
| 9 | Hosted sign-in not mounted in `rust-host` | The sign-in code is in `turboux-live/src/oidc`. The host does not mount its routes and gate yet. |
| 10 | Slow answers during a capture | While a capture job runs, the Node server answers slowly, and the live host shows "Server not reachable" for a while. |
| 11 | Data of the private project | One screen exports a scene with duplicate IDs. The owner must review `rules/grid.json`, `flow.json`, the provenance values, and 15 states with double navigation. |
| 12 | Outdated docs | `docs/live-projects.md` and `README.md` say that the Rust host does not serve the live routes. Since the `feat/host-mount` merge, it does. |

## 5. Decisions waiting on the owner

1. Push the branch and open a draft pull request?
2. Fix the same-origin gap before any multi-user hosting?
3. Keep the tooling as a Rust binary that uses a browser found on the machine (done), or bundle a browser in the container image?
4. The identity provider tenant data for the real sign-in test (tenant ID, client ID, redirect URL, role mapping).
5. Restart a review server, and on which version (the Rust host can now serve it)?
6. Where the private originals of the specs and briefs go: a private repository, or local only.
