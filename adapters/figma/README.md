# Experimental Figma scene adapter

This development adapter creates editable frames, groups, rectangles and text from TurboUX scene JSON. It makes no network requests. The API fixture is tested; live Figma acceptance remains pending. It is not an arbitrary .fig importer.

## Local setup

1. Create a development plugin in Figma Design. Copy the numeric ID assigned in its generated manifest. The supplied manifest.json is a template, not a fabricated registered ID.
2. In this adapter directory run `powershell -NoProfile -ExecutionPolicy Bypass -File prepare-manifest.ps1 -PluginId YOUR_NUMERIC_ID`.
3. Import the resulting manifest.local.json through Figma's development plugin menu. Keep code.js and ui.html beside it. The local manifest is excluded from source and distributions.

## Structured editing and return

1. Save the TurboUX project. Export / Import > Scene interchange downloads stable-ID JSON. The Structured SVG / Figma reference dialog also downloads companion scene JSON.
2. Run the plugin and load JSON. A TurboUX SVG can provide embedded source metadata, but this plugin does not read SVG visual edits; use TurboUX SVG review for those.
3. Optionally attach referenced PNG/JPEG/GIF files by unique filename (32 MiB total, maximum 4096 px per dimension). No remote files are fetched. Keep originals in the portable project.
4. Create frames, optionally independent preset component nodes. Edit an existing label, position/size, solid fill/stroke, font size or radius. Groups/tabs retain artboard coordinates. Tab pages overlap for inspection; visibility is not a changed runtime initial tab.
5. Select imported top-level frames and export JSON. Import it into the same unchanged TurboUX project, inspect current/incoming values and loss notes, select screens, then apply. Test Undo/Redo, Play, Save and reopen.

The adapter loads Inter through Figma's font API; no font is bundled or downloaded. Font unavailability is a prerequisite failure. Original image references, material/motion and native metadata are preserved. Changed image bytes, arbitrary fonts/effects, auto-layout, rotation and component-instance binding are unsupported. Unknown IDs/type changes are reported; stale revisions are refused. Original authored stacking order is preserved; Figma layer reordering is explicitly reported as ignored. Default Figma radius/text values do not introduce new authored overrides on an unchanged return.

## SVG reference limits

SVG exports screen groups, rectangles, plain text and optional grid guides. Figma can place this as vector reference but may discard IDs/metadata or outline text. A Figma-produced SVG return is NOT verified. Use the plugin scene JSON for structured return.

TurboUX SVG import requires original metadata/IDs. It applies existing rectangle geometry, plain labels, six-digit solid colors, font size and radius. Deleted/omitted layers are retained; new/unmapped shapes are reference-only. Grid definitions and original grouping remain unchanged. Transforms except group translate, rich text/tspan, inherited group styles, CSS, script/events, image/use/foreignObject and external resources are refused. Limits: 1 MiB, 12,000 XML elements, depth 50. No image/font bytes are embedded; portable project export preserves assets.

## Pending real Figma acceptance

Run steps 1-5 in Figma: change a label, position and color; export selected frames; inspect/apply/undo the TurboUX diff; Save/reopen and check original navigation. Include an attached image and a tab group. Record Figma version/results before claiming live roundtrip acceptance.

Official references: [development plugins](https://help.figma.com/hc/en-us/articles/360042786733-Create-a-classic-plugin-for-development), [manifest ID](https://developers.figma.com/docs/plugins/manifest/), [SVG export API](https://developers.figma.com/docs/plugins/api/properties/nodes-exportasync/).
