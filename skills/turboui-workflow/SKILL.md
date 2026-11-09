---
name: turboui-workflow
description: Author or review game menu flows in TurboUI and prepare evidence-backed CommonUI and Enhanced Input handoffs. Use for screen specs, screenshot hotspots, directional focus, shared wireframe and styled previews, and native mapping plans.
---

# TurboUI workflow

1. Separate existing-flow replay, proposed design, and native implementation. Read the project's UI profile or use the [profile template](references/project-profile.template.md) and record open mappings.
2. For authoring, use the [v1 specification](references/spec-v1.md) and [worked recipes](references/recipes.md). They cover adding screens, linking directional focus, attaching captures, styling bricks, and mapping native owners.
3. Keep screen, control, and action IDs stable across the three canvas views. Define initial focus, Back restoration, disabled rules, and draft settings before styling. A workbench map jump previews a path. Replay through the actual controls to evaluate Back.
4. For review and handoff, use the [evidence workflow](references/evidence.md). Separate project source, native captures, browser replay, and synthetic proposals. Tie CommonUI and Enhanced Input mappings to the actual project revision and local-player lifecycle.
5. Deliver the requested spec, preview, or implementation packet. Report routes and devices actually checked, and list unresolved mappings.

Keep private captures and native asset mappings in the project adapter. Follow the current project's authorization for editor, capture, and publication actions.
