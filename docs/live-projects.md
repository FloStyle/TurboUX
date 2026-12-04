# Live projects

A live project is a project folder (format v2) that the local service serves. Each screen of a live project is the real interactive page of the project, not a capture.

The behavior contract (routes, messages, file formats) is the [live contract](orchestration/live-contract.md).

## Open a live project

1. Start the service with the project folder:

   ~~~powershell
   node server/app.js --project "<project folder>" --port 4317
   ~~~

2. Open the printed address in a browser.
3. Open **Project** and choose an entry under **Live projects (local service)**.

A link can also open the project directly: `index.html?live=<project id>`.

`--project` is repeatable. The environment variable `TURBOUX_LIVE_PROJECTS` (paths separated by `;`) adds folders; the older `TURBOUI_LIVE_PROJECTS` is read when the new name is not set. `--host <name>` is the opt-in team mode: the server listens on that name, the Host check accepts that name only, and each `/api/` call still needs the session key. A wildcard address is refused. The default stays loopback only.

With no `?live=` parameter and no tab of this browser session, the application opens the first live project of the service. The generic example stays in the **Project** menu. When no live project is available, the generic example opens.

When you open `index.html` from a file, the service is not available. The picker then shows no live projects, and the other projects work as before.

## The demo project and the first start

`examples/live-demo` is a small generic live project: a synthetic menu mockup of a fictional game (title screen, main menu, collection with tabs, settings, two popups), 16 states and a golden set. The page source is `examples/live-demo/source/demo.html`; `tux split` made the project from it.

With no `--project` flag and no project in the environment, the server copies the demo project once into the data root (`<data root>/projects/live-demo`) and serves the copy. The service writes comments, override records and job results into a project folder: the copy keeps the repository folder unchanged. A later start reuses the copy and its data. `--no-demo` starts with no live project.

## Canvas

- Each frame shows the golden picture of the default state of its screen. A frame that is small on the screen loads the 384 px picture.
- The badges of a frame show the count of states, the evidence level, the open comments and the lint errors. The badges come from `GET /api/live/<id>/summary`.
- The links come from the edges of `flow.json`. **View** sets the links to the selection (default) or to all links.
- At far zoom, the title of a live frame is drawn over its picture.
- The first layout puts each group of `flow.json` in a box, in group order. The start screen is first. **Fit** shows all the frames at 20 % zoom or more in a 1600 x 900 window. The layout comes from `src/live-layout.js`, which `tux/lib/canvas-doc.mjs` also uses.
- Drag frames to arrange them. **Save** stores the frame positions in the local project library. The service merges the saved positions into the canvas document of the project.

## Inspector and rail

- Select a live frame: the inspector shows the screen panel (tracker, lint, comments, provenance, contract, overrides).
- The **Panels** menu of the canvas tool row lists one entry for each panel section of the project (see Panels menu). The entries are present for a live project only.

## Live view

Double-click a live frame, or use **Edit** or **Edit contents**, to open the Live view.

| Control | Effect |
|---|---|
| State strip | Enters the state in the page (`{ tux: "enter", state }`). The page is not loaded again. |
| Inspect, Comment, AI content, Grid, Edit | Set the overlay modes of the page (`{ tux: "mode", ... }`). Each Live view starts with all modes off. Inspect, Comment and Edit take the clicks on the page: a click selects the element and the game never sees it. Comment then shows the comment form of the element in the inspector. |
| Element selection in the page | The inspector shows the element panel. |
| Reload | Loads the page again. |
| Close, Escape | Returns to the canvas. Escape works when the keyboard focus is in the application, not in the page. |

The page always renders at 1920 x 1080. A CSS transform scales it to the box. The application sends `{ tux: "layout", scale }` after `ready` and on each change of the scale, so that the page draws its own controls at a readable size.

After each `ready` message, the application sends a `mode` message with all modes off (`panel: false` too), then the modes that the user set in this view.

## Play

Select a live frame and use **Play** (or **Play from here** in the inspector).

- The page gets the keyboard focus. The page reads the gamepad itself.
- The bar shows the screens that you visited. The current screen is in bold.
- **Map** shows a mini map of the frames. The bright frame is the current screen.
- **Show on canvas** makes the page small and shows the canvas. The canvas marks the current frame and keeps it in view. **Expand** makes the page large again.
- Play starts with all overlay modes off.
- **Exit Play** or **Alt+Shift+X** stops Play. The page sends `{ tux: "leave" }` for Alt+Shift+X; the application also detects the key itself. The page uses Escape and Backspace as game keys, so these keys do not stop Play.
- After Play, the canvas selects the last current screen.

## Your name

The application asks your name once, when it opens a live project for the first time: the name field opens in the top bar. **Save name** keeps the name in this browser (`localStorage` key `turboux.user`; the older key `turboui.user` is read when the new key is empty). Click your initials in the top bar to change the name.

- The name is the author of your comments and override records: the application sends `{ tux: "user", name }` to the page after each `ready`.
- The name is the author of the jobs that the application starts itself (the single HTML file of the Export menu).
- The panels read the name through `on.user()`.

## Live updates and presence

| Server | Behaviour |
|---|---|
| Has `GET /api/live/<id>/pulse` | The application reads the pulse every 3 s. On a revision change it refreshes the badges, gives the pulse to `panels.pulse(...)` (the panels reload each view of a changed kind once), and sends `{ tux: "reload", what }` to the page for `overrides`, `feedback` and `provenance`. |
| Has no pulse route | The application reads `GET /api/live/projects` every 5 s and compares the revision of the project. A change calls `panels.refresh(kind)` for all kinds. |

### Capabilities of the server

`GET /api/live/projects` and the summary give `capabilities`: the optional routes of this server (`pulse`, `presence`, `spec`, `components`, `concepts`, `scene`, `bindings`, ...). The application reads the list when it opens a project: a listed route that answers 404 (a screen with no spec or no contract) stays present. An older server gives no list: the application then marks a route absent after a 404 with the body "Not found".
| Has `POST /api/live/<id>/presence` | The application sends `{ name, screen, state }` every 10 s and on each change of the screen or the state. |

- A frame shows the initials of each other user on its screen (a badge with a round border). The Live view bar shows the initials of the other users on the current screen.
- Your own name is not shown.

## Server not reachable

When the service does not answer, each poll doubles its delay, up to 30 s. The top bar shows one state: **Server not reachable, retry in N s**. Click the state to retry now. When the service answers again, the state goes away. A restarted service has a new session key: the application reads the key again after one HTTP 401.

## Events stream (optional)

When the project list names the capability `events`, the application reads the live updates from a server-sent events stream instead of the 3 s pulse. The Rust live service (`crates/turboux-live/src/events.rs`) gives the stream; the Node server does not, and the application polls the pulse there. The client is `typed/live/host/events.ts`:

1. `POST /api/live/<id>/events/ticket` with the session key and the body `{}`. The answer is `{ ticket, expiresIn, url }`. A ticket is single use, valid 60 s, and bound to the user of the POST.
2. `GET /api/live/<id>/events?ticket=<ticket>` gives `text/event-stream`. Each event has one JSON object as data:

| Event | Data | Client action |
|---|---|---|
| `hello` | The JSON of `GET /pulse`. Always the first event. | Confirms the stream, then applies the pulse. |
| `revision` | `kind` (`disk` for a change by another program), `revision`, `revisions`, `op`, `actor` | Reads `GET /pulse` once (150 ms debounce). |
| `presence` | `presence` (the user list) | Reads `GET /pulse` once (150 ms debounce). |
| `job` | `jobId`, `type`, `status`, `started`, `finished` | Reads `GET /pulse` once (150 ms debounce). |
| `drop` | `reason`, `missed`: the client fell behind | Reconnects with a new ticket. |

A guard checks each payload (`typed/live/guards.ts`); the client ignores a payload that the guard refuses. The server also sends a comment line every 15 s, which `EventSource` does not expose. The client takes a new ticket for each connection. After an error or a `drop` it waits 6 s, then doubles the delay up to 30 s. A 404 on the ticket route makes the application poll the pulse. When three streams in a row open without `hello` in 15 s, the application also polls the pulse.

## Live host

The live host is strict TypeScript in `typed/live/host/`, bundled in `assets/vendor/react-assets.js` as `TurboUIAssets.liveHost`. `src/main.js` calls `liveHost.create(bridge)`. The `LegacyBridge` type of `host.ts` lists what the canvas gives: the service connection, the screens of the open document, the frame layout, follow and reveal a frame, redraw, open a project document, a toast, and the canvas elements. The host gives back the project list, `attach`, `open`, and the hooks of `flow.js` (`liveCanvas`).

| Module | Role |
|---|---|
| `protocol.ts` | `PageLink`: the typed messages of `typed/runtime/messages.ts`, origin and source checks, `parseParentMessage`, flood limits, queue until `ready`, resend after each `ready`. |
| `view.ts` | The Live view and Play. |
| `project.ts`, `events.ts` | Pulse or events stream, presence, server-down back-off, user name, canvas document. |
| `tools.ts` | User name menu, Inputs table, export entries. |
| `layout.ts` | The seeded layout. `tools/package-typed.mjs` emits it to `src/live-layout.js` for `tux/lib/canvas-doc.mjs`. |
| `ids.ts`, `logic.ts`, `dom.ts` | Branded IDs and URLs, pure helpers, DOM helpers and the `Scope` that releases every listener and timer. |

Trust rules of the host:

- A message of the page is accepted only from the origin of the application and from the window of the frame, then `parseParentMessage` checks it.
- At most 300 page messages per second are kept. A newer `state`, `tree`, `selected`, `concept` or `entered` message replaces a waiting one. One flush per task handles the queue.
- The host makes its DOM with text nodes only. Server and page strings are never parsed as HTML.
- A link of the server (export file, concept picture) is used only when it is a same-origin path under the expected `/live/<id>/...` prefix.
- The frame URL is built with `URL` and `URLSearchParams` from checked IDs.

The frame has `allow="gamepad"`, `referrerpolicy="no-referrer"` and no `sandbox` attribute. The mockup needs scripts, its same-origin storage and the session-key calls of the service. A sandbox without `allow-same-origin` gives the page an opaque origin: its messages have the origin `null` and the host refuses them, its storage throws, and the service calls fail. The only sandbox that keeps the page working is `allow-scripts allow-same-origin`, and a same-origin page can remove that sandbox itself, so it protects nothing. The boundary is the message check and the service routes. The end-to-end run checks the attributes.

## Live view tools

| Tool | Where | Effect |
|---|---|---|
| Layers | Right panel, top, while a Live view is open (not in Play) | The element tree of the current state. The application asks the page with `{ tux: "tree", watch: true }` after each `ready`; the page answers `{ tux: "tree", nodes }`. A click on a row sends `{ tux: "select", id }`. A `selected` message from the page marks its row. |
| Concept | End of the state row | Shows the concept picture of the screen over the page: `{ tux: "concept", url, opacity, blend }`. The slider sets the opacity. **Difference** shows the pixels that differ. The tool is off when the screen has no concept; its tooltip gives the reason. The Concepts panel opens the same tool (`on.showConcept`). |
| Elements | **Add element** in the canvas tool row | For a live project, the left panel lists the component registry (`GET /api/live/<id>/components`). A click inserts the component in the Live view. A drag onto the page inserts it at the drop point, in design pixels. Both turn Edit mode on and send `{ tux: "insert", component, at }`. With no Live view open, the Live view of the selected screen opens first. |
| Inputs | **Panels > Inputs** | For a live project, the right panel lists the intents of the current state (pad and key) from `GET /api/live/<id>/spec/<screen>`. With no spec, the panel gives the reason. |

## Export menu

For a live project, **Export** has a **Live screen** group. The selected screen is the screen of the Live view, else the selected frame.

| Entry | Result |
|---|---|
| Scene JSON | `GET /api/live/<id>/scene/<screen>[?rev=N&state=S]`: the scene document of `src/interchange.js`, built from the latest contract of the screen (`tux/lib/scene.mjs`). With no contract the server answers 404 "No contract for <screen>: freeze the screen first", and the application shows that text. An older server with no scene route: the application downloads the contract JSON of the screen and says so. |
| Pack (markdown) | The pack of the last contract of the screen. |
| UMG mapping report | One markdown file: the bindings of the screen (`GET /api/live/<id>/bindings`), then the pack. |
| Single HTML file | Starts the `export` job (as the Share panel), then shows a download link. |

**Project JSON** stays. **Scene / Figma JSON**, **UMG mapping report** (capture) and **Import scene/style subset** are off for a live project: a live screen has no authored controls. The tooltip gives the reason.

## Results of the panel jobs

| Job | Result in the panel |
|---|---|
| `overrides-verify` (Overrides, select records) | **Verify** compares the build with the records against the build of the edited source; **Verify and close** also removes the records when both agree. The CLI writes `verify.json`; the job result carries `ok`, `mismatches` and `regressions` (per state: the notes and the first element differences), and the panel lists them. A record for all states (no `state`) is checked in every state that shows its target ID, not only in the states of its screen. A different source ends the job "done" with `ok: false`; a run error fails the job. |
| `sync` (Sync) | A module changed in the project AND in the page stops the split: the job ends "done" with `conflicts` (the module files) and runs no capture. The summary gives `source: { path, file, sha256, splitAt }`, the page that the project follows. |
| `lint` (Lint) | A finding with the owner decision `exception` is not an error: the counts (frame badges, summary, panel, job result) put it under info, and it is not new work. The job result also gives `exceptions`. |

## Panels menu

The **Panels** menu of the canvas tool row lists the panel tools of the application, then a **Live** label, then one entry for each panel section of the project. An entry opens its section in the left panel.

## Names of the live service

| Item | Name | Older name, still accepted |
|---|---|---|
| Session key header of the live routes | `X-TurboUX-Key` | `X-TurboUI-Key` |
| MCP tools | `turboux_live_inspect`, `turboux_live_feedback`, `turboux_live_update`, `turboux_live_job` | none |
| Live project folders | `TURBOUX_LIVE_PROJECTS` | `TURBOUI_LIVE_PROJECTS` |
| Ports of the browser jobs | `TURBOUX_GOLDEN_HTTP_PORT`, `TURBOUX_GOLDEN_CDP_PORT` | `TURBOUI_GOLDEN_HTTP_PORT`, `TURBOUI_GOLDEN_CDP_PORT` |

The other identifiers of the application (`turboui-project`, storage keys, `TURBOUI_PORT`, `TURBOUI_DATA_ROOT`) keep their names until the rename pass.

## Tests

| Suite | Command |
|---|---|
| Service, frontend and integration | `node --test tests/*.test.js` |
| Panels | `node --test tests/live-panels/*.test.mjs` |
| Panels in a browser | Start `node tests/live-panels/fake-server.mjs --port 4441 --fixtures`, then `node tests/live-panels/interact.mjs --fake`, `keys.mjs`, `shoot.mjs --out <folder>` and `leaks.mjs` (each with `--base http://127.0.0.1:4441`). |
| Panels in the application | Start `node server/app.js --port 4442`, then `node tests/live-panels/app-run.mjs --base http://127.0.0.1:4442 --out <folder>`. |
| Live host | `node --test tests/live-host/*.test.mjs` (page link, events client, URLs, layout parity). In the application: `node tests/live-host/app-e2e.mjs --port 4451 --cdp 9561 --out <folder>` starts the Node server on a temporary data root and runs the end-to-end list at 1600 x 900 and 1366 x 768. `--project <copy of a project>` runs the smoke list on that project. `node tests/live-host/events-e2e.mjs --server rust --port 4710 --cdp 4711` (after `cargo build --manifest-path rust-host/Cargo.toml`) checks the events stream against the Rust host; `--server node` checks the pulse polling against the Node server. |
| Tooling and page runtime | `node --test --test-timeout=600000 tests/tux/*.test.mjs` |

The data-driven tests run on `examples/live-demo`. Set `TURBOUX_PRIVATE_PROJECT` to a project folder outside the repository to run them on that project too; a test label never shows its path. The browser tests need an installed Edge or Chrome, and skip without one.

## Recovery of tabs

When the browser keeps tabs of an earlier session, a strip under the tabs offers **Recover** and **Discard recovery**. The strip covers no panel.

## Limits

- The application closes the page when you leave the Live view or Play: a hidden page keeps its videos and sound. The next open loads the page again.
- A page can stop each keydown in its own capture listener. The application then detects Alt+Shift+X on the key release.
- The Rust host serves the live routes (`rust-host/src/live.rs`, see [the live service in the Rust host](rust-live-service.md)). The Node server stays the reference for the tests until it is removed; it has no events stream.
- The gamepad path is not verified with hardware.
