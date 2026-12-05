# Phase contract: port to the public tree, Rust first

[Orchestration](README.md) | [Live contract](live-contract.md) | [Agent brief](agent-brief.md)

This page is the contract between parallel agents of the port phase. Source files cite it as
"phase-contract.md section <n>". The section numbers of this page are the numbers of those
citations: do not renumber them.

Behavior reference: the [live contract](live-contract.md) (sections 4, 6 and 9 give the routes,
the messages and the file formats) and the JavaScript implementation that is still in the tree
(`server/live*.js`, `tux/`).

## 1. Goal

TurboUX is a game UI authoring application. A "live project" is a folder in which each screen is
the real interactive HTML mockup of a game. The live features first existed as JavaScript on an
older base of the repository. This phase:

1. ports them to the current public tree,
2. rewrites the server and the tooling in Rust and the browser code in TypeScript, so that more defects stop the build,
3. makes one product that runs as a packaged desktop application, as a local web application, and as a hosted service (containers, Kubernetes) with several users and single sign-on.

Priority of the owner: stability and security.

## 2. Places

| Name | Place | Rule |
|---|---|---|
| Integration checkout | `<workspace>/TurboUX-public` | Clone of the public repository. Integration branch of that phase: `feat/live-projects`, now merged in `main`. Only the orchestrator works in this checkout. |
| Agent worktree | `<workspace>/wt/<agent>` | One git worktree and one branch `feat/<topic>` per agent, made by the orchestrator from the integration branch. An agent works ONLY in its worktree. |
| Private project | `<private-project>` | Outside the repository. Tests in the repository pass WITHOUT it. A test may use it when the environment variable `TURBOUX_PRIVATE_PROJECT` points to a project. |
| Game tree | outside the workspace | Never write. Never run its version control. |

## 3. Rules of the public tree

Read `AGENTS.md`, `CONTRIBUTING.md`, `docs/git-workflow.md`, `docs/public-preparation.md` and
`docs/frontend-migration.md` in your worktree.

- Generic source only. No private name, no game name, no personal path and no private data in any tracked file, test, doc or generated bundle. Private names are in the ignored file `tools/private-markers.local.json`. `python tools/check-public-tree.py` and `python tools/check-generic-source.py` must pass.
- English only. Printable ASCII in new files. Short sentences. A comment explains why.
- Port from an older clone as reviewed code, never with git history: do not add it as a remote, do not cherry-pick.
- Commit in your worktree branch: small commits, plain messages (what and why). No attribution line in a commit message. Never push. Never change the remote.
- Gates before you report: `python tools/check-public-tree.py`, `npm run typecheck`, `npm run check`, the tests of your area, and for Rust `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`.
- Never kill a process by image name. Use only the ports of your brief. Stop what you start. Other agents share the machine: a test must not depend on a fixed free port outside your range.

## 4. Decisions of the owner that bind this phase

| Subject | Decision |
|---|---|
| Name | TurboUX everywhere. Old `TurboUI` / `turboui` / `TURBOUI` identifiers are renamed in ONE pass by one agent near the end (section 6.5). Until that pass, NEW code uses the new names only (`turboux_*` MCP tools, `TURBOUX_*` variables, `X-TurboUX-Key`), and reads the old name as a fallback where existing code still sends it. |
| Stack | Rust for the server and the tooling. Strict TypeScript only for code that runs in a browser: React for the application panels; three, react-three-fiber, drei, rapier where a 3D view is needed. Tauri for the desktop shell. |
| Architecture and tests | The orchestrator may change the architecture where stability or security needs it. Add tests where they protect a requirement. |
| Hosting | OpenID Connect (Microsoft Entra ID later), tested against a local mock provider. |

## 5. Target layout in the repository

```
Cargo.toml                    workspace
crates/turboux-core/          project model, contract types, validation, storage, revisions, journal
crates/turboux-build/         split, exact build, dev and single builds
crates/turboux-lint/          tokens, components data, provenance fill, lint engine and rules
crates/turboux-contract/      canvas document, freeze, scene, bindings, kit, flow, tracker, concept diff
crates/turboux-capture/       headless browser over the Chrome DevTools Protocol: golden capture and compare, template capture, verify
crates/turboux-live/          axum router of the live service, jobs, identity, events, MCP tools of the live service
crates/turboux-cli/           the `turboux` command line (tooling commands, later `serve`)
crates/turboux-text/          shared text rules of the tooling crates
rust-host/                    the existing host: mounts the live router; renamed `turboux-host` in the rename pass
desktop-host/                 the Tauri shell
typed/                        TypeScript sources (strict): application code, React panels
typed/generated/              TypeScript types GENERATED from the Rust contract types (never edited by hand)
typed/runtime/                the page runtime (bridge, overlay) in TypeScript, bundled to one injected script
examples/live-demo/           a small GENERIC live project (synthetic mockup) for tests and the first start
deploy/                       container files, Kubernetes manifests (not present yet)
```

The first plan named one tooling crate. The tree splits the tooling into `turboux-build`,
`turboux-lint` and `turboux-contract`, with `turboux-text` for shared text rules.

`server/` (Node) and `src/` plain JavaScript received live code ONLY in the first port step
(section 6.1), as the running reference. They get no new feature after that. The live
JavaScript is removed when the Rust and TypeScript parts pass the same suites.

## 6. Steps

### 6.1 Port as it is

The live features run on the public base with the Node server. Files that changed on both sides
are merged by hand on the public versions. The generic example project `examples/live-demo`
replaces the private project in every test and in the first start. Public gates pass. This is
the baseline that every later step is compared with.

### 6.2 Contracts

- `turboux-core`: one Rust type per project file and per API payload of the [live contract](live-contract.md) sections 4 and 9 (`serde`, `deny_unknown_fields` where the reference refuses unknown fields, explicit bounds), validation functions that return typed errors (no panic), the storage trait with a folder implementation (one audited path function: no escape, no symlink out, no absolute path from input), revisions (409), atomic writes, the journal.
- TypeScript types generated from these Rust types into `typed/generated/` by a cargo test or a small binary. `npm run typecheck` includes them. A drift between Rust and the generated files fails a check.
- Acceptance: every file of `examples/live-demo` and, when `TURBOUX_PRIVATE_PROJECT` is set, of the private project, loads into the types and writes back with no semantic change (and no byte change where the reference keeps the layout). Unknown or malformed input gives an error, never a panic: property tests or a table test of hostile inputs on each loader.

### 6.3 Tooling in Rust, capture, server

| Part | Content | Acceptance |
|---|---|---|
| Build (`turboux-build`) | Split and exact build of a legacy page (`legacy-html`, chunks), dev build with the injected config and runtime, single-file build with the asset table | `build --exact` is byte-equal to the source page on the demo and on the private project. The dev and single builds equal the reference builds except the documented fields (dates, tool name). |
| Tooling data (`turboux-lint`, `turboux-contract`) | Tokens, components registry (data part), lint engine and rules with decisions and the ratchet, contract freeze / diff / pack, bindings and game index, provenance fill, scene export, override list with source hints, concept diff, kit, flow and tracker data and pages | For each command: the same output as the reference on the demo and on the private project (JSON equal after key order normalization; text reports equal except dates). |
| Capture (`turboux-capture`) | CDP client, deterministic harness injection, golden capture and compare (PNG), template capture, intake check, override verify | Geometry equal to the reference golden set for every state; pixels within the project tolerance. No Node process. Works with the installed Edge or Chrome, and with Chromium in a container. |
| Server (`turboux-live`) | Live router: every route of the live contract sections 4 and 9.13, uploads, sandboxed intake, static files with Range, jobs as in-process tasks, identity trait, server-sent events, MCP tools | The HTTP suites of the reference (`tests/live-service*.test.js`, `tests/live-integration.test.js`) pass against the Rust server, unchanged except the start command. |

Rules for all Rust code:

- No `unsafe` unless a comment gives the reason and a test covers it. `#![forbid(unsafe_code)]` in each crate that needs none.
- No `unwrap`, `expect` or indexing that can panic on input. Errors are typed (`thiserror`), mapped to HTTP status in one place.
- Every read from a client or a file has a size limit and, for network or browser work, a timeout.
- Dependencies: few, pinned like the existing ones, each one justified in the report (license, maintenance, why not std). Prefer what the workspace already has.
- Performance: no clone of a large document per request; cache by revision; stream files; reserve capacity; no blocking call on the async runtime (use `spawn_blocking` for heavy file or image work).
- Public items have a contract comment (what, failure modes). `cargo doc` builds with no warning.

### 6.4 Browser code in TypeScript

| Part | Content | Acceptance |
|---|---|---|
| Page runtime | `typed/runtime/` (bridge, overlay), strict types for every message of the live contract sections 6.2 and 9, bundled by esbuild to the one injected script, no dependency | The runtime tests of the reference pass on the bundle. Golden parity holds with the bundle injected. |
| Live panels | React regions in `typed/live/` (one root per panel, no manual DOM code inside a React region), using the generated API types | The panel tests of the reference pass (ported). Keyboard access and the 220 px and 300 px layouts hold. |
| Live host | Live host and Live view in TypeScript (frame, messages, Play, pulse or events, presence, layers, palette, export menu), hooks in the canvas code | The frontend tests of the reference pass (ported). The end-to-end list of the integration report passes against the Rust server. |

### 6.5 Rename, hosting, packaging and public checks

- Rename (one agent): every old identifier, with a one-time migration of the data root and of browser storage keys; `AGENTS.md` updated.
- Identity: OpenID Connect (authorization code with PKCE, session cookie, CSRF protection, roles owner / editor / commenter / viewer from claims), a mock provider for tests, role checks on every write route, audit lines with the user. See [hosted sign-in](../hosted-sign-in.md).
- Deployment: container images (server; capture worker when it is separate), a compose file for a local hosted run, Kubernetes manifests (one replica, a volume, health and readiness routes, configuration by environment, non-root, read-only root file system), server-sent events through a proxy.
- Packaging: the three targets from one workflow; `python tools/package-rust.py`; the public checks; docs.

## 7. Known defects of the reference that the port must FIX (each with a test)

1. An override rule loses to a later page rule with `!important` and the same specificity, so `verify` can pass on a wrong value. The override CSS must win by construction.
2. Lint and capture grouped a state by the first ID map in file-name order (fixed late in the reference with `screenOrder`): the port uses the flow order from the start.
3. A hidden page keeps playing media: the Live view unloads the frame on close (keep this behavior).

## 8. Report format (each agent)

1. Result in one line.
2. What exists: files, commands, one real run with its output.
3. Acceptance evidence per line of your table. Say "not verified" when that is true.
4. Dependencies added, with the reason.
5. What differs from the reference on purpose, and why.
6. Open problems, ranked. What the next agent must know.
7. Commits made (hash, subject). Processes and ports started and stopped.
