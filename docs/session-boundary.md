# Live browser session commands

Project commands and live UI actions have different revision boundaries. Project mutations use `turboui_project_command`, full model validation, saved revision history and the existing origin guards. View actions do not fabricate project edits merely to enter a workspace or move a camera.

`turboux_session_inspect` lists connected browser sessions and the exact 14 named action schemas. Select an explicit session ID, inspect its current view revision, then call `turboux_session_command` with that revision. The response is **queued**, not completed. Inspect the returned request ID until the browser acknowledges `applied` or `refused`. `pending` and `unconfirmed` are not success. The app's Help → MCP command catalog includes these action names and UI paths alongside project commands.

The current named actions cover workspace/subview/filter selection; Canvas mode/panels/camera/selection/view preferences; input device choice; open or saved project tab selection/explicit close; and browser-local font/icon collection import/export/removal. They never accept arbitrary JavaScript, selectors, filesystem paths or network URLs. Runtime schema validation rejects unknown fields and invalid enum values before an action runs. Existing UI handlers remain the implementation for view controls; offline collection actions use the same validators and IndexedDB operations as the UI. Shared binary asset and project commands remain the route for persistent authored data.

Each synchronization fetch times out after eight seconds and retries; acknowledgment state is retained until a successful sync. Page hide cancels the scheduled poll. Page show resumes it with a single in-flight owner, including a persisted page restoration; a hidden page does not start actions from a newly returned response. The focused test dispatches persisted lifecycle events and checks that requests do not overlap, rather than claiming actual browser bfcache eligibility.

The browser also checks the view revision immediately before execution. Human changes to visible form values, selection, filters, camera, project revision and tracked preferences (including input-summary visibility) invalidate an older request. Named searches resolve the visible matching control, so docked hidden workspace fields cannot intercept an action or pollute its inspected filter value. Named action completion advances the view revision. A client must inspect and re-evaluate its intended action after a stale refusal, not retry blindly.

There are at most eight remembered browser sessions, one pending action per session, and five bounded recent results. Sessions become offline after 15 seconds without synchronization and are pruned after 60 seconds on a subsequent synchronization. Offline sessions refuse new actions. A request that has not started within ten seconds is refused by the browser. An overdue request without acknowledgment is reported as **unconfirmed**: the service does not invent whether a disconnected browser already applied it. Pending requests remain until acknowledgment so a lost response does not silently discard them. Old/unknown request IDs may no longer have retained results; inspect current state before further work.

Browser-local commands target only the selected browser UUID; there is no implicit “last browser” target. Every authenticated client of this local host can inspect the host's connected session metadata. This is not a multi-user authorization system. Project-private distribution boundaries do not imply per-client access control inside one user's local app.

Session-triggered saves lower HTTP save authority to `MCP session`. They cannot promote themselves to a human actor, forge new human decisions, or bypass the store's expected revision and immutable-baseline checks. A new unsaved human review decision must be saved through the human Save flow before an assistant can save that project. A refused close retains the draft. Close also checks for new edits that arrived during asynchronous dependency copying/saving and keeps the tab open if that happened.

`tools/check-session-parity.mjs` tests actual browser/MCP interaction, not only catalog names. The Rust lifecycle test verifies repeated delivery until acknowledgment and stale refusal. This interface does not claim that every legacy local convenience action is covered; the remaining explicit gaps stay in `ux-action-parity.md`.


Saved-project opening uses the existing `project.tab.select` name. Omit `source`
(or use `open`) to select an inspected browser tab ID. Use `source: "saved"`
with a saved project ID and its inspected `projectRevision` to open a stored
record. The same loader serves the human Saved projects picker. Create a project
through `turboui_project_save` first, then open that saved record. The inspected
tab list includes `projectId` as well as its browser-local tab ID.

Opening refuses an already-open project, stale saved head, invalid ID or
unapplied form. It preserves other dirty tabs. A change during record fetch or
asset preparation refuses the switch; project state and managed image/font
activation commit together after that guard. This operation does not accept a
path or URL, overwrite an open draft, or grant human Save authority. Close an
existing tab explicitly before reopening its saved version. The legacy
load-newer shortcut is a separate UI path and is not certified by these checks.


`canvas.view` accepts a bounded optional `artboard` object for local Edit
preferences: boolean `grid`, `snap`, `guides`, `reference`, and integer
`gridUnits` from 1 through 128. These call the same setter as the inspector and
appear in `artboardPreferences` in the session snapshot. They change the view
revision without fabricating a project edit. Enter a screen in Edit first.
An assigned named grid owns its visibility, snapping and units in the project:
use `grid.edit` for those fields. A mixed request containing a forbidden assigned
grid field is refused before other artboard preferences change. Guide and
reference visibility remain local even when a named grid is assigned.


`workspace.filter` also accepts `projects` (opens the Project menu and filters its
open-project/starter options) and `documentation` (requires Documentation to be
visible). In Documentation, `workspace.subview.name` is a packaged topic ID from
`state.documentation.topics`, rather than an Inputs/Library tab label. Selection
uses the same reader and returns `{document:{id,title,text}}`; it never reads an
arbitrary path or URL. Topic selection and matching availability are inspected
state, so human topic/search changes invalidate stale requests. This returns
source text to the client; it does not write arbitrary text to the OS clipboard.


Browser tab recovery is exposed through the existing tab actions. Inspect
`state.recovery` first. `project.tab.select {id:"all",source:"recovery"}`
recovers the pending set; `project.tab.close` with the same source/ID requires
`decision:"discard"` or `"cancel"`. Saved project revisions are not accepted for
this source, and recovery cannot be saved or overwritten implicitly.

The same functions serve the human recovery controls. All entries and the
12-tab capacity are checked before mutation, and the exact original recovery is
backed up before any tab is added. An invalid entry or failed backup refuses the
whole operation. Existing dirty tabs remain separate. Unapplied property forms
must be resolved first. Recovery restores the stored Overview camera and
representation, not a running Edit/Play session. Browser-selected image folders
still need reattachment. Results report restored count, active selection,
missing-folder warning and whether the combined recovery cache persisted.
A later asynchronous selection refusal leaves the recovered tabs available and
preserves current edits; it is reported as `selected:false`.


Opening `canvas.panel {name:"mcp"}` also returns `service.connection` and bounded
`service.status`, read through the same monitor reader as the UI. The connection
object is identical to the human Copy connection details payload, without a
credential. It does not write to the OS clipboard. Rust and Node monitor
responses redact their browser key and bearer token from echoed metadata; the
browser additionally whitelists output fields, caps text and retains at most
32 recent calls.

Optional MCP-panel fields `section` (`operations`, `commands`,
`service`), `expanded` and a catalog `command` name control named disclosures.
Command names must exist in the visible chosen catalog; a search-hidden name
refuses until the filter is cleared. Unknown names, arbitrary paths/selectors
and disclosure fields on another panel refuse. Disclosure state joins the
inspected view revision. Changing operation timestamps or background monitor
refreshes do not change that revision. These reads do not mutate the project.


The existing `canvas.view` action also accepts exactly one of `lanes`,
`disclosures` or `motionPreview`, without other fields. Lane entries contain
a current lane `name` and `expanded`; inspector entries use current snapshot
disclosure `id` and `expanded`. All entries validate before changes. These are
view state, not project mutations. Inspector access requires Edit.
`motionPreview:{track}` requires one selected placed control and an existing
integer track index (0–7). It uses the same human Preview handler, honors
reduced motion, cancels on completion/render/close, and restores authored
bounds. It returns trigger, duration, started count and reduced-motion state.
It does not simulate engine timing or mutate the project.


`canvas.panel {name:skills}` opens the shared skill library. Its bounded
`operation` may be `open`, `recover-draft` or `close`; `decision` is `discard`
or `cancel` for the latter two operations. A dirty form requires an explicit
assistant decision. Recovery requires the open library, validates the complete
local envelope before replacing fields, and returns its draft plus state.
It accepts incomplete text as a draft; shared Save still requires valid skill
metadata/front matter and the recovered original base revision. No recovery
action saves to disk or claims a human origin. Session inspection exposes the
library state and recovery descriptor, including a view revision updated when
local recovery content changes. Fields for MCP catalog disclosures and skill
actions cannot be mixed. No command names or arbitrary paths were added.


`workspace.subview` optionally accepts `disclosures:[{id,expanded}]` for the
already-open named Inputs tab. `state.workspaceDisclosures` lists its current
IDs, labels and expansion state. The complete requested set must resolve in
the visible tab before any disclosure changes. These operations preserve
project data/revision and cannot select arbitrary DOM nodes. IDs may include
imported conflict keys, so their bounded length is 22,000 characters; the
array is limited to 100 entries. Human and MCP expansion use the same state
map keyed by project, tab and disclosure, and session view revisions cover it.

### Shared skill history recovery

Use `canvas.panel` with `name: skills`, `operation: recover-revision`, `historicalRevision` and `expectedRevision` (the inspected saved head). The surrounding session command still requires its separate view revision. Open/select a skill first. A dirty form requires `decision: discard` or `cancel`; discard first preserves the current validated draft in local recovery. The same function handles the human history chooser. Reads and cancellation do not save. Recovery returns an unsaved draft based on the inspected head, and explicit Save creates a new revision. Invalid/fractional revisions, stale heads, changed forms, missing history and unavailable draft backup refuse atomically. These revision fields are invalid on other panel actions.
