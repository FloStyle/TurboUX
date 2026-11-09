# TurboUI canvas design

Operate mode. Follow specification section 15: one content-rich spatial canvas, not separate screen and graph workspaces.

- Content leads: real SAMPLE captures are 480px-wide frames with quiet 32px headers. Proposed frames show lightweight structure; only one entered frame mounts the live runtime. Focus temporarily doubles viewing width without changing game resolution or local component layout.
- Chrome: thin neutral project/guide/export bar, compact search/mode strip, floating zoom/link controls. Properties, palette, connection form and input diagrams appear contextually and can close. No mandatory side rails.
- Neutral surfaces: #171717 canvas, #202020 toolbar, #262626 panels, #e8e8e8 text, #aaa secondary text. Selection uses light-grey outlines. Capture image colors remain untouched. Game styling stays scoped to the live frame.
- Type: system sans; 13–14px editor controls, 15px frame titles, 11–12px frame metadata; ordinary prose 16px. IDs use monospace only where useful. Spacing follows a 4px base with 8px tight groups and 12–16px sections.
- Cables: Selected by default; none before selection. All/Hidden and direction filters never alter the model. Labels appear on hover/selection; ports are tied to explicit actions, including proposed unassigned controls.
- Interaction: pointer-centered zoom; blank/middle/Space drag pan; header drag organizes frames; double-click/Edit contents enters; Escape exits/cancels. Play owns game input only inside the active frame. Editing never activates game actions.
- Provenance: source captures immutable; proposals, authored hotspots and unresolved native mappings explicit. Palette registry is provisional pending Claude's actual catalogue.

Visual, runtime, responsiveness and accessibility interaction acceptance remain pending. The supplied images guided structure; they are not screenshots of this implementation.


November 10 correction: macro nodes always retain supplied captures; proposal editing happens only on entry. Directed branch spacing is 650px horizontally / 360px vertically. Existing manual coordinates take precedence. Shift selection, snapped group movement, immediate coalesced cable redraw, clear destination hover, and 120ms outline/shadow feedback make manipulation legible. No movement tween or bounce; reduced motion removes transitions. Ports expose labels on hover/focus rather than permanent lists. Components is an on-demand overlay. Fit/zoom/layout are compact floating actions; link filters are a popover.

Reference mapping (design guidance only; external imagery never packaged as game content): `8784540f` is primary for image-rich nodes, labels above, discreet ports and neutral charcoal. `d1edda78` guides contextual properties during focused editing with same-canvas return. `07f02715` and `1aa37444` guide on-demand searchable tiles; a full thumbnail template catalogue awaits actual component definitions. `cc1c5b57` informs spacing/grouping only. `65333bd8` informs compact fit/zoom controls; minimap/grouping remains future scope. Earlier `f03cd107` remains the content-first direction; `56f2c0e8` is the noise counterexample.

Cable display: neutral counted directed bundles by default, shared source-side corridors, arrowheads, and independent IN/OUT selection filters. Muted slate/mauve is optional and has explicit direction labels; it carries no success/error meaning. Hover reveals routes; activation opens an individual-route chooser. All filtering and bundling are presentation-only.


Focused artboard stage: isolate the selected frame rather than enlarging it over neighbours. Actual-unit editable leaf layers sit over a separately toggleable immutable reference. One quiet Layers inspector replaces stacked fixed forms; semantic Properties is contextual. Element tiles use miniature previews/categories, while Skill Library searches packaged real text. Undo/redo/export use compact labelled tooltips. Fine artboard grid and smaller macro dots are separate toggles. Latest reference crops informed compact search, segmented choices, layer hierarchy and low-border panels; they are not included as game assets. Short dashed return cables replace large perimeter loops; this is schematic presentation, not obstacle avoidance.

Palette Stage 1: a glass card is one semantic material family with variants, not 163 graph-node controls. Native confidence and mapping live in a closed disclosure on the selected layer; private reference families are grouped and searchable within Elements. The generic recipe remains neutral and asset-free. This is a rounded material tile with cover-fit art and bounded state controls, never backdrop-blur glassmorphism.
