# Worked TurboUX recipes

Use the bundled example if the workbench folder is available. These snippets fit the [v1 format](spec-v1.md) independently of the example. Replace IDs with your project's stable IDs.

## Add a screen

To add a root-linked Credits screen, append the following action and screen, then add a root button. Reuse a Back action with a single pop or add one if needed.

~~~json
{ "id": "credits.open", "label": "Open credits",
  "rules": [{ "effects": [{ "type": "push", "screen": "credits" }] }] }
~~~

~~~json
{ "id": "credits", "kind": "menu", "lane": "Front end",
  "previewPath": ["home", "credits"], "title": "Credits",
  "description": "Meet the team.", "layout": { "type": "list", "art": "orbit" },
  "evidence": { "status": "proposed", "method": "synthetic", "note": "First layout proposal." },
  "initialFocus": "credits.back", "back": "dialog.cancel",
  "controls": [{ "id": "credits.back", "type": "button", "label": "Back", "action": "dialog.cancel" }] }
~~~

In Home's controls add `{ "id": "home.credits", "type": "button", "label": "Credits", "action": "credits.open" }`. Open through Home to review Back restoration to `home.credits`. Use the flow map for a direct preview. The direct preview starts each frame at its declared initial focus.

## Change directional navigation

An activities layout with `"columns": 2` starts with four cells. If the bottom-right card is disabled, pressing Down from the top-right card has no valid same-column target. Add an explicit enabled fallback.

~~~json
"navigation": { "mode": "grid", "links": [
  { "from": "activities.relay", "down": "activities.orbit" }
] }
~~~

Verify from the canonical controls. Keep the disabled cell in the grid so layout and focus geometry stay aligned. Give explicit links stable control IDs rather than visible labels.

## Attach a capture

Copy an authorized 1920 × 1080 frame into the private workbench copy under `assets/captures/pause.png`. If a 480 × 90 button begins at pixel (192, 270), divide X and W by 1920 and Y and H by 1080.

~~~json
"reference": {
  "image": "assets/captures/pause.png", "alt": "Pause menu in the recorded game build",
  "width": 1920, "height": 1080,
  "evidence": { "status": "observed", "method": "native-capture", "note": "Record revision, viewport and input here." },
  "hotspots": [{ "control": "pause.resume", "x": 0.1, "y": 0.25, "w": 0.25, "h": 0.0833333333 }]
}
~~~

Open Reference and inspect the overlay at two window sizes. Compare activation with the same ID in Wireframe. Update the reference evidence when the capture changes.

## Style a brick

Set a card's `art` to `"tower"` and its `badge` to `"Training"`. Give a primary button `"tone": "primary"`. To vary the full styled view, use `"theme": { "palette": "aqua", "density": "compact" }`. The underlying card, action, and focus IDs stay stable. For a new visual treatment, extend the existing CSS token vocabulary or add a named art variant with a corresponding validator entry. Compare long-text and 150% previews with the neutral layout.

## Prepare CommonUI and Enhanced Input mapping

Open the [project profile template](project-profile.template.md). Record the actual project revision and fill rows such as these using real project assets.

| Spec item | Resolve from project evidence | Acceptance |
| --- | --- | --- |
| `pause` and `confirm-apply` | Existing CommonUI menu/modal stack owners and activatable widget assets | The modal alone handles game-menu input while open |
| `pause.settings` and `settings.apply` | Named child controls and desired/restore focus policy | Back restores the control that opened the child |
| Back, Pause, Accept, tab changes | Project input owners, Enhanced Input contexts and priorities, consume and remove sites, glyph source | One semantic intent per press and no gameplay action leakage |
| `audio.volume` | Draft/apply owner, runtime setting and persistence authority | Cancel retains draft, apply commits and discard restores |

Mark uncertain mappings Open with the evidence needed. In authorized native runs, record the open stack, focused target, active contexts, and physical versus synthetic input separately from browser replay.
