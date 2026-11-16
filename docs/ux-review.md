# UX repair review — bounded candidate

This review supersedes the navigation acceptance implied by the earlier 17-scenario preview. Passing those scenarios did not establish a coherent shell or complete UI/MCP parity. The corrected goal remains open.

The shell now has one workspace navigation (Canvas, Element Factory, Styles, Skills, Inputs, Library), distinct project tabs, and Canvas-local Overview/Edit/Play and panel tools. Documentation and MCP discovery live under Help. Saved projects live under Project. Library uses inline Assets/Fonts/Icons views. The former vertical rail and automatic duplicate element palette are no longer visible. Empty projects do not expose forms backed by a closed project's stale model.

The layout review used Affinity's official [workspace description](https://s3-eu-west-1.amazonaws.com/affinity-docs/help/designer/English.lproj/pages/Workspace/atAglance.html) and [context toolbar explanation](https://s3-eu-west-1.amazonaws.com/affinity-docs/help/designer/en-US.lproj/pages/Workspace/contextBar.html). These informed workspace selection, local tools and selection-dependent panels. No native Affinity application was inspected.

## Evidence and its limits

- `tools/ux-workspace-review.mjs`: 17 browser groups pass, including empty states, Factory insertion, Styles/Skills CRUD and Undo, Inputs records/mappings/links/decisions, inline Library image import, Documentation, Save and generic Play. Input unlink/deletion and offline icon roundtrip have explicit model assertions. Selected icon/label/toggle geometry is measured inside its authored bounds in both Edit and Play; assertions inspect actual exported project data.
- `tools/ux-context-review.mjs`: Grid create/edit/assign/visibility/duplicate/delete; 3D create/attach/detach/element creation and reference-protected deletion; screen creation and route create/delete, scene review apply/stale refusal and layer placement/label/appearance/duplication pass (five grouped scenarios). These are grouped scenarios, not a test of every field combination.
- `tools/check-command-parity.mjs`: 57 advertised project command names match the shared catalog. Executed MCP subsets cover project Save, styles, guidance, semantic fields/batches, input records/mappings/decisions, Play simulation, project/scene/handoff export, scene import and portable bundle export/import. Discovery coverage is **not** execution coverage of all 57 commands.
- `tools/check-session-parity.mjs` passes 12 groups and exercises the real browser through the frozen 14 named session schemas: workspace/subview, offline icon roundtrip, selection/camera/mode/panel/device, filters/view preferences, tabs, delayed expiry, disconnect/isolation and origin-protected Save. Persisted page lifecycle events are simulated to test restart and single-poll ownership; this does not certify browser bfcache eligibility.
- `tools/ux-tab-save-review.mjs` passes two groups: human and MCP Save for an inactive folder-backed tab preserve the separate active tab, exact baseline and original asset bytes; the saved project reopens.
- `tools/ux-font-review.mjs` passes three groups: real bundled TTF import/migration/application; Save and portable binding; fresh-service FontFace loading, Library refresh and exact full license read through MCP. External Google download remains untested.
- The MCP client deliberately identifies itself as `human`; the service still attributes its edits to `assistant`. Forged human decisions and stale revisions are refused.
- Seven focused authoring-domain tests pass. The focused domain/service regression set has 17 tests, including Save-on-close baseline preservation; the Rust host has 6 passing tests. The service test requires localhost access and is rerun outside sandbox loopback isolation when denied. The 17-scenario private/generic loop passes again, including context changes in Play, Save/reopen and portable import in a fresh library.

Full-shell captures are generated under ignored `.runtime/ux-review/`: `generic-authoring.png`, `generic-authoring-narrow.png`, `generic-play.png`, `generic-play-narrow.png`, `generic-grid.png`, `generic-showcase.png`, `generic-routes.png`, `generic-library.png`, `generic-inputs.png`. Authoring and Play were visually inspected at 1440×1000 and 1024×768. The authoring review caught an automatic event reopening the obsolete palette; that event was repaired. A later rendered review found an icon above the control body and an unscaled toggle protruding outside selection bounds. The shared Preview/Play composition was corrected, bounds assertions added, and both normal/narrow captures reviewed again. `generic-authored-play.png` shows the same authored toggle as the selection capture, while `generic-play.png` shows the built-in navigation example. Grid and 3D captures were also inspected. The long 3D form scrolls in its contextual panel; this remains a usability concern for further review.

## Shared command model

`src/command-catalog.js` is the project command discovery source. `tools/package-domain.py` generates the Rust catalog. Help → MCP connection and commands exposes search and payload schemas. MCP clients use `turboux_command_catalog` and then `turboui_project_command` with the current expected revision.

Property forms now produce explicit `model.batch` edits (`project.fields`, `screen.fields`, control/action/setting upsert/remove and ordering). This replaces opaque full-project replacement for ordinary form edits. The finished batch is validated once, allowing a route and its caller to change atomically. Undo/Redo use validated `history.restore`. Scene import, exports and static Play simulation have named shared commands. Play keys use the same input resolver as the browser. Unsupported engine trigger/modifier semantics remain unknown.

See [the action parity inventory](ux-action-parity.md) for implemented paths and gaps. A command in the catalog is not proof that every matching UI field has been exercised.

## Repairs found by the broader review

Input intent selection previously reset during redraw, so Unbind could target a different intent. The form now preserves its selection and tests assert actual removal. Project preset overlays now stay unique and restore shared presets when changing projects; Factory selection resets with project identity. Style application respects locked parent groups. Library local tabs precede their content and help text remains visible.

Save-on-close now binds attached dependencies from the selected tab while retaining its immutable baseline. A focused regression checks that the open draft is untouched. Asynchronous close retains a tab if new edits arrive during Save. Built-in illustration dependencies decode locally and rasterize trusted bundled SVG pixels to PNG for the shared binary store; imported SVG remains refused. This repairs the generic example Save path without relaxing the connection policy or asset validator.

Nested control selection now opens the child’s tab page, matching the human layer panel; the browser test asserts the actual chosen layer is visible. Library font/icon tabs refresh shared records when opened, so fonts imported in a portable project appear without reloading the app.

Session actions have explicit targets, schema validation, stale checks, bounded retention, expiry and acknowledgment. Page hide pauses polling; page show resumes with one in-flight owner. A queued or overdue request is not reported as successful. Session-triggered HTTP Save lowers actor authority and cannot create human decisions. See [session boundaries](session-boundary.md).

## Remaining acceptance work

A later rendered flow review found that pointer focus could replace an unfocused
Play button before its click arrived. Play buttons now defer pointer focus until
activation; keyboard focus and range/select inputs keep their existing paths.
`tools/ux-play-pointer-review.mjs` passes three browser groups: a single click on
an unfocused destination, a single toggle change, and keyboard movement plus
Enter. Typecheck and the service/MCP regression also pass. This is a focused
interaction repair, not an expansion of the parity acceptance claim below.

The [action inventory](ux-action-parity.md) records implemented paths, exercised subsets and residual gaps. The bridge deliberately remains limited to 14 names. Guide search/section selection, clipboard/monitor convenience actions, browser recovery, legacy local artboard preferences and live animation/3D gestures still lack named parity. Custom component combinations, builder dirty-draft/compound/3D combinations, every property/grid/3D field and physical gamepad behavior remain incompletely tested. These are not covered by catalog counts or the passing working-loop scenarios.

Generic source staging without the private folder produces byte-identical HTML. Generic ZIP manifest/hash and private-marker checks and extracted generic/private launches are recorded by the package checks. Portable projects reopen with 31 verified assets in a fresh library. Existing tracked private project history is still not public-ready; see [migration handoff](public-migration-handoff.md). No relocation or publication was performed. This is a reviewable bounded candidate, not demo, complete parity, or V1 acceptance.


## Extended existing-action review

The follow-up `ux-session-actions-review.mjs` passes 11 actual browser/MCP groups.
It covers every existing workspace destination, all Inputs/Library tabs, camera
operations, representation and cable controls, Play/Restart, contextual panels,
command search/schema display, and shared image import/read/search/preview/Apply.
This does not expand the frozen 14-action session interface.

The review reproduced two functional defects: Inputs search resolved a hidden
Factory search field, and Properties from Overview entered Edit but left the
requested panel closed. Search now resolves the visible matching field in both
inspection and execution; Properties opens on the first click through the shared
handler. Input-summary visibility is also included in the view revision so a
human toggle makes an older MCP request stale. The 12-group lifecycle/isolation
suite, five contextual editing groups and typecheck pass after the bridge repair.
The matrix now identifies previously omitted query, metadata, pagination and CSV
export actions, preserving their remaining gaps and untested combinations.


## Factory and proposal fidelity follow-up

`tools/ux-builder-review.mjs` passes nine browser/MCP groups. The human request
includes selected component context; a rejected proposal leaves the project
unchanged; a toggle proposal uses the shared control renderer and authored
initial setting. Human refinement rejects invalid bounds, then acceptance saves
the revised label/geometry without changing the baseline. The accepted control
is selectable in Edit and responds in Play. A concurrent saved revision refuses
stale preview/apply while explicit rejection remains available.

This review reproduced three rendering defects: proposal toggles were plain text,
material artwork escaped its Factory control, and Factory size/Fill fields did
not affect the displayed material. Proposal leaf previews now use the shared
renderer; material tiles establish a positioning context; Factory dimensions
scale the authored geometry and solid material Fill updates the linear color.
The same configured value is saved. Changed previews require Save before Insert,
so insertion cannot silently use the previous configuration. Image-material Fill
and unsupported compound configuration fields are disabled rather than implying
an editable effect. Compound insertion remains available.

The test checks a 480 by 96 material preset, saves/inserts it, inspects the exact
persisted dimensions and color, and compares real Play. It checks proposal layer
and control bounds at 1024 by 768. Full-shell `builder-preview.png` (1440 by 1000),
`builder-preview-narrow.png` (1024 by 768), and `factory-dimensions.png` were
visually reviewed under ignored `.runtime/ux-review`. The modal scrolls to keep
its preview and Accept action accessible; the narrow capture intentionally shows
the scrolled proposal. Scene previews remain placeholders; this check does not
certify compound controls, all material variants or dirty-draft acceptance.


## Inputs action and export follow-up

`tools/ux-input-actions-review.mjs` passes seven browser/MCP groups. Every Actions
query dropdown branch has explicit expected row IDs and matching MCP results.
Keyboard/pad filtering agrees with the shared resolver; a Hold trigger remains
unknown with no inferred winner. State search narrows choices, device search
filters records, and screen-link search narrows cards before Show on Canvas.
Repeated key lookup replaces its prior table, including an empty second result.

The metadata form now loads the selected label/remap name before editing. The
regression changes one remap name while preserving its existing label. Proposal
text edits invalidate the prior preview; the test reproduces the former stale
preview application and verifies re-preview, explicit apply as assistant, and
stale revision refusal. Irrelevant search/device controls no longer appear in the
Proposals form; Review has search but no meaningless device filter.

Review CSV now uses the same `input.export {format:"review-csv"}` read as MCP.
The optional format preserves the previous default JSON contract. The test
compares exact downloaded bytes with real MCP output for comma, quote, newline
and human/import origins, and proves no project revision changed. The command
catalog advertises the format; the session bridge remains at 14 names.
Normal/narrow review captures are `.runtime/ux-review/input-review.png` and
`input-review-narrow.png`. Other unexecuted combinations remain explicit in the
parity matrix; these seven groups do not certify every Inputs combination.


## Built-in element and compound review

`tools/ux-element-variants-review.mjs` checks all 15 existing built-in presets.
Each is selected in Factory, inserted by the human path into an empty screen,
saved, and compared with a real MCP `component.add` on an isolated clone. Control
and generated settings match exactly; the dialog screen composition matches too.
Basic Play checks exercise tab switching, toggle/dropdown/range values, dialog
open/Cancel, disabled unconnected actions and passive output. The unassigned 3D
preset is explicitly a placeholder; this does not certify an assigned scene.

The review reproduced plain-button tab previews, a separate dropdown text
approximation in Edit, and clipped dropdown fields caused by workspace form CSS.
Tabs and dropdowns now use the shared renderer, including initial values and
preview theme tokens. Authoring tabs retain real page selection through the same
markup. Host button/form styling no longer substitutes for rendered controls.

Rendered review also found dialog buttons outside the decorative auto panel and
positioned controls from the underlying screen painting above the modal. New
dialog presets now use an editable panel, text and buttons with authored boxes;
fully positioned modals hide the redundant automatic panel. Stage isolation
keeps its positioned layers below the modal. The regression measures dialog
content inside its panel and tests the topmost hit at the underlying opener.
Existing saved projects are not rewritten by the preset change.

Reviewed captures under `.runtime/ux-review` include `variant-tabs-factory.png`,
`variant-tabs-play.png`, `variant-dropdown-factory.png`,
`variant-dropdown-play.png`, `variant-list-factory.png`, and
`variant-dialog-open.png` plus its 1024 by 768 narrow version. These are basic
built-in variant checks, not coverage of every authored combination or a full
product acceptance claim.


## Saved-project live opening and atomic loading

`tools/ux-saved-open-review.mjs` exercises eight real browser/MCP groups against
an isolated Rust host. MCP-created records can open through the existing
`project.tab.select` command with `source:saved` and an inspected saved revision.
The human Saved projects picker uses the same loader. The session catalog still
has 14 names; this closes live saved-tab creation without arbitrary URLs, paths,
selectors or code.

The checks cover targeted browser isolation; preservation and restoration of a
dirty original tab; duplicate, missing, invalid-ID and stale-head refusal; human
Save advancing the stored head while preserving baseline; unapplied form
refusal; and an asset-backed project rendering in Play. Two delayed-response
checks edit the original project during record fetch and during asset hydration.
Both refuse opening without creating a partial tab or replacing the human edit.
Assets and managed fonts are prepared before activation and committed with the
project only after the load guard still matches. Portable font and inactive-tab
Save regressions also pass.

Rendered review exposed pointer Reset blurring a text input into auto-apply.
Reset now retains pointer focus until its discard handler runs; the regression
asserts the original field value is restored. Screenshots
`.runtime/ux-review/saved-project-tabs.png` and `saved-project-tabs-narrow.png`
show the actual retained tabs at 1440 by 1000 and 1024 by 768 (Fit after narrowing; the camera otherwise retains its zoom and offset). These synthetic
fixture captures are evidence, not presentation assets. Browser draft recovery,
the older load-newer shortcut and other pending matrix rows remain uncertified.


## Artboard preference parity

`tools/ux-artboard-preferences-review.mjs` checks all five local inspector
preferences through the existing `canvas.view` command and shared artboard
setter. It compares the project before and after to prove the preferences do
not fabricate model mutations, observes actual grid/reference rendering, and
performs pointer drags to verify a 32-unit snap step, free movement with Snap
disabled, and alignment guide visibility. Human changes appear in session
inspection and invalidate older assistant view revisions. Invalid fractional
or out-of-range units and unavailable-context requests are refused.

Named grid fields remain revisioned `grid.edit` operations. The local preference
command refuses those fields before changing another field in the same request;
the human Grid and Snap switches are checked against the exported project.
MCP inspection and the visible command search expose the same bounded schema.
The browser result is `.runtime/ux-review/artboard-preferences-result.json` and
the rendered inspector capture is `artboard-preferences.png`. The session
interface still has 14 names. This closes the legacy artboard-preference parity
gap, without claiming coverage of all named-grid configuration fields.


## Documentation and project search

`tools/ux-documentation-review.mjs` checks six groups against the real browser
and MCP host. The existing filter action now operates the Project menu search,
including open-tab selection, empty results and clearing. Documentation exposes
its allowlisted packaged topic IDs in session inspection; the existing subview
action selects them through the same reader and returns the source text.
Both current topics are checked against packaged source, with human document and
snippet clipboard text compared after Windows newline normalization. Reading
and navigation preserve the project revision. Human selection makes an earlier
assistant revision stale; arbitrary path-like topic IDs refuse.

The Documentation search moved out of the desktop-only topic sidebar, so it
remains visible at 640px. Search also filters the compact topic selector and
provides explicit empty-result feedback. Actual normal/narrow captures are
`.runtime/ux-review/documentation-normal.png` and `documentation-narrow.png`;
results are in `documentation-result.json`. All current topic choices and query
hit/empty/clear paths are exercised. This does not add arbitrary clipboard writes
or certify the unrelated connection monitor and browser recovery controls.


## Browser tab recovery

`tools/ux-recovery-review.mjs` creates real dirty tabs, reloads the browser and
recovers through the UI and MCP. Working model, baseline and Overview camera are
compared with the original, while a newly edited current tab stays separate.
Startup persistence now retains the pending recovery's active target. Shared
recovery validates the entire set and 12-tab capacity, then backs up the exact
source before adding any tabs; it no longer partially adds entries before an
invalid model or backup failure is discovered. Injected quota failure leaves
the set pending, and a later retry recovers without duplicate additions.

The test also covers unapplied-form refusal, a mixed invalid set, explicit
assistant cancel/discard, human Discard cancel/confirmation and the full 12-tab
boundary after explicitly closing the startup tab. Results are in
`.runtime/ux-review/recovery-result.json`; `recovered-tabs.png` shows the actual
retained tabs. Recovery starts in Overview; it does not resume runtime state or
reattach browser-selected files. Shared-skill browser draft recovery remains a
separate pending parity gap.


## MCP connection and catalog panel

`tools/ux-monitor-review.mjs` exercises six groups through the actual browser
and host. MCP panel opening returns the same connection object as human Copy
connection details and bounded recent operation data. Named section and command
expansion uses the existing panel action; exact rendered schemas are compared
with live session discovery and MCP tools/list. Filtered-out names, arbitrary
path-like names and invalid field combinations refuse. Human disclosure changes
invalidate an older request; a background monitor refresh does not churn the
view revision. All checks retain the project ID and model revision.

A probe demonstrated that the browser key and bearer token are distinct, so
both Rust and Node redact their known credentials at the monitor response
boundary. The browser reader also whitelists fields and caps text/call counts.
The suite verifies actual Rust redaction by echoing both temporary host credentials
in MCP client metadata and checking the raw authenticated response; the token is never written into tracked fixtures or
results. The authenticated Node service test verifies both credential forms.

Reviewed captures are `.runtime/ux-review/service-monitor-normal.png` and
`service-monitor-narrow.png`; results are in `monitor-result.json`. These are
local verification captures, not publication evidence. Shared-skill recovery,
other contextual disclosures and live animation/3D controls remain separate
matrix entries.


## Persistent contextual sections and animation preview

`tools/ux-disclosure-motion-review.mjs` passes seven browser/MCP groups. Screen
lane collapse survives workspace redraw and search clearing. Inspector section,
group and motion-track disclosures retain the current project/screen/selection
context. The existing `canvas.view` action changes named visible entries only;
unknown mixed sets and combined operations refuse before any change.

All five motion presets, representative numeric/easing edits and Clear change
the actual model. Invalid duration restores the displayed valid value. Human
and MCP Preview run identical real Web Animation keyframes, then cancel the
preview so the authored bounds are restored. Reduced motion starts nothing;
invalid tracks and Overview requests refuse. Preview does not modify the model.

Reviewed capture: `.runtime/ux-review/animation-inspector.png`. Seven results
are in `disclosure-motion-result.json`; the 17 workspace regressions also pass.
The inspector is intentionally scrolled to its animation fields in this capture.
Live 3D gestures, all numeric combinations and other matrix Pending rows remain
unverified. This is a feedback candidate, not full parity or product V1 acceptance.


## Shared skill local-draft recovery

`tools/ux-skill-draft-review.mjs` covers six real browser/MCP groups. A human
unsaved skill survives reload and both recovery paths restore exactly the same
fields without writing a shared revision. The existing panel command now opens
the library, recovers its local draft or closes it. Dirty forms require explicit
assistant discard/cancel; human confirmation retains the existing behavior.

Recovery validates the whole bounded draft before replacing fields. Incomplete
metadata/front matter remains recoverable as draft text; Save still uses the
full shared skill validator and original expected revision. Malformed resource
paths leave both form and recovery source intact. An old recovered draft cannot
overwrite a newer saved revision. Human edits invalidate earlier session requests.

The rendered review found Save/recovery messages scrolling offscreen, so the
status now stays at the top of the form while fields scroll. Reviewed normal
and narrow captures are `skill-draft-recovery.png` and `skill-draft-narrow.png`
in `.runtime/ux-review`; results are `skill-draft-result.json`. The source-build
workspace regression and existing MCP panel groups also pass. This repair is
after the frozen feedback candidate `30c7de4`; that versioned package is unchanged.


## Factory asynchronous Save and Refresh

`tools/ux-factory-race-review.mjs` first reproduced an actual cross-project
race: a delayed shared Save response attached its preset to the newly selected
project. Save now captures the original project revision and form values. If
either changes while awaiting shared persistence, it retains the current form
and refuses project attachment. The shared copy remains saved and the status
says so explicitly. Concurrent submission is disabled.

Four browser/MCP groups pass: project switching during Save, form edits during
Save, ordinary Save/Insert/removal with exact persisted dimensions and retained
placed/shared copies, and a real MCP-created shared preset appearing after human
Refresh with stale updates refused. Refresh previously updated the registry
without redrawing the visible list; the list now redraws without resetting the
configuration form. Results: `.runtime/ux-review/factory-race-result.json`.

These edge cases exist in the frozen `30c7de4` feedback package. Keep its
Factory project/fields unchanged until Save finishes; a shared refresh may need
a workspace reopen. This later source patch does not replace that frozen build.


## Inputs contextual disclosure review

`tools/ux-input-disclosures-review.mjs` covers four groups across all seven
disclosure-bearing Inputs tabs. Each current form/evidence section has a
discoverable ID. The existing `workspace.subview` action expands/collapses
only entries in the already-open named Inputs tab. It validates the complete
set before changes. Hidden filtered entries, unknown IDs, another tab or
workspace refuse; human changes invalidate stale requests.

Human/MCP disclosure state survives search and workspace redraw and stays
isolated between projects with identical input IDs. Rendered context, state,
action, device, conflict and screen evidence is compared with actual saved
input/MCP results. No project model or saved revision changes. Unknown trigger
semantics remain unknown. Normal/narrow full-shell captures are
`input-disclosures.png` and `input-disclosures-narrow.png` under
`.runtime/ux-review`; the result is `input-disclosures-result.json`.

Rendered review also exposed a flex-item shrink issue: Inputs occupied only
its content width and left blank workspace space. The workspace now fills
the available width, verified at 1440 and 1024 pixels. The workspace regression
now opens a section only if collapsed, because redraw no longer implicitly
closes it; its original create/edit/delete assertions remain intact.

The live Inputs device dropdown still has no session selection field, though
its data queries and human behavior have focused evidence. Live 3D gestures,
Google downloads and the matrix Pending combinations remain outstanding.
This is the final bounded source batch held for integrator review, not a full
parity or V1 completion claim. The frozen `30c7de4` feedback build is unchanged.
