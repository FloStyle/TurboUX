# TurboUI Foundation

A local game-UI authoring prototype with one spatial canvas. Screens are image or proposed-UI frames; connections, editing and Play stay on that canvas. Neutral editor chrome is separate from game content.

**Status: local service and MCP persistence/conflict checks pass. Browser visual behavior remains unverified.**

For the current runnable preview, extract a `TurboUI-0.1.0-rust-preview-*.zip` and run `TurboUI.exe`, or `TurboUI.exe --web` for browser mode on port 4318. No separate Node installation is required. See [Rust preview launch, migration and limitations](docs/rust-preview.md). The older Node host remains a development reference; do not run both against one data root.

## Open SAMPLE

Double-click `local-examples/current-game/index.html`. The supplied SAMPLE flow opens with its original captures already available. Keep the entry beside `assets/`. Original images and `flow.json` are read-only source material; edits create a separate proposed working copy.

The root `index.html` is the generic private-data-free package. Its Project selector can open the optional local SAMPLE entry or a chosen capture folder. Omit the entire `local-examples/current-game` directory when sharing the generic package.

## One canvas

- Wheel/trackpad zooms around the pointer. Middle-drag, Space-drag or blank-canvas drag pans. Fit all, 100%, zoom buttons and keyboard alternatives are visible.
- Click a frame to reveal relevant connections. Double-click or choose **Edit contents** to author proposed controls inside it. **Escape** returns from Play to layer editing, then back to the macro canvas. Screenshot pixels are never editable components.
- Drag a frame header or selected image to arrange screens; Shift-click for group movement. Use Arrange for an undoable reset to best-effort forward navigation order. Saved manual positions always take precedence. Drag a provisional Button, Card, Toggle or Slider from the Components palette into the entered frame; the drop places it in artboard units. Click inserts it at the artboard center. Layer selection, movement, resize, hide/lock, stacking and resolution controls are available in the focused editor. Persistent nested groups and tab-page layers use the same hierarchy and geometry model. The palette includes all 28 supplied families as editable approximations, with native fidelity explicitly unverified.
- Drag an action port to another frame to create/repoint a proposed route. Connections provides a form alternative and Go to destination. Link visibility defaults to Selected, with All/Hidden and direction filters.
- **Play** runs the selected frame with the existing semantic navigation model. Input diagrams are optional. Escape releases Play; Backspace performs game Back. **Focus frame** temporarily enlarges the active frame without changing game dimensions.
- Export a project to retain working definitions, immutable baseline, frame positions and revision. Reimport it through Project. The private entry resolves original image paths locally; the generic entry can reconnect the original capture folder.

See [editing](docs/editing.md) for exact capabilities and limitations, [command boundary](docs/command-boundary.md) for architecture, and [validation](docs/validation.md) for pending checks. Guide is available inside the application.

## Packaging

Source modules remain under `src/`. Lightweight text packaging writes inline classic JavaScript, CSS, guide data and a CSP hash; no runtime network/CDN dependency is added.

~~~powershell
python tools/package.py
python tools/package.py --private-sample
~~~

The first command writes generic `index.html`; the second writes the private entry beside unchanged captures. The local app implements a loopback MCP endpoint and revisioned project/skill persistence using the shared command boundary. No automatic Unreal write or native execution is implemented. Build the locked `desktop-host` Cargo project, then run `python tools/package-rust.py` for generic/private Rust preview ZIPs. `desktop-host` also defines the generic NSIS installer with offline WebView2. Development packaging uses the Tauri CLI; the resulting application does not require Node. `npm run package` creates the older Node reference package only.
