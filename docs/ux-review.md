# UX repair review — in progress

This review supersedes the navigation acceptance implied by the earlier 17-scenario preview. Passing those scenarios did not establish a coherent shell or complete UI/MCP parity. The corrected goal remains open.

The shell now has one workspace navigation (Canvas, Element Factory, Styles, Skills, Inputs, Library), distinct project tabs, and Canvas-local Overview/Edit/Play and panel tools. Documentation and MCP discovery live under Help. Saved projects live under Project. Library uses inline Assets/Fonts/Icons views. The former vertical rail and automatic duplicate element palette are no longer visible. Empty projects do not expose forms backed by a closed project's stale model.

The layout review used Affinity's official [workspace description](https://s3-eu-west-1.amazonaws.com/affinity-docs/help/designer/English.lproj/pages/Workspace/atAglance.html) and [context toolbar explanation](https://s3-eu-west-1.amazonaws.com/affinity-docs/help/designer/en-US.lproj/pages/Workspace/contextBar.html). These informed workspace selection, local tools and selection-dependent panels. No native Affinity application was inspected.

## Evidence and its limits

- `tools/ux-workspace-review.mjs`: 13 browser groups pass, including empty states, Factory insertion, Styles/Skills CRUD and Undo, Inputs records/mappings/links/decisions, inline Library image import, Documentation, Save and generic Play. Assertions inspect actual exported project data.
- `tools/ux-context-review.mjs`: Grid create/edit/assign/visibility/duplicate/delete; 3D create/attach/detach/element creation and reference-protected deletion; screen creation and route create/delete pass. These are grouped scenarios, not a test of every field combination.
- `tools/check-command-parity.mjs`: 57 advertised project command names match the shared catalog. Executed MCP subsets cover project Save, styles, guidance, semantic fields/batches, input records/mappings/decisions, Play simulation, project/scene/handoff export, scene import and portable bundle export/import. Discovery coverage is **not** execution coverage of all 57 commands.
- The MCP client deliberately identifies itself as `human`; the service still attributes its edits to `assistant`. Forged human decisions and stale revisions are refused.
- Six focused authoring-domain tests pass. The focused domain/service regression run has 15 passing tests; the Rust host has 5 passing tests. The 17-scenario private/generic loop passes again, including context changes in Play, Save/reopen and portable import in a fresh library.

Full-shell captures are generated under ignored `.runtime/ux-review/`: `generic-authoring.png`, `generic-authoring-narrow.png`, `generic-play.png`, `generic-play-narrow.png`, `generic-grid.png`, `generic-showcase.png`, `generic-routes.png`, `generic-library.png`, `generic-inputs.png`. Authoring and Play were visually inspected at 1440×1000 and 1024×768. The authoring review caught an automatic event reopening the obsolete palette; that event was repaired and captures regenerated. Grid and 3D captures were also inspected. The long 3D form scrolls in its contextual panel; this remains a usability concern for further review.

## Shared command model

`src/command-catalog.js` is the project command discovery source. `tools/package-domain.py` generates the Rust catalog. Help → MCP connection and commands exposes search and payload schemas. MCP clients use `turboux_command_catalog` and then `turboui_project_command` with the current expected revision.

Property forms now produce explicit `model.batch` edits (`project.fields`, `screen.fields`, control/action/setting upsert/remove and ordering). This replaces opaque full-project replacement for ordinary form edits. The finished batch is validated once, allowing a route and its caller to change atomically. Undo/Redo use validated `history.restore`. Scene import, exports and static Play simulation have named shared commands. Play keys use the same input resolver as the browser. Unsupported engine trigger/modifier semantics remain unknown.

See [the action parity inventory](ux-action-parity.md) for implemented paths and gaps. A command in the catalog is not proof that every matching UI field has been exercised.

## Remaining acceptance work

The action inventory explicitly marks browser-local view/session/cache operations without MCP equivalents. These have not been silently covered by a generic command claim. Shared skill creation/resources/reload/history recovery now pass in the browser; builder request creation and rejection pass through real MCP. Proposal revision, full device/profile interactions, scene review UI and all property-panel combinations still need more focused review. Generic source staging without the private folder produces byte-identical HTML. Generic ZIP manifest/hash and private-marker scans pass; extracted generic and private executables launch, and the private Play assets load. Portable projects reopen with 31 verified assets in a fresh library. This document does not declare demo or V1 acceptance.
