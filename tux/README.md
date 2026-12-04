# tux

A generic command line tool for HTML UI mockups. Node 24, ES modules, no npm dependency.

```
node tux/bin/tux.mjs <command> [subcommand] [--project <dir>] [--flag value]
node tux/bin/tux.mjs help            # lists the files in tux/commands/
node tux/bin/tux.mjs help golden     # usage of one command
```

A command is one file `tux/commands/<name>.mjs` that exports `describe` (one line), optional `usage`, and
`async run(args, ctx)`. `args = { _: [positional...], flags: { name: value | true | false } }`
(`--no-x` gives `x: false`). `ctx = { toolDir, cwd, log(msg), fail(msg) }`. `run` returns the exit code.

## Golden set

```
tux golden capture --project PROJ --file examples/live-demo/source/demo.html --out OUT/golden/baseline-a
tux golden capture --project PROJ --url http://127.0.0.1:8801/index.html --out OUT/golden/dev --only "collection.*,menu.main"
tux golden compare OUT/golden/baseline-a OUT/golden/dev --report OUT/golden/dev-report.html
tux golden list --project PROJ
```

- Per state: `<id>.png` (the stage only, in design pixels) and `<id>.geom.json`
  (`{ id, stateKey, pixel, mask, masks, stage, design, elements: [{ path, tag, cls, rect, text, style, src?, ink? }] }`).
  `index.json` holds the tool version, source hash, date, browser and flags, config, and per state the status,
  `stateKey`, time and page errors.
- Project facts come from `PROJ/project.json` (`stage`, `runtime.ready`, `runtime.stateKey`, `runtime.clock`).
  Flags replace them: `--stage "#stage" --design 1920x1080 --ready "<expr>" --state-key "<expr>" --clock <iso>`.
- `--file` serves the folder of the file over http on the first free port of 8801..8809 (`--http-port N` to force one).
  `--file-protocol` opens it as `file://` instead (for a single-file build). The browser debugging port is 9301 (`--cdp-port`).
- Compare: geometry must be equal (strict, in document order). Pixels: a pixel is different when one RGBA channel
  differs by more than `--tolerance` (default 0); a state fails when more than `--max-pixels` (default 0) differ.
  Rects of the state `mask` selectors (from both sets) are ignored. `--ignore backgroundImage,src` leaves keys out
  of the geometry compare (useful when a build inlines its assets as data URIs). Exit code 1 on a difference.
  The HTML report shows A, B and a diff picture (red = different, blue = masked) for each failed state.

### states.json

```json
{ "version": 1,
  "defaults": { "settleMs": 400, "before": ["setLanguage('en')"] },
  "states": [ { "id": "collection.badges", "title": "Collection, Badges tab",
                "setup": ["go('list')", { "key": "e" }],
                "settleMs": 500, "mask": [".press"], "pixel": true, "note": "why", "tags": [] } ] }
```

Setup steps run in the page global scope (script-scoped `let`/`const` of the page are visible). A step is a JS string,
or `{ "advance": ms }` (move the harness clock), `{ "key": "ArrowDown" }` (real key event), `{ "wait": "<expr>", "timeout": ms }`
(advance frame by frame until true), `{ "idle": true }` (wait for the network). `before` runs before `setup`
(`defaults.before` unless the state has its own). `pixel: false` = geometry only. `expect` = a JS condition
checked after the settle time (the capture fails when it is false). `tolerance` and `maxPixels` (per state or
in `defaults`) are written into each geometry file; compare uses the higher of each and the flag.

Known limit: `backdrop-filter` is drawn by the compositor (SwiftShader). Two captures of the same page can differ
by 1 per channel (rarely up to 6 on one corner pixel) at the edges of blurred rounded panels. Software
compositing, a single raster thread and a forced full repaint did not remove it. A project can set
`defaults.tolerance: 1` and `maxPixels: 4` on the states that show blurred panels.

### How one state is captured

1. Clear the storage of the origin (clean profile), reload the page, wait for `runtime.ready`, the network and the fonts.
2. Run `before` + `setup`. After each step: run the timers that are due now, wait for the network.
3. Advance the virtual clock by `settleMs`, wait for the network, then two more 32 ms steps (a fixed total, so the
   virtual time is the same on each run whatever the network speed).
4. `__tux.freeze()`: media at time 0, fonts and images decoded, finite CSS animations and transitions finished,
   infinite ones paused at time 0.
5. Screenshot of the stage rect, repeated every 250 ms until two pictures in a row are the same bytes (max 8;
   `shots` and `unstable` in index.json), then geometry (`__tux.measure`).
6. `expect` (optional JS condition in the state) is checked after step 3: a state that did not reach the wanted
   condition is an error, so a wrong setup cannot become a silent bad golden.

Extra browser flags for experiments: `--browser-args "--flag1 --flag2"`.

### Determinism choices

- **Injected virtual clock, not CDP virtual time.** `runtime/harness.js` replaces `Date`, `performance.now`,
  `setTimeout`, `setInterval`, `requestAnimationFrame` and `requestIdleCallback`. Time moves only when the runner
  calls `__tux.advance(ms)` (16 ms frames). CDP virtual time budgets interact badly with network loads and
  with awaited evaluations; an injected clock is simple and gives the same callback order on each run.
  `Date` starts at `runtime.clock`. `Math.random` is seeded (mulberry32, seed 1).
- **Viewport fit.** Pages that scale their stage to the window give blurred pictures at any scale other than 1.
  The runner starts at the project viewport and grows or shrinks it until the stage is drawn at scale 1
  (for the demo project `examples/live-demo`: 2220 x 1249, because its tools panel takes 300 px). The picture is the stage rect only.
- **Browser flags** (`lib/cdp.mjs`): Edge headless (`--headless=new`), `--use-angle=swiftshader
  --enable-unsafe-swiftshader`: software WebGL, so the three.js canvases have ink in headless mode and give the
  same pixels on each run. `--disable-gpu` is not used (it can turn WebGL off). `--disable-gpu-rasterization`:
  with GPU raster, gradients, blurs and scaled images came out in one of two versions (+-1 per channel) from run
  to run; CPU raster gives the same bytes. Also `--force-device-scale-factor=1
  --font-render-hinting=none --disable-lcd-text`, no background throttling, muted audio. Locale `en-US`
  and time zone `UTC` are forced by CDP.
- **Media**: `play()` does nothing and a `play` event pauses the element, so events that depend on playback
  (`ended`, `timeupdate`) never fire. A boot sequence that waits for the end of a video stays on its first step.
- **Smooth scrolling** is turned into instant scrolling (it runs on real time).
- **URLs** in `backgroundImage` and `src` are written relative to the page folder, so a page served on another
  port gives the same geometry. Values longer than 120 characters are written as `hash:<fnv1a>:<length>`.

### The harness in a build

`runtime/harness.js` is plain browser JavaScript. A build can put it first in `<head>` as
`<script id="tux-harness">`; set `window.__TUX_HARNESS__ = { clock, seed }` before it. If the golden runner also
injects it, the second copy does nothing. With the harness, the page clock does not move by itself: call
`__tux.advance(ms)`.

## Library

- `lib/cdp.mjs`: `launch({ width, height, headless, port })` -> `{ newPage(), close(), pid }`. Page:
  `goto(url, { ready })`, `addInitScript(src)`, `eval(expr)`, `screenshot({ clip })`, `setViewport(w, h)`,
  `press(key)`, `click(x, y)`, `waitForNetworkIdle()`, `errors`, `close()`, `send(method, params)`.
  `close()` stops the process tree of the PID that `launch` started (never by image name) and deletes the temporary profile.
- `lib/static-server.mjs`: `startServer({ root, port })` -> `{ url, port, close() }`. No cache, range requests.
- `lib/golden-png.mjs`: PNG decode (8-bit, all filters) and RGBA encode with `node:zlib`.
- `lib/golden-compare.mjs`, `lib/golden-capture.mjs`, `lib/golden-config.mjs`: the golden commands.

Tests: `node --test tests/tux/`.
