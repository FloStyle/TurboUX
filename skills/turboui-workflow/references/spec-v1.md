# TurboUI semantic specification v1

A spec has numeric `version: 1`, stable `id`, human-readable `title`, a root screen ID in `start`, and arrays for `settings`, `actions`, and `screens`. IDs are lowercase ASCII identifiers separated by dots, hyphens, or underscores. Each type has its own namespace. Controls and individual tabs share one namespace across the document. Preserve IDs through text, layout, and style changes.

## Workbench and screen fields

- Optional `viewport` sets `width`, `height`, and a normalized `safeArea` inset from zero to 0.15. The default is 1280 × 720 with a 6% inset. The supported aspect-ratio range is 0.6 to 3.5.
- Optional `theme` sets a `palette` of `ember`, `aqua`, or `violet`, and a `density` of `standard` or `compact`. It changes the styled presentation through named tokens.
- A screen has `id`, `title`, `description`, `evidence`, `initialFocus`, and `controls`. The start screen has `kind: "screen"`. Other screens are a `menu` or `modal`. A modal requires a `back` action. `back` and `pause` bind semantic intents to action IDs. Optional `bindings` route screen-level `activate`, `secondary`, `tertiary`, `view`, tab, or directional intents. A capture-only screen can have an empty control list and omit `initialFocus`.
- `lane` groups nodes in the flow map. An optional `previewPath` lists screen IDs from the root through the target. Preview jumps open those frames with initial focus and keep settings values. Layer path shortcuts return to an existing frame with its remembered focus. Both are workbench shortcuts and bypass authored Back actions.
- `states` contains alternate preview states with `id`, `label`, `kind` (`loading`, `empty`, or `notice`), `title`, and `message`. Selecting one replaces the normal controls and capture with a canvas state panel, while leaving screen-level Back/Pause bindings active. Returning to Default restores the earlier eligible focus. The selector simulates a state for inspection. It has no timer or backend.

## Layout, controls, and focus

A screen's `layout.type` is `hero`, `list`, `detail`, `grid`, or `dialog` (modal only). A hero or list can place artwork beside its menu. Detail and grid layouts add a focus-driven context panel. A grid or dialog uses flat controls and sets `columns` from one to four. Other optional layout fields are `eyebrow`, `detailTitle`, and `art` (`orbit`, `signal`, `terrain`, or `tower`).

All controls use `id`, `type`, `label`, and optional `detail`. Buttons and cards dispatch an `action`. A permanently disabled button or card can omit the action. Cards can add `art` and a `badge`. Buttons and cards can use `tone: "primary"` or `"quiet"`. Toggles and sliders write a declared `setting`. Boolean settings use `type: "boolean"` and a boolean `initial`. Integer settings use `type: "integer"` with `min`, `max`, `step`, and an aligned `initial`.

A `tabs` entry defines one top-level tab set per screen. It contains `initial` and two to eight `tabs`, each with `id`, `label`, and `controls`. The selected tab is the tab stop in the strip. Left/Right changes tabs from the strip and adjusts ranges from a slider. The dedicated tab intents switch categories from anywhere within the active screen.

An ordinary control can use `disabled: true` or `enabledWhen: "dirty"` / `"clean"`. Disabled controls stay visible and reject focus and activation. Dirty means a draft value differs from its saved value. Each frame preserves its focused control and tab while a child is open. On return, fallback order is the remembered target, eligible initial target, first enabled control, then the canvas surface.

`navigation.mode` optionally selects `linear`, `horizontal`, or `grid`. Grids and dialogs default to grid navigation. Linear mode traverses Up/Down. Horizontal mode traverses Left/Right. Grid mode scans along the requested row or column, skips disabled cells, and keeps their positions. `wrap: true` enables wrapping on the active axis. Optional `links` entries have `from` and directional control IDs (`up`, `down`, `left`, `right`). A visible, enabled explicit target takes priority over ordinary movement. Tabs and sliders handle their own horizontal input before the grid logic.

## Semantic actions

An action uses `id`, optional human-readable `label` for screen-level prompts, and ordered `rules`. Each rule has `effects` and optionally `when: "dirty"` or `"clean"`. The first match wins. An unguarded rule may appear last as a fallback.

- `{ "type": "push", "screen": "screen-id" }` adds a frame. Optional `context` is plain text displayed below the new screen title. The root stays at the bottom. Duplicate open frames and menus pushed above a modal are rejected.
- `{ "type": "visit", "screen": "screen-id" }` replays a recorded destination. It opens a new frame or trims the stack to an existing destination and initializes that frame's replay focus.
- `{ "type": "pop" }` removes the top frame. The root cannot pop.
- `{ "type": "commit" }` replaces saved session values with the draft.
- `{ "type": "discard" }` resets the draft to the saved session values.

Rules evaluate their guard once. An invalid stack operation cancels the entire effect list. Settings use one session-wide draft. Bindings and device labels live in the browser input adapter.

## Reference and evidence

A nonmodal screen can use `reference` with an `image` path, `alt`, source `width` and `height` in pixels, its own `evidence`, and `hotspots`. Each hotspot names a `control` and gives `x`, `y`, `w`, and `h` as fractions of the original image, measured from its top-left corner. Use positive rectangles within the image and avoid overlap. Hidden tab controls lose their hotspots. A range hotspot focuses its canonical slider. Reference mode uses pointer overlays and retains the canonical controls for keyboard and assistive technology. The inspector can also focus and activate controls.

Image paths are restricted to local PNG, JPEG, WebP, or SVG below the served `assets/` directory. The image fits proportionally. If dimensions differ or the image is unavailable, the interactive wireframe remains visible. In-canvas dialogs are simulated over the underlying view.

Both screen and reference evidence contain `status` (`observed` or `proposed`), `method` (`synthetic`, `native-capture`, `source-review`, or `browser-replay`), and a short `note`. A synthetic example is proposed. Keep private captures in the private adapter.

The validator rejects unknown fields, undeclared IDs, and unsafe image paths. Specs are limited to 256 KiB and contain literal data.
