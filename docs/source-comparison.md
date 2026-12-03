# What the workbench takes from the original prototypes

The local archives were read as design references. The generic example uses new names and original synthetic artwork.

| Reference | Retained in TurboUX | Adaptation |
| --- | --- | --- |
| Menu-flow replay | Three-pane dark shell, screen lanes, current/reachable/visited markers, layer path, navigation history, capture, active device prompts, focus list, restart, and direct screen inspection | The map is a workbench preview. Real Back is modeled in the shared reducer. The input panel uses pressable key labels for the active intents. Evidence sits outside the canvas. |
| Interactive wireframe | Proportional 16:9 canvas, safe-area overlay, tabbed list and contextual detail, action strip, contained dialogs, state selector, input device, restart, text scaling, and long-text simulation | Canvas size and safe inset are authored. Hero, list, detail, grid, and dialog layouts share control IDs across Reference, Wireframe, and Styled. Alternate states come from literal JSON. |

The generic workbench uses pressable prompt rows in place of a controller silhouette. Capture alignment is authored per screen, and the example contains one illustrated Pause frame. Debug jumps use explicit paths and can bypass guards. Use normal traversal when reviewing authored behavior.

Visual and runtime validation remain pending. See [verification and limits](turboux-validation.md).
