# Future Figma adapter contract

The browser consumes the TurboUI JSON spec as its semantic source. A future Figma adapter should exchange a separate, versioned presentation mapping keyed by spec version, flow ID, screen ID and control ID. Use the spec IDs as the join keys and store Figma node IDs as adapter metadata. Localized labels and Figma layer names can change independently of those keys.

The starter uses a fixed CSS token vocabulary. Preserve token names across presentation modes.

| Token | Presentation role |
| --- | --- |
| `--ui-background` | Layer background |
| `--ui-surface` | Control surface |
| `--ui-ink` | Primary text |
| `--ui-muted` | Secondary text |
| `--ui-line` | Border |
| `--ui-focus` | Focus ring and range accent |
| `--ui-selected` | Selected or hovered surface |
| `--ui-radius` | Control corner radius |
| `--space-unit` | Base spacing |

A future import can propose token values, asset references and normalized rectangles. It should report unknown or duplicate IDs, offer a reviewable diff, and require an explicit spec edit to change semantic actions, guards, control identities or focus. Normalize rectangles against the annotated frame's own bounds and preserve reference evidence in the spec. Adapter implementation and round-trip validation remain future work.
