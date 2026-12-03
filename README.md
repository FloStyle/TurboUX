# TurboUX Foundation

TurboUX is a local game UX authoring preview with one revisioned project shared by Canvas, Element Factory, Styles, Skills, Inputs and Library. It includes an editable navigation simulation and portable project assets. It is a working first authoring loop, not certification of native engine behavior or every production feature.

## Run the current preview

Extract `release/TurboUX.zip` and run `Start TurboUX.cmd`, or run `release/TurboUX/Start TurboUX.cmd` from the prepared checkout. There is one generic application for every project. Native mode chooses an available loopback port. The application requires the Windows WebView2 runtime; Node is not required.

The checkout-level `Start TurboUX.cmd` uses sibling `TurboUX-data` and reuses the verified same-library browser host on port 58813 when already running. The launcher inside the extracted package uses the native default library `%APPDATA%/com.flostyle.turboui/library`; it does not move or replace saves. Set `TURBOUI_DATA_ROOT` to choose another library. Startup failures show the actual reason, paths and recovery steps; the single-writer lock remains enforced.

For browser mode, run `TurboUX.exe --web` and open the printed local URL (port 4318 by default). Set `TURBOUI_PORT=0` to choose an available port. The legacy environment names and application-data directory are intentionally retained for compatibility.

Project folders remain separate from the application. Use Export / Import → Import portable project to open a `.turboui` archive, then Save to keep it in the local library. Project tabs let private projects and the generic demo coexist in this same application. The release contains no private project, profile, report or asset. Keep original captures and reference material in the separate project folder.

## Author, review and play

- **Canvas:** arrange screens, edit layers, connect actions and simulate navigation. Double-click a frame to edit. Use arrows to move, Alt+arrows to resize, Shift for ten-unit steps, Delete to remove, Ctrl+Z / Ctrl+Shift+Z for history. Escape leaves Play or editing. Input summaries can be hidden from View; unlinked state cards can be dragged onto screens.
- **Element Factory:** search rendered elements, edit a leaf preset, save it and insert or drag it into the current canvas. Compound elements remain insertable; reusable factory saving is currently a leaf subset.
- **Styles:** save typography, colors, radius, spacing and hover values; apply a named style to selected elements. Saving a bound style updates its bound controls.
- **Skills:** save project guidance and attach it to a screen. Shared revisioned skill packages remain available through the shared library. Applying guidance attaches an explicit snapshot; it does not execute a script or invent an AI response.
- **Inputs:** import the connector JSON, inspect contexts/states/actions/devices/conflicts, propose mapping and metadata changes, link screens and semantic intents, record human decisions, preview assistant commands and export. Complex triggers, modifiers and analog semantics remain unknown.
- **Library:** manage local fonts/icons and the shared binary asset library.

Save writes a revision to the local service. Project JSON retains authored models; portable export also binds and verifies referenced image/font assets. Importing a portable project opens an unsaved draft. Existing `turboui-project` JSON, `.turboui` archives, MCP tool names, storage keys and authentication headers remain compatible; `turboux-project` is accepted as a JSON format alias.

See [SVG reference and Figma interchange limits](docs/figma-adapter.md). SVG/browser and adapter-fixture checks do not establish live Figma acceptance.

## Build and verification

```powershell
npm run emit:typed
npm run typecheck
python tools/package.py
python tools/package-domain.py
cargo build --manifest-path desktop-host/Cargo.toml --locked
python tools/package-rust.py
```

`package-rust.py` writes only `release/TurboUX.zip` and the matching `release/TurboUX` application. The former Node packager delegates to this same release packager. Generic HTML packaging works without any project folder. Old distributions are archival evidence, not alternate current applications.

See [verification and limits](docs/turboux-validation.md), and [input command parity](docs/parity.md). The older Node host remains a development reference; the Rust host supplies portable binary assets. Do not run two hosts against one data root.

## Feedback and security

Use the [feedback form](https://github.com/FloStyle/TurboUX/issues/new?template=feedback.md) for a bug, an improvement or a new feature. See [Contributing](CONTRIBUTING.md). Report vulnerabilities privately through [SECURITY.md](SECURITY.md).

## Branches

`main` holds active development. `stable` will hold accepted releases. See the [Git workflow](docs/git-workflow.md).

## License

TurboUX source is under the [Mozilla Public License 2.0](LICENSE). Bundled fonts, icons and vendored libraries keep their own licenses, listed under `assets/`.
