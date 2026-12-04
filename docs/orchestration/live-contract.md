# Live contract

[Orchestration](README.md) | [Live projects](../live-projects.md) | [Live service in the Rust host](../rust-live-service.md)

This page is the behavior contract of live projects: routes, messages, file formats and rules.
Source files cite it as "live-contract.md <section>". The section numbers of this page are the
numbers of those citations: do not renumber them.

Sections 1, 2, 7, 11 and 12 are short. The other sections keep the content of the contract.

## Where the contract lives now

The contract was first built in JavaScript. The Rust crates and the TypeScript code now replace
most of that code. The JavaScript reference is still in the tree, with its tests, and will be
removed when the Rust and TypeScript suites are equal.

| Part | Current place | JavaScript reference (to be removed) |
|---|---|---|
| Live service (routes, writes, jobs, MCP) | `crates/turboux-live`, mounted by `rust-host` (`rust-host/src/live.rs`, `http.rs`) | `server/live*.js`, hook in `server/app.js` |
| Contract types, validation, storage, revisions, journal | `crates/turboux-core`; TypeScript types in `typed/generated/turboux-core.ts` | `tux/lib/project*.mjs`, checks in `server/live*.js` |
| Split, exact build, dev build, single build | `crates/turboux-build` | `tux/commands/build.mjs`, `split.mjs`, `tux/lib/legacy-html.mjs`, `chunks.mjs` |
| Tokens, components data, provenance fill, lint | `crates/turboux-lint` | `tux/commands/tokens.mjs`, `components.mjs`, `lint.mjs`, `tux/lint/` |
| Canvas document, freeze, scene, bindings, kit, flow, tracker, concept diff | `crates/turboux-contract` | `tux/lib/canvas-doc.mjs`, `contract.mjs`, `scene.mjs`, `unreal.mjs`, `kit.mjs` |
| Golden capture, template capture, intake check, override verify | `crates/turboux-capture` (not wired into the binary or the host yet) | `tux/lib/golden-*.mjs`, `cdp.mjs`, `intake.mjs` |
| Command line | `crates/turboux-cli` (binary `turboux`) | `tux/bin/tux.mjs` |
| Page runtime (bridge, overlay) | `typed/runtime/`, bundled to the generated files `tux/runtime/*.js` | none: the bundles are the shipped form |
| Live panels | `typed/live/` (React) | removed |
| Live host and Live view in the application | `src/live-host.js`, `live-view.js`, `live-tools.js` (a TypeScript port waits on a branch) | - |

The Node server (`node server/app.js`) and the Rust host both serve the live service. The
Rust host is the server of record (section 10.1).

## 1. Goal

TurboUX is a game UI authoring application: one spatial canvas with screens, connections, a
focused editor and Play. A live project is a project folder (format v2) in which each screen is
the real interactive mockup page. The application stays generic: no game name in the tool.

| Requirement | In the application |
|---|---|
| The mockup is the source of truth, with no regression | A live screen is the real mockup code in a frame. The golden set proves parity. |
| See the relations between menus | The canvas draws the screens and their links from `flow.json`. |
| Play the whole game flow | Play runs the live mockup. The canvas follows the current screen. |
| Work on the exact design | Edit mode on a live screen. A change is an override record that an agent later turns into source. |
| Per-item feedback | Comments on element IDs, stored by the server, shared by all users of the server. |
| AI content is flagged and reviewed | Provenance view and edit on a live screen. A project list of content to review. |
| Track what is in the game | Tracker panel: evidence level, game status, native assets, issues, per screen. |
| UX rules | Grid overlay on a live screen. Lint panel. |
| Easy to share | Export one HTML file from the application. |
| Several people work together | The server stores comments, overrides and status. |
| Bridge for agents | MCP tools read and write the same data. Contract freeze and pack. |

## 2. Paths and hard rules

| Name | Meaning |
|---|---|
| Tool | The clone of this repository. |
| Project | A live project folder. `examples/live-demo` is the generic example. A private project stays outside the repository (`<private-project>`). |
| Game tree | The source tree of the game. Read only. |

- The tool never writes in the game tree.
- Generic tool: no game name, no mockup function name and no mockup selector in tracked files. Project facts come from the project folder.
- Printable ASCII in new files. A comment says why.
- No regression: all existing tests pass at the end of a change.
- Never kill a process by image name. Stop only the processes that you started.
- Use only the ports that your task gives you.

## 3. Start of the application

Node reference server:

`node server/app.js --project <dir> [--project <dir>] [--port 4317] [--host 127.0.0.1]`

Rust host: `turboui-host` (crate `rust-host`) and the desktop shell take the same flags. See
[the live service in the Rust host](../rust-live-service.md) for its defaults.

- `--project` registers a v2 project folder. The environment variable `TURBOUX_LIVE_PROJECTS` (paths separated by `;`) does the same. The older `TURBOUI_LIVE_PROJECTS` is read when the new name is not set.
- `--host` other than loopback is the opt-in team mode. In that mode the Host check accepts the given host, and each `/api/` call still needs the session key. The default stays loopback only. Do not weaken the default checks.
- A live project ID is the `id` of `project.json`. It must match the existing ID rule of the store.

## 4. Server: live service

Current place: `crates/turboux-live`, mounted by `rust-host`. Reference: `server/live.js` and
the other `server/live*.js` modules. The hook in `server/app.js` is minimal: argument parsing,
one call in the request handler, one call to register the MCP tools.

### 4.1 Read routes (`GET`, session key required like the other `/api/` routes)

| Route | Returns |
|---|---|
| `/api/live/projects` | `[{ id, title, screens, states, ids, comments, revision }]` |
| `/api/live/<id>/summary` | Project facts, counts, last job results, per screen: `{ id, title, group, pattern, states: [{id,title}], defaultState, evidence, game, comments, lint: {error,warning,info}, contract: {revision,date}\|null, overrides }` |
| `/api/live/<id>/canvas` | `{ working, editor, revision }`: a canvas document in the EXISTING project schema (`src/spec.js`), generated from `flow.json` (section 4.4), merged with the saved frame positions when the store has them |
| `/api/live/<id>/flow` `states` `ids` `provenance` `rules` `tracker` `feedback` `overrides` | The project file content, plus `revision` |
| `/api/live/<id>/lint` | The last findings (`findings.json` shape) or `null` |
| `/api/live/<id>/contracts[/<screen>[/<rev>]]` | The list, or one `contract.json`, or the pack with `?pack=1` (markdown text) |

### 4.2 Write routes (`POST`, JSON body, session key)

| Route | Body | Effect |
|---|---|---|
| `/api/live/<id>/feedback` | `{ action: "add"\|"resolve"\|"reopen"\|"delete", comment?, commentId?, author }` | Appends to or updates `feedback/comments.json` of the project. Same record shape as `feedback import`. |
| `/api/live/<id>/provenance` | `{ expectedRevision, target: {match}\|{selector}, provenance, note, reviewer }` | Updates `provenance.json`. |
| `/api/live/<id>/tracker` | `{ expectedRevision, screen, patch }` | Updates `tracker/status.json`. |
| `/api/live/<id>/overrides` | `{ expectedRevision, upsert?: [record], remove?: [recordId] }` | Updates `overrides.json` (section 6.3). |
| `/api/live/<id>/jobs` | `{ type: "lint"\|"golden"\|"freeze"\|"export"\|"flow"\|"tracker", args }` | Starts one background job. Returns `{ jobId }`. One job per project at a time. |
| `GET /api/live/<id>/jobs/<jobId>` | - | `{ status: "running"\|"done"\|"failed", log (last 200 lines), result }` |

- Each mutable project file gets a top-level integer `revision`. A stale `expectedRevision` gives HTTP 409 and no write. Feedback `add` needs no revision (append).
- Each write is atomic (temporary file, then rename) and appends one line to `journal.jsonl` of the project: `{ date, actor, op, summary }`.
- Validate each body. Bound the sizes (a comment text: 2000 characters; a body: 256 KB). Never take a file path from a body.
- The reference ran a job as a child process of the `tux` command line. The Rust host runs most job kinds in process. See [Jobs](../rust-live-service.md#jobs).

### 4.3 Static live routes (`GET`, no key: the content is the application itself)

| Route | Serves |
|---|---|
| `/live/<id>/play/` and files under it | The dev build of the project, rebuilt when a project source file changed. Asset folders come from the project. The injected config has `service: { base: "/api/live/<id>" }`. Build: `crates/turboux-build` (reference: `buildHtml` of `tux/commands/build.mjs`). |
| `/live/<id>/thumb/<state>.png` | The golden picture of the state from the `golden/` folder of the project (section 4.5). `?w=384` gives a small JPEG. Rust: `crates/turboux-live/src/derive/thumb.rs` (reference: `tux/lib/flow-image.mjs`). |
| `/live/<id>/share/<file>` | Files written by the `export` job. |
| `/live/<id>/report/<lint\|flow\|tracker\|golden>.html` | Reports written by jobs. |

### 4.4 Canvas document

Current place: `crates/turboux-contract/src/canvas.rs`. Reference: `tux/lib/canvas-doc.mjs`.

`buildCanvasDoc({ project, flow, states, summary })` returns a definition that passes `parseSpec` of `src/spec.js`.

- One screen per flow screen. `reference.image` = `/live/<id>/thumb/<defaultState>.png`. `lane` = the flow group.
- One action or binding per flow edge, so the existing connection drawing shows the links. Back and global edges keep their kind.
- Each screen carries the extension field `live`: `{ project, screen, defaultState, states: [{ id, title }], pattern }`. `src/spec.js` accepts this field.
- The document stays under the 256 KB limit of the store.

### 4.5 Project golden folder

The `golden/` folder of the project holds the current golden set (pictures, geometry,
`index.json`). The `golden` job writes there. The lint, freeze, flow and tracker jobs read
there.

### 4.6 MCP tools

Current place: `crates/turboux-live/src/mcp.rs`. The names use the `turboux_` prefix. The
first contract used the `turboui_` prefix.

| Tool | Use |
|---|---|
| `turboux_live_inspect` | `{ project, kind: "summary"\|"flow"\|"states"\|"ids"\|"provenance"\|"lint"\|"feedback"\|"tracker"\|"overrides"\|"contract"\|"pack", screen?, state?, offset, limit }`. Bounded pages. |
| `turboux_live_feedback` | Add, resolve, reopen a comment. |
| `turboux_live_update` | `{ project, target: "tracker"\|"provenance"\|"overrides", expectedRevision, data }`. |
| `turboux_live_job` | Start a job or read its status. |

## 5. Frontend

### 5.1 Canvas, live frames, Play

Current place: `src/live-host.js`, `src/live-view.js`, `src/live-tools.js`, and the canvas code
of `src/`. A port to strict TypeScript waits on a branch (see [status](status.md)).

- The project picker lists the live projects of the server. No hard-coded game entry.
- A live project opens as a canvas document (`/api/live/<id>/canvas`). Frame positions save through the existing project save path.
- A live frame shows its picture and small badges: count of states, evidence level, open comments, lint errors.
- Selecting a live frame fills the inspector through `panels.inspector(...)` (section 5.2).
- "Edit contents" (double-click) on a live frame opens the **Live view**: an `<iframe>` of `/live/<id>/play/?tux-embed=1&tux-state=<state>` at the artboard size, in the focused editor area. A tool strip toggles Inspect, Comment, AI content, Grid, Edit (messages of section 6.2). A state strip switches the state.
- **Play** on a live project runs the same iframe with input focus. The application follows the messages `tux:state` and highlights the current frame on the canvas. A visible Exit control leaves Play. The mockup uses Escape and Backspace itself: the leave shortcut is one that the mockup does not use, and the application shows it.
- The capture-based projects and all existing features keep working.
- Generic cleanup: no game name in `src/`. The keyboard glyph profile and palette family names come from project or example data.
- The panels of section 5.2 mount in the left rail and the inspector.

### 5.2 Panels

Current place: `typed/live/` (React regions in strict TypeScript). `typed/live/compat.ts` gives
`createLiveApi`, and `typed/live/mount.tsx` gives `createLivePanels`. The former
`src/live-api.js` and `src/live-panels.js` are removed. See
[frontend migration](../frontend-migration.md).

`createLiveApi({ key })` wraps the routes of section 4 (fetch, session key, 409 handling).
`createLivePanels({ api, projectId, on })` returns:

```
{ css: "<style text>",
  sections: [ { id, title, render(container) } ],     // rail sections
  inspector(container, screenId),                      // content for a selected live frame
  element(container, elementMessage),                  // content for an element selected in the Live view
  refresh(kind) }
```

`on` is `{ openScreen(screenId, stateId), selectElement(elementId), toast(text) }`, given by the
live host.

| Section | Content |
|---|---|
| Tracker | The three answers (in the game, missing, content to review). A row per screen with evidence, game status, issues. Edit of evidence, game status, native assets, notes, issues. |
| Lint | Counts per rule. Findings grouped by screen. A finding opens its screen and state. "Run lint" starts the job and shows its log. |
| AI content | Each provenance record, with the screens that use it. Set `game`, `authored`, `ai-placeholder`, `ai-accepted`, `unknown`, with a note and a reviewer name. |
| Comments | Open comments by screen and element ID. Resolve, reopen. A comment opens its screen, state and element. |
| Overrides | Each override record: element, change, author. Remove one. "Pending source change" count. |
| Contracts | Per screen: last revision and date, Freeze (job), Diff with the previous revision, open the pack. |
| Share | Export the single file (full or light) through a job, then a download link. Capture the golden set. Open the reports. |

- The panels follow `DESIGN.md` (neutral dark chrome, 13 px text, compact rows).
- Tests use a standalone harness with fixture data (`tests/live-panels/`), and the real server.

## 6. Live runtime

Current place: `typed/runtime/` (strict TypeScript). `tools/package-runtime.mjs` bundles it to
the generated files `tux/runtime/live-bridge.js`, `overlay.js`, `harness.js` and
`asset-shim.js`. Do not edit the generated files. The override record model is
`typed/runtime/records.ts`; `tux/lib/records.generated.mjs` is its generated copy for the
reference tooling. The build that injects the runtime is `crates/turboux-build` (reference:
`tux/commands/build.mjs`).

### 6.1 Live bridge (`typed/runtime/bridge/`, injected in `<head>` after the config)

- State entry: URL parameter `tux-state=<id>` or message `{ tux: "enter", state }`. The bridge runs `defaults.before` and the `setup` steps of the state in REAL time (no frozen clock): `{advance}` and `{wait}` wait that long, `{key}` sends the key. The build puts the states in `window.__TUX__.states`.
- Screen tracking: every 250 ms the bridge evaluates `project.runtime.stateKey`. On a change it posts `{ tux: "state", key, screen, state }` to the parent. `screen` comes from a table `window.__TUX__.screens = [{ id, title, keys: [...] }]`, built from `flow.json` and the `stateKey` values of `golden/index.json`. Unknown key: longest prefix match, else `null`. The `when` expressions of section 8 item 6 come first.
- `tux-embed=1` hides the overlay launcher and the side tools of the page when the project gives a selector for them (`stage.chrome` of `project.json`: selectors to hide in embed mode).

### 6.2 Messages (all have the field `tux`; the bridge ignores a message from another origin)

| To the page | Meaning |
|---|---|
| `{ tux: "enter", state }` | Enter a state |
| `{ tux: "mode", inspect?, comments?, ai?, grid?, edit? }` | Set overlay modes |
| `{ tux: "select", id }` | Select and show an element |
| `{ tux: "reload", what: "overrides"\|"feedback"\|"provenance" }` | Read the data again from the server |

| To the parent | Meaning |
|---|---|
| `{ tux: "ready", project, build }` | The page is ready |
| `{ tux: "state", key, screen, state }` | The current screen changed |
| `{ tux: "selected", element: { id, path, component, rect, text, style, provenance, comments } }` | The user selected an element |
| `{ tux: "changed", what: "feedback"\|"overrides"\|"provenance" }` | The page wrote data |

Section 8 and section 9 add messages: `layout`, `leave`, `user`, `tree`, `insert`, `concept`.
`typed/runtime/messages.ts` holds the strict type of every message.

### 6.3 Overlay 2.0 (`typed/runtime/overlay/`)

- With `__TUX__.service`: comments go to the server (`/api/live/<id>/feedback`), with an author name asked once and kept in the browser. The overlay reads the comments again every 5 s. Without a service (single file): the existing local storage and export stay.
- Provenance: in the AI view, a click on an item sets its value and a note through the server.
- Grid: draws the project grid (`rules/grid.json` of the project, given in the config) over the stage. Key Alt+Shift+G.
- **Edit mode** (key Alt+Shift+E): select an element; drag to move with snap to the grid lines (Alt = free); handles to resize; double-click to edit a text; a small property box (color, background, font size, opacity, radius, hidden). Each change is one override record:
  `{ id, target: { id }|{ path }, screen, state|null, css: { translate?, width?, height?, color?, ... }, text?, note, author, date, status: "pending" }`.
- Overrides apply through one generated `<style id="tux-overrides">` and a text patch that is applied again after each render of the page (MutationObserver). A move uses the CSS `translate` property, so the layout of the neighbors does not change. The current runtime puts the override rules in a cascade layer, so that they win by construction ([phase contract](phase-contract.md) section 7, item 1).
- An override is a request for a source change. It is never the final form. The Overrides panel and MCP list them so an agent can make the real change in the module and remove the record.
- `build` puts `overrides.json` of the project in the dev and single builds. `--no-overrides` leaves them out. `--exact` never has them. With an empty override file the build output does not change (the golden parity stays).
- The overlay adds no element inside the stage, and does nothing while all modes are off.

## 7. Report format

Each implementation agent reports in this order:

1. What exists now: files, routes or functions, one real run with its output.
2. Evidence per requirement of the task. Say "not verified" when that is true.
3. What changed in existing files, file by file, one line each.
4. Problems, and what the next agent must know to integrate.
5. Processes and ports started and stopped.

The [phase contract](phase-contract.md) section 8 gives the longer format of the Rust phase.

## 8. Integration pass

Defects found in the running application after the first build, and the contract that fixes
each one.

| # | Defect | Contract |
|---|---|---|
| 1 | The overlay modes stay on when Play starts after a Live view (grid and panel visible in Play). | Play always starts with all modes off. A Live view starts with all modes off. The application sends `{ tux: "mode", inspect: false, comments: false, ai: false, grid: false, edit: false, panel: false }` after each `ready`, then the modes the user set in THIS view. |
| 2 | The overlay draws its own panel inside the scaled iframe: it is tiny and it repeats the inspector of the application. | In embed mode the overlay never shows its own panel or launcher. The selection outline, the handles and the comment markers stay. The property box of Edit mode stays in the page but is drawn at a readable size: the application sends `{ tux: "layout", scale }` (the CSS scale of the iframe) after `ready` and on each resize; the overlay scales its UI by `1 / scale`. |
| 3 | The application opens the demo project although the server was started with a live project. | With no `?live=` parameter and no restored session, the first live project of the server opens. |
| 4 | The seeded frame positions are sparse: "Fit all" gives about 10 % zoom. | The canvas document seeds a compact layout: lanes by group, wrapped rows, so "Fit all" at 1600 x 900 gives 20 % or more and the links stay readable. Saved positions still win. |
| 5 | The mockup stops key events in a capture listener, so overlay hotkeys can fail on its screens, and the leave key relies on keyup. | The bridge registers its capture listeners first (it is in `<head>`). It handles the overlay hotkeys and posts `{ tux: "leave" }` for Alt+Shift+X. Verified with real key events (CDP `Input.dispatchKeyEvent`) inside the iframe. |
| 6 | Screen tracking is coarse: fewer state keys than screens. | Each screen of `flow.json` gets a `when` expression (JavaScript, evaluated in the page, first true wins, most specific first). The build puts them in the config. The bridge uses them; the key table stays as the fallback. A test proves that each state of the project resolves to its flow screen. |
| 7 | The element panel shows the text "null". The `selected` message has no screen and state. | Fix the label. Pass `{ ...element, screen, state, key }` to `panels.element`. |
| 8 | Edit mode was tested on a fake service only. | Against the real server: move a block element, resize it, edit a text, check `overrides.json` and the journal, reload, then remove the records. Leave `overrides.json` with no record. |
| 9 | The recovery prompt of the application covers the top of the inspector. | The prompt does not cover a panel (move it or make it part of the top bar). |

## 9. Gap-closing wave

Goal: close the gaps between the live features and the requirement list of section 1. Layers:

| Layer | Current place | Reference |
|---|---|---|
| Project tooling | `crates/turboux-build`, `turboux-lint`, `turboux-contract`, `turboux-capture`, `turboux-cli` | `tux/commands/*`, `tux/lib/*` |
| Page runtime | `typed/runtime/` | `tux/runtime/*` (now generated from `typed/runtime/`) |
| Server and MCP | `crates/turboux-live` | `server/**` |
| Panels | `typed/live/` | removed |
| Application frontend | `src/**`, `tools/package.py`, generated HTML | - |

All rules of section 2 hold. Every new project file has `version` and, when the server writes
it, `revision`. Every server write follows section 4.2 (revision check, atomic write, journal
line, bounded and validated body).

In this section, `P` is the project folder and `tux <command>` is the command line: `turboux
<command>` in Rust, or `node tux/bin/tux.mjs <command>` for the reference.

### 9.1 Tokens

- The token registry is DERIVED from the project. It does not rewrite the sources.
- `tux tokens extract --project P [--golden dir]` writes `P/tokens/tokens.json`:
  `{ version, revision, groups: { color: [{ name, value, uses, files: [..], states: n }], fontSize: [...], radius: [...], fontFamily: [...] }, near: [{ group, a, b, distance }] }`.
  A name is stable: a value keeps its name on the next run. A first name is generated (`color.<family>.<n>`, `size.<n>`). The owner can rename a token (panel). `near` lists pairs of almost equal values (merge candidates, report only).
- Lint `token.no-raw-value`: the allowed values are the registry values. A value that is not in the registry is a NEW finding.
- Edit mode: the property box offers the tokens of the group first (swatches, size list). A free value is possible and sets `offToken: true` on the record. The contract and the pack name the token of each style value.

### 9.2 Components

- `tux components extract --project P --golden dir` writes `P/components/components.json`:
  `{ version, revision, components: [{ id, title, pattern, selectors: [..], instances: { <screen>: n }, template: "templates/<id>.html"|null, props: [{ name, kind: "text"|"image" }], recipe, status: "mapped"|"candidate" }] }`.
  Sources: the `component` fields of `ids/*.json` (status `mapped`), and clusters of repeated unmapped elements with the same class signature (status `candidate`: possible one-off).
- A template is the sanitized outer HTML of one representative instance, captured in a browser pass: no `<script>`, no `on*` attribute, no `javascript:` URL, no `<iframe>`, no `<object>`.
- Lint rule `component.no-anonymous` (info, ratchet): repeated unmapped clusters per screen.
- Insert in Edit mode: "Add component" puts a clone of a template in the page. It is one override record: `{ op: "insert", component, target: { id }|{ path } (the parent), index, css: { translate, width, height }, text: { <prop>: value }, screen, state, ... }`. The bridge applies inserts after each render and marks the node `data-tux-inserted="<record id>"`. An inserted node can then be moved, resized, retexted and removed like any element.
- `op` defaults to `"set"` for the records of section 6.3.

### 9.3 Override to source

- Record status: `pending` -> `requested` (handed to an agent, with a note) -> removed when applied, or `rejected` with a reason. `proposed` is the status of a record made by a tool (9.8); the owner accepts it (`pending`) or drops it.
- `tux overrides list --project P [--status s] [--md file]`: per record the target, selector, screen, state, change, and SOURCE HINTS: files and lines of `styles/` and `modules/` that hold the classes or the text of the target.
- `tux overrides verify --project P --records id,id --golden dir`: (A) captures the affected states from a build WITH the records (the wanted result), (B) captures the same states from a build with `--no-overrides` (the edited source). A against B must be equal for the element and its neighbors. All other states are compared with the project golden set: a difference there is a regression. Exit 0 only when both hold. `--close` then removes the records and writes the journal.
- The source of truth question: `tux build --exact` of the project is the full single page. The split and the exact build are lossless both ways. A source change is made in the project modules; the job `publish-page` (9.11) gives the page file that the owner copies to the game tree. The tool never writes in the game tree.

### 9.4 Game bindings, read-only Unreal adapter

- `P/project.json` `game`: `{ root, content: ["..."], source: ["..."], assetPrefixes: ["WBP_", "W_", "M_", "MI_", "MF_", "T_", "DT_", "DA_", "NS_", "IA_", "IMC_", "CUI_", ...] }`. Project data. The tool reads the game tree and NEVER writes there.
- `tux unreal index --project P` writes `P/.turboux/unreal-index.json`: assets by FILE NAME only (`name`, relative path, modified time, size) for `.uasset` files whose name starts with a listed prefix; C++ classes from headers (`UCLASS` / `USTRUCT` name, file, line). The tool never opens the content of a `.uasset` file.
- `P/bindings/unreal.json` (existing file, extended): `{ ..., revision, screens: { <screen>: { widget, class, definition, note } }, elements: { <elementId>: { widget, class, asset, verdict: "REUSE"|"EXTEND"|"NEW"|null, note } }, assets: { <provenance key>: { asset, note } } }`.
- Each binding is resolved against the index: `found` (path, modified time), `missing`, `ambiguous` (candidates). The `native` names of `tracker/status.json` are resolved the same way.
- Tracker: binding coverage per screen (bound elements / elements with an ID), and the list of missing names.

### 9.5 Screen spec: the authored part of a contract

- `P/screens/<screen>/screen.json`: `{ version, revision, data: [{ field, type, owner, read, event, note }], intents: [{ id, label, pad, key, states: [..], source: "measured"|"authored" }], focus: { onOpen, afterBack, note }, dependencies: [..], reviewer }`.
- `tux freeze` measures the intents per state from the action bar (rules of `P/rules/navigation.json`) and merges them with the authored ones. The contract and the pack get the sections Data, Input, Focus, Bindings (9.4), Tokens (9.1).

### 9.6 Lint decisions

- `P/rules/decisions.json`: `{ version, revision, decisions: { <key>: { decision: "exception"|"fix"|"wontfix", owner, reason, date } } }`. A key is a finding key, or a group key `<rule>|<screen>`.
- The lint output carries the decision of each finding. A finding with the decision `exception` is not an error. The panel sets decisions per finding or per group.

### 9.7 Provenance coverage

- `tux provenance fill --project P` adds one `unknown` rule per folder or name pattern for each asset file with no rule, with a hint. It never sets another value.
- Panel: multi-select and bulk set, filter by value, by folder, by screen.
- `tux unreal provenance-plan --project P --out file`: for each provenance record with a bound game asset (9.4), the metadata tags to set in the game (`TurboUX.Provenance`, `TurboUX.Id`). It is a plan file for an integration agent. The tool sets nothing in the game.

### 9.8 Concepts: artist or Figma intake on a screen

- `P/concepts/<screen>/<conceptId>/`: `concept.json` `{ version, id, screen, state, title, author, date, image: "image.png"|"image.jpg", layers: "layers.json"|null, provenance: "authored", status: "open"|"applied"|"dropped" }`, the picture, and optionally a layer file in the scene document format of the Figma adapter (`adapters/figma`, `src/interchange.js`).
- Upload: `PUT /api/live/<id>/concepts/<screen>/<conceptId>/image` (body = the bytes, `Content-Type: image/png` or `image/jpeg`, 16 MB maximum, magic bytes checked, the server names the file). `POST /api/live/<id>/concepts` for the JSON part and the optional layers (2 MB maximum).
- Live view tool "Concept": draws the picture over the stage (in the overlay layer, not in the stage) with an opacity slider and a difference blend. Message: `{ tux: "concept", url|null, opacity, blend: "normal"|"difference" }`.
- `tux concept diff --project P --screen s --concept c --golden dir`: maps each layer to an element by rectangle overlap. Output: matched pairs with their delta, layers with no element, elements with no layer. With `--propose` it writes override records with `status: "proposed"` and `source: { concept }`.

### 9.9 One-shot kit and intake

- `tux kit --project P --out file.html`: ONE HTML file for a colleague who prototypes with an LLM. It holds the stage at 1920 x 1080 with the fit code, the grid overlay, the tokens as CSS variables, the fonts, the component templates with their CSS, an empty example screen, and a comment block `RULES FOR THE MODEL` (grid, navigation rules from `rules/navigation.json`, token and component lists, "do not invent a game name").
- Intake: `PUT /api/live/<id>/intake/<name>/page` (HTML, 16 MB maximum). The file is UNTRUSTED. It is served only at `/live/<id>/intake/<name>/` with the header `Content-Security-Policy: sandbox allow-scripts` (no same-origin: it cannot call the API) and never inside the application origin without the sandbox.
- `tux intake check --project P --name n`: opens the page in the headless browser (no network), captures 1920 x 1080, and reports: block edges against the grid, shoulder prompt pairs (double navigation), raw values against the tokens, fonts. It writes `P/intake/<n>/report.json`, `report.md` and a `spec.md` skeleton.

### 9.10 Users, presence, pulse

- The application asks the user name once (stored in the browser). It is the `author` of each write. The application sends `{ tux: "user", name }` to the page; the page uses it for comments and override records.
- `POST /api/live/<id>/presence` `{ name, screen, state }` every 10 s (kept in memory, 30 s time to live). `GET /api/live/<id>/pulse` -> `{ revision, revisions, presence: [{ name, screen, state }], job }`: one cheap call every 3 s replaces the separate polls. A frame shows the initials of the users on it.
- Test: two browser contexts on one server. A comment, an override and a tracker edit of user A appear for user B within 5 s, with the name of A.
- The Rust live service also has a server-sent events stream. Its shape does not match the client yet (see [status](status.md)).

### 9.11 Sync, publish, finer modules

- `P/project.json` `source.path`: the absolute path of the single page that the project follows (read only).
- Job `sync`: copies the page to `P/.turboux/sync/<date>/`, runs `tux split` on the copy, then the golden capture and a compare with the previous set. Result: changed modules, changed states, report link. `tux split` detects a module that changed BOTH in the project and in the page since the last split: it stops and lists the conflicts (no overwrite without `--theirs` or `--ours` per module).
- Job `publish-page`: `tux build --exact` to `P/.turboux/page/<file>`, with its sha256. The owner copies it.
- Finer modules: `tux split --granularity declaration` cuts each script at top-level statements and groups the chunks into files by the rules of `P/split.groups.json` (`[{ group: "screens/home", match: "<regex on the declared names or the banner>" }]`, first match wins, default group = the script). A chunk starts with the marker comment `/*tux:chunk <n>*/` in the file; the build removes the markers and restores the original order. HARD: `tux build --exact` stays byte-equal to the page, and the state parity of the project holds. The lint baseline is regenerated after the path change.

### 9.12 Live screens in the existing tools

- Layers rail on a live screen: the element tree of the current state. `{ tux: "tree" }` -> `{ tux: "tree", nodes: [{ id, path, component, rect, depth, inserted }] }`. Selecting a row selects the element in the page, and the reverse.
- Elements palette on a live project: the component registry (9.2). A click or a drop inserts the component in the Live view (Edit mode). Message to the page: `{ tux: "insert", component, at: [x, y]|null }`.
- Export menu on a live project: Scene JSON (from the contract of the selected screen, in the scene document format of `src/interchange.js`), the pack, the UMG mapping report (pack + bindings), the single HTML file.
- Inputs tool on a live screen: the intents of the current state (9.5).

### 9.13 Routes added by this wave

Read: `/api/live/<id>/tokens`, `components`, `bindings` (with resolution), `decisions`, `spec/<screen>`, `concepts[/<screen>]`, `intake`, `pulse`, `unreal-index?query=` (name search, 50 results maximum).

Write: `tokens` (rename), `bindings`, `decisions`, `spec/<screen>`, `concepts`, `presence`, `overrides` (status change, `op: "insert"` records), `provenance` (bulk: `targets: [...]`).

Static: `/live/<id>/concept/<screen>/<conceptId>/<file>`, `/live/<id>/intake/<name>/` (sandbox), `/live/<id>/kit/<file>`, `/live/<id>/page/<file>`, `/live/<id>/template/<componentId>.html` (served as text, never as a page).

Jobs: `tokens`, `components`, `unreal-index`, `sync`, `publish-page`, `kit`, `intake-check`, `concept-diff`, `overrides-verify`, `provenance-fill`.

MCP: `turboux_live_inspect` gains the kinds `tokens`, `components`, `bindings`, `decisions`, `spec`, `concepts`, `intake`; `turboux_live_update` gains the targets `bindings`, `decisions`, `spec`, `tokens`.

## 10. Rust port

The live features move to the Rust host, and the application must be feature complete there.
The project tooling moves to Rust too (section 12).

### 10.1 Architecture of the Rust port

Places: `rust-host/**`, `desktop-host/**`, `crates/turboux-live`, `tests/rust-*.test.js`.

- The Rust host is the server of record: storage, revisions, journal, authentication, routes, static files, presence. It must serve every route of sections 4 and 9 with the SAME request and response shapes as the Node server. One test suite runs against both hosts.
- Jobs: the first plan ran the JavaScript tooling as a WORKER (a child process with a fixed argument list). The tree now runs most job kinds in process, in the Rust crates. The browser jobs still go to the worker (`--worker`) until `turboux-capture` registers its tools in `jobs::browser_tools()`. See [Jobs](../rust-live-service.md#jobs).
- The host works without a worker: reading, Live view, Play, comments, overrides, tracker and bindings do not need it. A browser job then answers "worker not available".
- The live page (`/live/<id>/play/`) is built by the tooling. The host serves the cached build `P/.turboux/build/dev/` and rebuilds it when a project source file changed. Per-request data (overrides, feedback, provenance, the user) is NOT baked in the page: the page reads it from the service at load. The build stays free of per-request data when a service is present.
- Identity seam: every request is resolved to a `User { id, name, roles }` by ONE function (`IdentityProvider`, `crates/turboux-live/src/identity.rs`). Local mode: the session key gives the local user, and the name comes from the client. Hosted mode: an OpenID Connect provider fills the same struct (`crates/turboux-live/src/oidc`, see [hosted sign-in](../hosted-sign-in.md)). No route reads a key or a header by itself.
- Bind seam for hosting: the bind address and the allowed origins come from configuration. Default: loopback.
- Exporter seam: the export jobs (single HTML file, project archive, page file, kit) are listed by one registry, so a hosted session can offer them as downloads.
- No Node at run time for the non-job features. Never share one data root between two running hosts.

## 11. Stack decisions

| Subject | Decision |
|---|---|
| Server and tooling | Rust. |
| Browser code | Strict TypeScript only. React for the application panels. three, react-three-fiber, drei and rapier where a 3D view is needed. |
| Desktop shell | Tauri. |
| Run targets | One product, three ways to run it: packaged desktop application, local web application, hosted deployment (containers, Kubernetes) for several users. |
| Sign-in in hosted mode | OpenID Connect, tested against a local mock provider. |
| Name | TurboUX everywhere, after one rename pass with a one-time data migration. The pass is not done yet. |
| Priority | Stability and security. |

## 12. Target architecture

| Part | Language | Content |
|---|---|---|
| `turboux-core` | Rust | The project model and every contract type (`serde`), validation, revisions and journal, storage trait. |
| `turboux-build`, `turboux-lint`, `turboux-contract` | Rust | The pure data tooling: split and exact build, tokens, components registry, lint rules, contract freeze and diff, bindings resolution, game index, scene export, kit. |
| `turboux-capture` | Rust | Headless browser control over the Chrome DevTools Protocol: golden capture and compare, template capture, intake check, override verify. No Node at run time. |
| `turboux-live` | Rust | axum router: routes, static files, uploads, in-process jobs, identity, roles, server-sent events, MCP. |
| `turboux-cli` | Rust | The binary `turboux`: the tooling commands, later `serve`. |
| `rust-host`, `desktop-host` | Rust | The host that mounts the live router, and the Tauri shell. |
| Generated types | - | TypeScript types generated from the Rust contract types. A shape change breaks both builds. |
| Application frontend | TypeScript + React | In `typed/`, strict. |
| Page runtime | TypeScript | The bridge and the overlay, bundled to one injected script. It stays dependency-free and small. |
| JavaScript reference | - | `server/live*.js` and `tux/**/*.mjs` stay only as the behavior reference with their tests until the Rust suites are equal. Then they are removed. No new feature goes into them. |

Rules for the Rust code:

- No `unsafe` without a written reason.
- No panic on input: every request and file is untrusted, so return an error.
- Bounded sizes and timeouts on every read.
- Path handling through one audited function.
- `clippy` clean with warnings as errors.
- Tests run the SAME request suites as the JavaScript reference.
- Golden parity and the byte-exact build are the acceptance checks of the tooling port.
