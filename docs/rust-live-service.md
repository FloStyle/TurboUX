# The live service in the Rust host

The Rust host (`rust-host`, binary `turboui-host`) serves the live service of the crate
`crates/turboux-live`. The desktop shell (`desktop-host`, `TurboUX.exe`) and the local web
application (`TurboUX.exe --web`) start the same host. No Node process is necessary for the
live features, except the browser jobs (see "Jobs").

## Start

| Flag | Environment | Effect |
|---|---|---|
| `--project <dir>` (repeatable) | `TURBOUX_LIVE_PROJECTS` (paths separated by `;`), else `TURBOUI_LIVE_PROJECTS` | Live project folders. The flags come first, then the environment list. |
| `--no-demo` | - | No demo project on a start with no project. |
| `--host <name>` | - | Host name or address that clients use. Default: `127.0.0.1`. A wildcard address (`0.0.0.0`, `::`) is refused: it cannot pass the Host check. |
| `--port <n>` | `TURBOUI_PORT` | Port. `0` picks a free port. Default: 4318. |
| `--worker "<command line>"` | `TURBOUX_WORKER` | Worker of the browser jobs, for example `node tux/bin/tux.mjs`. No shell runs the command. |
| - | `TURBOUI_APP_ROOT` | Application folder (`index.html`, `assets/`, `examples/live-demo`, optional `tux/runtime`). |
| - | `TURBOUI_DATA_ROOT` | Data folder (store, access key, demo copy). |

With no project and no `--no-demo`, the host copies `examples/live-demo` of the application
folder to `<data>/live-projects/live-demo` once, and serves the copy. The service writes
comments, overrides and job output into a project folder, and the application folder can be
read only. The copy goes to `live-projects`, not to `projects` as in the Node server: the host
store owns `<data>/projects/` (one folder per saved record), and a project folder there would
mix with the store records.

## How the host mounts the service

`rust-host/src/live.rs` builds the `LiveState`:

| `LiveConfig` field | Value in the host |
|---|---|
| `projects` | The start projects (see above). |
| `identity` | `LocalKey` on the session key of the host: the key of `GET /api/session`, sent as `X-TurboUX-Key` (or the older `X-TurboUI-Key`). |
| `runner` | `ToolSet` of `jobs::host_tools(...)` with the optional worker as fallback. |
| `canvas_store` | `HostCanvasStore`: the `projects` record of the host store with the live project ID (saved frame positions and baseline). |
| `tool_root` | The application folder: its `tux/runtime` scripts, when present, are the page runtime of the live page builds; else the scripts embedded in `turboux-build`. |
| `limits` | `Limits::default()`. |

`rust-host/src/http.rs` mounts the router:

1. The host routes get their body limit (64 MiB), then `turboux_live::router(live)` is merged.
   The asset fallback of the host stays the last route.
2. The guard of the host runs in front of every route: the Host and Origin checks and the
   cross-site check apply to the live routes too.
3. The guard skips the session key check for `/api/live` and `/api/live/...`: the live router
   checks the key through its identity provider. The guard does not change the response
   headers of `/api/live/...` and `/live/...`: the live router sets them (ranges and the cache
   rules of the static files).
4. MCP (`/mcp`, bearer token of `<data>/access.key`) lists the host tools, then the live
   tools, and routes a call of a live tool to `turboux_live::mcp::call_tool`. The MCP client
   has every role of the local session.
5. Ctrl+C first stops the live jobs and event streams (at most 5 s), then the requests in
   flight end. `main` then gives the runtime at most 5 s to end the threads of the tools.

### MCP tools

The host lists 21 tools, in this order. `tests/rust-http.test.js` checks the list.

| Owner | Tools |
|---|---|
| Host (17) | `turboux_session_inspect`, `turboux_session_command`, `turboux_builder_request`, `turboux_proposal_review`, `turboux_bundle_export`, `turboux_bundle_import`, `turboui_project_save`, `turboux_command_catalog`, `turboui_asset_import`, `turboui_asset_read`, `turboui_asset_list`, `turboui_inspect`, `turboui_preset_save`, `turboui_skill_save`, `turboui_project_command`, `turboui_propose`, `turboui_apply` |
| Live service (4) | `turboux_live_inspect`, `turboux_live_feedback`, `turboux_live_update`, `turboux_live_job` |

`GET /api/tool-catalog` gives the same list.

## Jobs

A job is a list of tool steps (`crates/turboux-live/src/jobs.rs`, `plan`). The `ToolSet` of the
host runs a step in process when a tool of `host_tools` has its command name, else it gives the
step to the worker. A job whose steps cannot all run answers 503 "worker not available" before
it starts.

| Job kind | Steps | Where |
|---|---|---|
| `lint` | `lint` | In process (`turboux-lint`) |
| `tokens` | `tokens extract` | In process (`turboux-lint`) |
| `provenance-fill` | `provenance fill` | In process (`turboux-lint`) |
| `freeze` | `freeze` | In process (`turboux-contract`; the lint engine of `turboux-lint` gives the findings) |
| `flow` | `flow` | In process (`turboux-contract`) |
| `tracker` | `tracker` | In process (`turboux-contract`) |
| `kit` | `kit` | In process (`turboux-contract`) |
| `unreal-index` | `unreal index` | In process (`turboux-contract`) |
| `concept-diff` | `concept diff` | In process (`turboux-contract`) |
| `export` (single and lite) | `build --single [--lite]` | In process (`turboux-build`) |
| `publish-page` | `build --exact` | In process (`turboux-build`) |
| `golden` | `build --no-overrides`, `golden capture` | Build in process; capture on the worker |
| `components` | `components extract` | Worker (template capture in a browser) |
| `intake-check` | `intake check` | Worker (browser) |
| `overrides-verify` | `overrides verify` | Worker (browser) |
| `sync` | copy of the page, `split`, `build`, `golden capture`, `golden compare` | Copy, split and build in process; capture and compare on the worker |

A tool runs on a blocking thread (`spawn_blocking`), so it never blocks a request. When the
service stops, the job ends at once with "stopped", and the tool thread stops at its next
output line: its output writer then fails, and the tools stop on an output error.

## Seams

| Seam | Where | Use |
|---|---|---|
| `IdentityProvider` | `turboux-live/src/identity.rs` | The user of a request. The host gives `LocalKey`; single sign-on gives another provider. |
| `ToolRunner` | `turboux-live/src/jobs.rs` | Runs the steps of a job. The host gives a `ToolSet`. |
| `CliTool` | `turboux-live/src/jobs.rs` | One in-process command. `host_tools` lists them. |
| `browser_tools` | `turboux-live/src/jobs.rs` | The ONE registration point of the browser tools of `turboux-capture` (`golden`, `components`, `intake`, `overrides`). When it returns them, the browser jobs run in process and the worker is no longer necessary. |
| `WorkerProcess` | `turboux-live/src/jobs.rs` | The external worker (`--worker`). |
| `CanvasStore` | `turboux-live/src/state.rs` | Saved canvas positions. The host gives `HostCanvasStore`. |

## Package

`python tools/package-rust.py` puts in a package:

- `TurboUX.exe` (the desktop shell with the host);
- `app/index.html`, `app/assets/`, `app/skills/`: the application files;
- `app/examples/live-demo/`: the demo project of the first start;
- `app/tux/runtime/`: the page runtime scripts of the live page builds (the host also has an
  embedded copy).

The in-process job kinds need no Node. The browser jobs need a worker: start the host with
`--worker` (Node and the `tux/` folder of a checkout), until `turboux-capture` registers its
tools.

## Tests

- `crates/turboux-live/tests/in_process_jobs.rs`: each in-process job kind on a copy of the demo
  with no worker; the browser jobs answer "worker not available".
- `tests/rust-http.test.js`, `tests/assets-http.test.js`: the host with a real MCP client.
- `tests/live-panels/app-run.mjs`: the application in a browser against the host
  (`turboui-host --port 4442`, then `node tests/live-panels/app-run.mjs --base ...`).
