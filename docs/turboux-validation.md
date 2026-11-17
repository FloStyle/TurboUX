# TurboUX verification - 17 November 2026

The current product is a working prototype, not accepted full V1. [Feature readiness evidence](v1-readiness-review-2026-11-17.json) separates implementation, verified workflows, partial coverage and missing behavior. [Visible action parity](ux-action-parity.md) lists exact commands and unexecuted branches. The integrator owns delivery-plan status.

## Current distribution and data boundary

There is one generic Rust/WebView2 application at release/TurboUX and one matching release/TurboUX.zip. Private project folders are external siblings of the source checkout. They are not bundled, linked into the generic core or required for a generic build. Historical reports describing a separate private executable or an in-repository private example are superseded. The actual private example remains self-contained and opens in the same application through portable project import or the saved-project chooser.

The reviewed 36ec281 package passes manifest hashes, generic/private exclusion, clean ZIP extraction and hidden native no--web tests. Native success covers Save/reopen/Play; startup errors cover same-library locking, port collision and missing application assets. Canonical launch reuses a verified existing same-library browser host. Native desktop rendering was inspected through an isolated hidden WebView2 test; visible double-click interaction and clean-machine WebView2 setup remain pending. Both retained review hosts and their saved data are preserved during source-only repairs.

## Retained focused evidence

The prior 17-scenario browser loop established open/edit/Factory/Styles/Skills/Inputs/Play/Save/portable reopening. It is not acceptance of every UI branch. Subsequent focused runners cover named session actions, recovery, inactive-tab Save, saved chooser cancellation/stale fetches, Factory races, all 15 built-in presets, input disclosures/queries/device filtering, artboard snapping, animation preview, documentation, shared skill drafts and monitor redaction. Exact scope is recorded in the action matrix; existing passing evidence is not a new whole-suite rerun.

The SVG browser/MCP run proves equal exports, geometry/text/style review and apply/cancel, Undo/Redo, Save/reopen/Play, and atomic refusal of executable/external SVG with no outbound requests. Adapter API fixtures check editable hierarchy/coordinates, asset references, authored stacking/default preservation and supported style changes. An own-SVG roundtrip or fixture pass is not a real Figma session. No authenticated Figma editor is currently exposed to the implementation worker; live plugin installation/export/style-edit/import remains pending.

## Current bounded repairs

Layer Group and Save preset no longer depend on native prompt dialogs. Their in-app inputs preserve the existing group/preset validation boundary and refuse stale project/selection context. Group Undo/Redo, Save/reopen and actual MCP equality have focused browser evidence. SVG transforms on non-group elements are refused rather than silently ignored. Scene parse errors and Apply failures show visible feedback; malformed JSON and unsupported SVG leave the current project unchanged. Original Figma stacking/default styles are preserved and unsupported Figma reordering is reported.

## Remaining acceptance limits

Physical controllers, native UE trigger/modifier/runtime semantics, every grid/property/compound/3D combination, complete supplied palette coverage, live 3D gesture/camera parity, external Google acquisition parity and some other legacy native dialog flows remain partial or missing. External builder integration exchanges proposals; it does not pretend to execute an absent agent. No native engine writes, arbitrary .fig import, arbitrary SVG fidelity or full component/auto-layout roundtrip is promised.
