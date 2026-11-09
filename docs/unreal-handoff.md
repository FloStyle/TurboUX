# Unreal implementation handoff

This is the proposed behavior packet. [The browser spec](../examples/pause-settings.json) defines the model. Record native assets and owners in the private [project profile](../skills/turboui-workflow/references/project-profile.template.md). Native mappings remain open until project inspection.

## Resolve the adapter

1. Record engine and project revisions, the local player, the viewport, the root layout, and menu/modal ownership. Find an adjacent implemented flow and identify its existing CommonUI layers, activatable widgets, and focus lifecycle.
2. Trace Pause, Back, Accept, directional navigation, and tab changes from the project's CommonUI or Enhanced Input configuration to their consumers. Identify action names, context priorities, consumption and teardown sites, and the prompt/remap owner. Trace interruption, widget removal, and return to gameplay.
3. Map each ID below to a real asset, child control, action, or setting. For each choice, record a source reference and revision. Mark unresolved rows Open and name the required evidence.
4. Implement the approved scope using existing project owners and the native settings authority. Compare the result with the transition table. Keep source inspection, browser replay, native synthetic input, and physical device results separate.

| Spec targets | Native mapping to resolve |
| --- | --- |
| `home`, `activities`, `confirm-launch`, `activities.launch` | Front-end layer owners, card availability source, route selection and actual session entry |
| `gameplay`, `game.pause`, `game.resume` | Local player/viewport, pause authority, active gameplay context, and return focus |
| `pause`, `settings`, `confirm-apply`, `confirm-discard` | Menu and modal layers, widget classes and focus lifecycle |
| `pause.settings`, `settings.volume`, `settings.apply`, cancel controls | Actual child widgets, initial and restored focus IDs, availability guards |
| `settings.audio`, `settings.display` | Tab controls, shoulder navigation, and intended focus after a change |
| `audio.volume`, `audio.menu-sounds`, `display.captions` | Draft owner, values and defaults, apply/discard authority, persistence and error handling |
| Accept, Back, Pause, Navigate, Previous/Next tab | Input binding owners, contexts, priorities, triggers, consume behavior, and glyph/remap source |
| Loading/empty catalog | Project state source and cancel or retry routes. Browser previews are manual. |

## Transition acceptance

| Starting stack or condition | Input | Expected result |
| --- | --- | --- |
| Home | Activities | Home / Activities, `activities.ridge` |
| Activities with a card selected | Accept, then Back | Launch dialog opens at `confirm-launch.cancel`. Back restores the selected card. |
| Launch dialog | Launch | Home / Field view, `gameplay.pause` in the browser. Native routing owns the actual entry. |
| Field view | Pause | Home / Field view / Pause, `pause.resume` |
| Pause | Activate Settings | Settings opens at `settings.volume` |
| Settings with clean draft | Back | Pause, `pause.settings` |
| Settings with dirty draft | Review changes, then Back | Apply dialog opens at `confirm-apply.cancel`. Back restores `settings.apply` and keeps the draft. |
| Apply dialog | Apply changes | Pause, `pause.settings`, draft committed |
| Settings with dirty draft | Back | Discard dialog opens at `confirm-discard.cancel` |
| Discard dialog | Cancel or Discard | Cancel restores the prior eligible Settings focus and keeps the draft. Discard restores saved values and returns to Pause. |
| Pause | Resume or Back | Field view, browser opener restored. Confirm native gameplay focus, context restoration, and input isolation. |

On native return, use the actual opener if eligible, then the desired initial control, then another eligible target. Capture the active layer, focused widget, and active contexts on each checked route.
