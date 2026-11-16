# TurboUX

Create or import a project using Project. Canvas arranges screens and connections; double-click a screen to edit its layers. Element Factory creates reusable presets. Styles keeps project tokens, Skills keeps reusable guidance, Inputs connects input evidence to screens, and Library manages assets. All workspaces share the current project.

Use Play for authored navigation. Escape exits, Backspace goes Back, arrows move focus and Enter activates. Input analysis is a static simulation, with unsupported triggers and modifiers marked unknown. No engine writes or runtime equivalence are implied.

Save writes to the local application library. Export retains a portable project copy; portable asset exports require the local service. Existing turboui-project files and protocol names remain supported.

Imported evidence, authored proposals and human decisions are separate. Assistant edits use the same revisioned command boundary. Opening a skill never executes it.

Run TurboUX.exe for the native shell or TurboUX.exe --web for browser mode. Browser mode prints its local address (default port 4318); TURBOUI_PORT=0 chooses a free port. Node is not required. WebView2 is required for native mode. Project → Open capture folder prefers working-project.json and falls back to flow.json, with assets resolved from that folder. Private reference reports are excluded from distributions.
