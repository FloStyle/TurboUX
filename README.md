# TurboUX Foundation

TurboUX is a local game UX authoring preview with one revisioned project shared by Canvas, Element Factory, Styles, Skills, Inputs and Library. It includes an editable navigation simulation and portable project assets. It is a working first authoring loop, not certification of native engine behavior or every production feature.

## Run the current preview

Extract `dist/TurboUX-0.1.0-rust-preview-generic.zip` and run `TurboUX.exe`. Native mode chooses an available loopback port. The application requires the Windows WebView2 runtime; Node is not required.

For browser mode, run `TurboUX.exe --web` and open the printed local URL (port 4318 by default). Set `TURBOUI_PORT=0` to choose an available port. The legacy environment names and application-data directory are intentionally retained for compatibility.

The optional private package includes its project under `app/local-examples/`. Open that project's `index.html` at the corresponding local service URL, or use Project → Open capture folder / Import portable project. The generic package contains no private project, profile, report or asset. The private working folder retains original captures and reference material separately from the authored working project.

## Author, review and play

- **Canvas:** arrange screens, edit layers, connect actions and simulate navigation. Double-click a frame to edit. Use arrows to move, Alt+arrows to resize, Shift for ten-unit steps, Delete to remove, Ctrl+Z / Ctrl+Shift+Z for history. Escape leaves Play or editing. Input summaries can be hidden from View; unlinked state cards can be dragged onto screens.
- **Element Factory:** search rendered elements, edit a leaf preset, save it and insert or drag it into the current canvas. Compound elements remain insertable; reusable factory saving is currently a leaf subset.
- **Styles:** save typography, colors, radius, spacing and hover values; apply a named style to selected elements. Saving a bound style updates its bound controls.
- **Skills:** save project guidance and attach it to a screen. Shared revisioned skill packages remain available through the shared library. Applying guidance attaches an explicit snapshot; it does not execute a script or invent an AI response.
- **Inputs:** import the connector JSON, inspect contexts/states/actions/devices/conflicts, propose mapping and metadata changes, link screens and semantic intents, record human decisions, preview assistant commands and export. Complex triggers, modifiers and analog semantics remain unknown.
- **Library:** manage local fonts/icons and the shared binary asset library.

Save writes a revision to the local service. Project JSON retains authored models; portable export also binds and verifies referenced image/font assets. Importing a portable project opens an unsaved draft. Existing `turboui-project` JSON, `.turboui` archives, MCP tool names, storage keys and authentication headers remain compatible; `turboux-project` is accepted as a JSON format alias.

## Build and verification

```powershell
npm run emit:typed
npm run typecheck
python tools/package.py
python tools/package.py --private-sample
python tools/package-domain.py
cargo build --manifest-path desktop-host/Cargo.toml --locked
python tools/package-rust.py
```

Private packaging requires the optional local project folder. Generic HTML packaging works without it. Do not package the private `references/` directory.

See [verification and limits](docs/turboux-validation.md), [input command parity](docs/parity.md), and [shared command boundary](docs/command-boundary.md). The older Node host remains a development reference; the Rust host supplies portable binary assets. Do not run two hosts against one data root.
