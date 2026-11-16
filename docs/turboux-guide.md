# TurboUX

Create or import a project using Project. Canvas arranges screens and connections; double-click a screen to edit its layers. Element Factory creates reusable presets. Styles keeps project tokens, Skills keeps reusable guidance, Inputs connects input evidence to screens, and Library manages assets. All workspaces share the current project.

Use Play for authored navigation. Escape exits, Backspace goes Back, arrows move focus and Enter activates. Input analysis is a static simulation, with unsupported triggers and modifiers marked unknown. No engine writes or runtime equivalence are implied.

Save writes to the local application library. Export retains a portable project copy; portable asset exports require the local service. Existing turboui-project files and protocol names remain supported.

Imported evidence, authored proposals and human decisions are separate. Assistant edits use the same revisioned command boundary. Opening a skill never executes it.

Run TurboUX.exe for the native shell or TurboUX.exe --web for browser mode. Browser mode prints its local address (default port 4318); TURBOUI_PORT=0 chooses a free port. Node is not required. WebView2 is required for native mode. Project → Open capture folder prefers working-project.json and falls back to flow.json, with assets resolved from that folder. Private reference reports are excluded from distributions.

## Launch and saved data

Keep app beside TurboUX.exe or extract the complete ZIP. Native mode selects a free port and uses `%APPDATA%/com.flostyle.turboui/library` unless TURBOUI_DATA_ROOT is set. Saves are preserved. A startup error window reports the actual cause, paths and log. If the library is open, continue in its existing window/browser; do not start a second writer. Remove TURBOUI_PORT to resolve a fixed-port conflict. Native WebView2 was tested without --web in hidden windows; visible double-click inspection remains pending non-disruptive user review.

## SVG and Figma

Export / Import > Structured SVG / Figma reference downloads a vector reference board and companion scene JSON. Import scene / structured SVG reviews existing-control edits with cancel, per-screen selection and Undo. SVG return requires TurboUX metadata/IDs; arbitrary or Figma-rewritten SVG may lose them. Supported: rectangles, plain labels, solid colors, font size and radius. Grid guides are references. Images/font bytes, interactions, effects and complex transforms do not roundtrip as visual edits; inspect loss notes. Unsafe/external content is refused without changing the project.

For structured Figma return use adapters/figma and its README setup steps. A local manifest requires a Figma-assigned ID. Adapter fixtures and TurboUX SVG workflows pass; live Figma acceptance is pending. Preserve a portable project for complete assets/semantics.
