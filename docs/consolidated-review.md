# Consolidated application review

The current deliverable is one generic `release/TurboUX.zip` and its identical extracted application in `release/TurboUX`. Project data is imported into that same application. There is no private executable variant. Historical distributions are retained as archives, not active alternatives.

Run the checkout's `Start TurboUX.cmd` to use the sibling `TurboUX-data` library. Set `TURBOUI_DATA_ROOT` explicitly to override it. The package's own launcher and a directly launched executable use the existing operating-system application library unless that environment variable is set. Never run two hosts against one data root.

Use Export → Import portable project to choose a `.turboui` file, then Save. Open saved projects from Project → Saved projects. The generic demo and imported projects can remain open in separate project tabs. Export → Portable project includes the referenced assets for reopening in another library.

## Focused evidence

`tools/ux-release-loop-review.mjs` runs the actual release executable in a disposable library and isolated headless browser. It verifies normal/narrow Play routes and both document and artwork overflow, real Factory drag-and-drop into Canvas, pointer movement, Delete and exact Undo restoration, label editing, Save/reopen and Play interaction. The artwork previously overflowed because a minimum height and aspect ratio forced its width beyond its container; it now fills the available grid cell. At both tested sizes its client and scroll widths match.

The workspace review verifies empty/loaded states, one primary navigation, Factory save/insert, Styles and Skills mutations, Inputs records/mappings/links and guarded deletion, Library image/icon operations, persistence, selected control bounds and device context. A separate project review verifies portable import, images/fonts with networking blocked, navigation, editing, Save/reopen and portable export/import into a fresh library using this same executable.

Typechecking, the Node persistence/MCP regression, package manifest/hash checks, generic builds without a project directory, and extracted executable startup with Node absent pass. The initial sandboxed persistence check failed with loopback EACCES; the authorized isolated run passed. Rendered normal/narrow screenshots were visually inspected. This is focused working-loop evidence, not full V1 acceptance.

## Remaining limits

See `ux-action-parity.md` for the action-level matrix. Advanced live 3D gestures, camera capture, external download parity, some compound/property combinations and physical gamepad coverage remain incomplete or unverified. The Inputs device selector is exposed through `workspace.subview` with a validated device ID and current tab. Legacy native-dialog workflows outside saved-project opening still need embedded-browser review. Complex engine triggers/modifiers remain unknown. The retained project recreation uses simplified score/reward layouts and manual progression rather than backend or engine execution.

Legacy private project files were copied and hash-verified outside the generic working tree before removal. Git history still contains historical private material: this checkout's Git directory is not a public export. Public release requires a separate clean-history audit. Original saves and review data remain preserved; migration does not silently merge conflicting libraries or retire the previous live session.

Saved projects now opens an accessible in-app chooser with saved names and revisions, explicit Open/Cancel/Refresh, loading/empty/error states and cancellation guards. Both human and MCP openings retain current dirty tabs and use the same saved-revision checks. The clean native build passed with installed clang-cl after both MSVC toolchains failed with D8050 in QuickJS C compilation; this compiler workaround does not alter application behavior.
