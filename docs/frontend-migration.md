# Incremental frontend migration

Implemented first slice: `typed/contracts.ts`, `typed/assets.ts` and `typed/commands.ts` are TypeScript sources for asset bindings and the shared command boundary. `tools/package-typed.mjs` emits the existing `src/assets.js` and `src/commands.js` module locations, consumed by both HTML and Rust QuickJS packaging. Do not edit those generated JS files. `npm run typecheck` checks migrated files; runtime `parseSpec`, revision checks and asset validation remain required. Legacy screen/payload adapters still contain explicit `any` escape points; the entire model is not statically typed yet.

`typed/asset-panel.tsx` is the first React panel: shared library paging/search, selected image preview, license/integrity details, local binary import and applying an image/font to selected authored controls. Its root owns only `#react-asset-library-root`; no manual DOM code touches its descendants. The existing Library menu dispatches an opening event. Project tabs and the Input menu are also React-owned regions. Existing project switch/dirty-close and device-change callbacks remain the bridges; manual DOM no longer replaces their descendants. The renderer, canvas drag loops and remaining shell regions remain outside React; no global state rerender is introduced. Preview blobs load only for the selected asset and object URLs are released. GLB entries explicitly show storage-only status.

Page runtime: `typed/runtime/` is the code that a build injects into a live mockup page (live bridge, overlay, capture harness, asset shim), in strict TypeScript with its own `typed/runtime/tsconfig.json` (strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, no `any`). `npm run bundle:runtime` (`node tools/package-runtime.mjs`) bundles it with esbuild into the four classic scripts at the paths the build reads (`tux/runtime/live-bridge.js`, `overlay.js`, `harness.js`, `asset-shim.js`: IIFE, ES2020, ASCII, not minified) and writes `tux/lib/records.generated.mjs`, the record model that `tux/lib/overrides.mjs` re-exports. The generated files are committed: the build and the Rust port read them. Do not edit them. `node tools/package-runtime.mjs --check` fails when they are stale, and `tests/tux/runtime-types.test.mjs` runs the same check. See `tux/runtime/OVERLAY.md` for the messages and the trust rules.

## Live panels (`typed/live/`)

The live panels are React regions in strict TypeScript. The former `src/live-api.js`, `live-model.js`, `live-ui.js`, `live-panels.js` and `live-panel-*.js` are removed. The live host (`typed/live/host/`, see `docs/live-projects.md`) replaces `src/live-host.js`, `live-view.js` and `live-tools.js`; `src/main.js` calls `TurboUIAssets.liveHost.create(bridge)` with one `LegacyBridge` object.

| File | Role |
|---|---|
| `api.ts` | Typed client of `/api/live/`. Every call gives an `ApiResult`: `{ ok: true, value }` or `{ ok: false, kind, status, message, body }`, kind `conflict` (409, 429), `unauthorized`, `not-found` (404, 405, 501), `too-large`, `invalid`, `network`, `server`. Timeouts with `AbortController`. A 401 reads the session key again; a read is sent again once, a write never. |
| `guards.ts` | One runtime guard per server view. A guard gives the shape of `views.ts` or refuses the answer. The older shapes of the reference server are read here, so the model sees one shape. |
| `views.ts` | The shapes that the panels read, derived from `typed/generated/turboux-core.ts`. |
| `model.ts` | Pure logic (indexes, tracker answers, lint groups, comments, overrides, contract diff, job links, tokens, components, bindings, spec, intake, sync, presence, layers). |
| `store.ts` | One store per project: views by kind, jobs, pulse, presence, panel memory. No React. |
| `hooks.ts`, `ui.tsx`, `panels/*.tsx` | The React views. |
| `mount.tsx` | `createLiveMount`: the typed mount API of the host. |
| `host/*.ts` | The live host: page protocol, Live view and Play, pulse or events, presence, tools, seeded layout. |
| `panels.css` | The `lv-` stylesheet, bundled as text and injected once as `<style id="live-panels-css">`. |

`typed/live/tsconfig.json` is stricter than the root configuration: `strict`, `noImplicitAny`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noFallthroughCasesInSwitch`, `noPropertyAccessFromIndexSignature`, `verbatimModuleSyntax`, `erasableSyntaxOnly`. Node runs `model.ts`, `guards.ts`, `api.ts`, the pure host modules (`host/logic.ts`, `ids.ts`, `layout.ts`, `events.ts`) and `tests/live-panels/fake-data.ts` directly (type stripping), so the unit tests and the fake server use the TypeScript sources.

Rules of a live region: one React root per mounted region, in a host element that `mount.tsx` makes inside the container of the caller; no code outside React touches its descendants; no `dangerouslySetInnerHTML` (a test refuses every raw HTML sink in `typed/live`).

Build order: `npm run typecheck` (the root config, then `typed/runtime`, then `typed/live`), `npm run emit:typed` (it also emits `src/live-layout.js` from `typed/live/host/layout.ts` for `tux/lib/canvas-doc.mjs`; `--check` fails when an emitted file is stale), `npm run bundle:runtime`, `npm run bundle:react`, `python tools/package-domain.py`, then root/private `tools/package.py`. `tools/package-react.mjs` builds `typed/react-entry.ts` (asset panel, shell regions, live panels and live host, one copy of React) to `assets/vendor/react-assets.js`; it runs the strict check of `typed/live` first. React19.3.1 is bundled locally with MIT license files. TypeScript7.0.2 and esbuild0.28.2 are build-time only; portable Rust delivery requires no Node.

Next stages: strengthen discriminated payload adapters and raw model types, migrate remaining shell/menu regions one owner at a time, then remaining panels. Full shell migration is not claimed. Browser acceptance of the new React panel remains pending because isolated IAB creation returned unavailable; native fallback is authorized but must avoid disrupting the user. Figma live tests remain deferred.

Official references: https://react.dev/reference/react-dom/client/createRoot and https://www.typescriptlang.org/docs/handbook/migrating-from-javascript.html .
