# Experimental Figma adapter

1. In TurboUI, use Export → Scene interchange. Save the JSON.
2. Import this directory's manifest.json as a development plugin in Figma Design.
3. Choose the JSON file. Optionally attach the referenced PNG/JPEG/GIF files by filename (unique basenames, 32 MiB total, maximum 4096 px per dimension). Files stay in the Figma document; this plugin makes no network requests.
4. Optionally create editable component nodes for preset elements. These are independent components, not a reconstructed shared instance library.
5. Edit supported geometry, labels, solid fill/stroke colors, font size and corner radius. Group/tab children preserve artboard coordinates through parent-local conversion. Tab pages overlap intentionally; toggle their visibility to inspect each. Tab visibility is a design inspection aid, not a changed runtime initial tab.
6. Select imported top-level screen frames, export, and download the resulting JSON. In TurboUI, import the scene and review per-screen current/incoming values and loss notes before applying. Uncheck screens to retain their current version. Undo restores an applied import.

Stale project revisions are refused. The review offers a fresh export rather than silently overwriting newer work. Existing routes and native metadata stay in TurboUI. Unknown IDs/type changes are skipped with a loss report; cloning Figma nodes does not create new TurboUI IDs.

Supported: existing frames/groups, tab-page hierarchy, editable labels, basic rectangles/style values, optionally attached images, and preset component nodes. Unsupported: arbitrary .fig files, arbitrary font/effect fidelity, auto-layout semantics, rotation, changed/new image bytes on return, component-instance binding, native shaders and interactions. Image replacement in Figma retains the original TurboUI asset reference and reports that loss. Unplaced semantic controls are omitted, not assigned invented geometry.

The adapter follows the official createComponent/createImage plugin API contracts. A minimal API harness checks hierarchy/coordinate conversion, labels, image metadata and revision refusal. **No real Figma export → style → import acceptance has been performed.** Compatibility remains pending that external check.
