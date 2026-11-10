# TurboUI design

Authority: docs/product-spec.md (approved consolidated 2026-11-10 specification). Mode: Operate.

Primary visual reference: AcmeAI/ComfyUI 8784540f — image-rich canvas, charcoal shell, understated project tabs and simple left panel. Miro informs handles and contextual manipulation. BrickLink informs searchable categorized visual presets. No AI/GPU/account ornaments copied.

Hierarchy: 44px project bar, 36px project tabs, 64px rail, 220px searchable left panel, remaining canvas, contextual 300px right inspector, 42px footer. Panels reserve grid space; they never cover the editable artboard. At smaller widths the side panels narrow and can collapse.

Typography: system sans, 13px primary chrome, 11–12px secondary labels, 16px panel headings. Content typography is independently editable. Spacing uses 4/8/12/16/24px. Neutral surfaces #171717 canvas, #202020 rail/bar, #232323 panels, #252525 tabs; text #ededed / #bcbcbc. Borders are subtle separators, strong outlines reserved for selection. Colors primarily belong to game content.

Interaction and representation are independent. Captures are locked references; missing rectangles remain Unplaced. Authored design-unit geometry persists independently of macro frame positions. Private baked thumbnails are evidence, never claimed as reconstructed shaders. Imported fonts/native animations remain unresolved where not supplied.

Implementation and visual acceptance are separate in docs/delivery-plan.json. Current shell and expanded palette require actual browser review at normal and smaller desktop widths. CUA browser surface was unavailable during this source batch.

## Grid factory
Contextual left-rail factory, ordinary compact fields and named presets. Artboard SVG guides stay separate from macro dots and game controls. Neutral low-opacity lines, zoom-aware minor density, no permanent additional toolbar. The annotated 15×5 unit is known; starter safe-area/zone/card dimensions are authored proposals.

## Compact command shell
One 38px command row: brand, Project/Edit/View/Tools, Canvas/Edit/Play, Save/Export and save state. Project tabs use 29px. No separate canvas toolbar row. Collapse explicitly zeroes the left track, with an Open rail affordance. Camera capsule contains only zoom and Fit; arrangement and connection display live in View. Native details controls support Tab/Enter, arrow traversal, Escape and outside dismissal.

## Fonts and icon library
Bundled Noto Sans for editor chrome only. Small official outlined SVG shell subset with text labels; no icon font dependency. Project menu sits beside the brand, project tabs occupy the left of the command row, and Input is a styled popup on the right. Library groups skills/fonts/icons; fonts and icons are explicitly downloaded and saved in browser storage, with an offline transfer file. Source/license provenance stays with the data.

3D showcase: contextual left factory, explicit Apply then project Save, one opt-in live renderer, in-memory posters on macro frames. Rig cm/degrees and crop debug are separate from immutable reference imagery. Browser startup repaired by retaining detached rail controls; narrow inspector options wrap in two columns.
