# TurboUX verification — 16 November 2026

This is a working preview handoff. Implementation and evidence are separate from full product V1 acceptance. The integrator owns delivery-plan status.

## Implemented and observed

The isolated headless Chrome run uses a disposable browser profile, blocks outbound network requests and starts Rust hosts with separate temporary libraries. Native Chrome control was not used: app approval timed out; the first in-app browser attempt could not reach a sandbox-started loopback host. Running browser and test host together outside that network sandbox resolved reachability.

All 17 checks in the completed browser loop passed. It covers generic launch, creation of a blank project, opening the private folder directly from the generic app, supplied input import, recomputed conflicts, Factory preset save/insert, keyboard movement/resize/delete/undo, style save/apply, skill save/attach, assistant proposal preview/apply, connected Play activation/Back/Escape, state-dependent key changes, local service Save/reopen, portable export and fresh-library import with resolved images, and a 1024-pixel viewport without document horizontal overflow. This is focused acceptance of that loop, not a blanket UI or accessibility audit.

Observed defects repaired during the loop: authored macro thumbnails ignored geometry; Play text and padding did not scale with design coordinates; private authored projects opened in an empty Reference representation; normal Save needed to retain folder-selected assets in shared storage. Folder files are read directly, preserving the restrictive connection policy. Tests also required asynchronous render/save waits and selectors restricted to visible workspace controls; these were test fixes, not product claims.

Local evidence is under `.runtime/turboux-evidence/`: `browser-result.json`, screenshots, and `demo.turboui`. The retained test runner is `tools/browser-acceptance.mjs`; its Playwright dependency is isolated under `.runtime/browser-check/` and is not part of the application distribution.

## Focused checks

- `npm run typecheck`.
- `node --test tests/input-domain.test.js tests/assets.test.js tests/layer-edit.test.js`.
- `node --test tests/service.test.js` (temporary loopback service; network sandbox initially denied the connection, then the approved local run passed).
- `cargo test --manifest-path rust-host/Cargo.toml --lib --locked` (five embedded domain, storage, migration and portable-asset tests).
- `cargo build --manifest-path desktop-host/Cargo.toml --locked`.
- Both generated HTML entries and packaged Rust preview archives; all manifest hashes and generic/private exclusions passed. The extracted generic executable created a blank project with no private folder present; the extracted private executable opened the editable flow and rendered MVP artwork in Play.
- Real Rust MCP input resolver parity, unchanged revision for read commands, and refusal to forge human decisions.

## Private project boundary

Original private captures remain under `local-examples/current-game/`. The new working project, project presets, keyboard profile and `references/` are ignored. Archive member paths were checked before copying the supplied ZIP. Original reference HTML and ZIP files were not modified, and bundled conversion scripts were not executed. Reference reports are excluded from distribution archives. The private working project uses only relative `assets/` references; the portable loop copied all 31 dependencies into a fresh library.

The supplied input inventory has 218 actions, 60 contexts and 45 Game Input States. The reference's own source report defines GIS as Game Input State and describes a highest-priority state stack. The preview explicitly links active states per screen and does not claim that subsystem's runtime lifecycle. The editable demo adds proposed simulation actions/contexts/states, so its counts are intentionally larger.

The supplied conflict cache has 67 rows. Recalculation finds all 67 state/key pairs and 349 total state/key pairs, with 902 classified findings: 54 priority-shadowed, 293 same-priority, 4 both-fire, 286 trigger-overlap and 265 semantics-unknown. Multiple findings can describe one key. The additional pairs come from conservative static collisions across the full mapping tables, including trigger variants and analog/modifier cases; they are not 902 confirmed engine bugs. Complex semantics are not guessed.

## Remaining limits

The rewards example is an editable four-screen interpretation, with static sample score/currency values and retained private artwork, not a recreation of every production detail. The original captured flow remains available separately. Physical controller behavior, arbitrary engine triggers/modifiers, real Figma roundtrip, live Unreal behavior, clean-machine installer/WebView2 acceptance and signing are not verified. No Unreal write, external AI generation or public publication was performed. Project skills attach guidance snapshots; they do not automatically execute an agent. Native IDs, saved storage keys and old protocol names are retained for compatibility.
