# Evidence workflow

| Source | What it can substantiate | Record with it |
| --- | --- | --- |
| Project source or asset inspection | A configured mapping, handler or intended behavior | Project revision, file or asset and unresolved runtime questions |
| Native screenshot or input trace | What appeared or received focus during the recorded action | Build, viewport dimensions, device, human or synthetic input, route and focused control |
| Browser replay | How the spec and browser adapter behaved | Spec revision, browser, input device, route, focus and state result |
| Synthetic illustration or proposal | A design to review | Intended interaction, assumptions and open decisions |

For an existing flow, preserve the observed entry, Back result, default focus and inactive controls, including apparent defects. Mark steps with no evidence as open. Express proposed changes in a separate versioned spec or change packet so the current and target behaviors stay traceable. A native reference image confirms only the state it captured. A browser screenshot and a native screenshot carry different provenance even if the layout matches.

For each changed route, record the starting stack, input intent, focused control before and after, settings guard, expected stack, actual stack and evidence source. Check clean and dirty exits, cancel, disabled controls and device changes. Include any local constraints on controller, viewport, engine and tool access.
