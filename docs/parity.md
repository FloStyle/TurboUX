# Input command parity and compatibility

All rows use the existing `{type, expectedRevision, origin, summary, payload}` envelope. `executeProjectCommand` validates revisions before applying changes. Read commands return `readOnly: true` with the unchanged revision. Node and Rust transports force assistant origin for MCP callers; an incoming `origin: human` cannot impersonate a human decision.

| UI path | Command | Shared implementation |
|---|---|---|
| Inputs → Import | `input.import {doc}` | `validateInput`, `inputCommand` |
| States / screen details | `input.resolve {state}` or `{screen,device}` | `resolveInputs`, `screenInputs` |
| Conflicts | `input.conflicts {state?,device?}` | `resolveInputs` |
| Action filters / Devices key usage | `input.query {query,args}` | `queryInputs` |
| Contexts → Propose mapping | `input.mapping.set {context,action,key,device,index?}` | `inputCommand` |
| States → Propose activation | `input.state.context.set {state,context,priority,remove?}` | `inputCommand` |
| Actions → Propose metadata | `input.action.patch {action,fields}` | `inputCommand` |
| Canvas state card / Screen links | `input.screen.link {screen,state,role,remove?}` | `inputCommand` |
| Screen links → Bind intent | `input.intent.set {screen,intent,action}` | `inputCommand` |
| Review → Record human decision | `input.decision.set {subject,topic,value}` | `inputCommand` |
| Export input JSON | `input.export {}` | `inputCommand` |
| Proposals → Preview / Apply | Any supported command, assistant origin | `executeProjectCommand` |

Use the existing `turboui_project_command` MCP tool with `{id,command}`. The legacy tool and wire names remain deliberate compatibility aliases. Canvas, Factory, Styles and Skills retain their existing `component.add`, `project.replace`, `elements.append`, shared preset/skill and history paths; there is no second project store.

The input document is the supplied `turboux-input` version 1 shape. Native adapter objects are preserved but not interpreted by the core. Device keys remain opaque strings. The bounded schema validator implements the supplied schema vocabulary and additionally checks IDs and references; it does not execute regexes from `keyPattern` or validate arbitrary extension schemas. Input files are bounded to 750 KB, authoring metadata to 300 KB, individual UI definitions to 1 MiB and project JSON to 4 MiB. The larger definition bound accommodates an explicit imported-evidence snapshot alongside the working input document.

The imported snapshot is retained in `authoring.inputEvidence`. Proposals change the working input document and mark evidence proposed. Reimports retain valid screen links, intents and prior decisions; `authoring.inputImportReport` lists dropped links/subjects. New imported decision claims are marked import. Cached `derived` results are discarded and recomputed. Human decisions cannot be overwritten by assistant commands, including `project.replace`.

Resolver findings are static analysis, not native runtime outcomes. Equal-priority distinct actions are ambiguous; lower-priority actions are shadowed when the top candidates consume input; non-consuming top candidates allow both-fire findings. Trigger differences add overlap information. Complex triggers, modifiers and axes make effective winners unknown. Screen links explicitly choose the active state set; adapter-specific state stack lifecycle is outside this simulation.

Play uses the same screen resolver for authored keyboard intent bindings. A linked screen suppresses unmapped Enter/Backspace/project-profile shortcuts; generic focus navigation remains available. Physical controller detection remains the preexisting standard Gamepad API path and has not been verified with hardware. No native asset writes occur.

Not implemented in this bounded increment: revision-to-revision input diff UI, full table column customization, arbitrary trigger execution, player remap profiles and engine state-stack equivalence.

## Structured vector exchange (bounded candidate)

| Human action | MCP command | Shared implementation | Verified result |
| --- | --- | --- | --- |
| Export / Structured SVG reference | project.export, format svg | exportSvgScene / exportStructuredSvg | Browser download equals actual MCP export |
| Import SVG, inspect changes, cancel | scene.import.preview, svg | sceneInput / readStructuredSvg / importScene | Supported edit review; cancel leaves model intact |
| Apply selected SVG screens | scene.import.apply, svg, screens, includeGrids | Same parser and revisioned command executor | Human apply/Undo/Redo/Save/reopen/Play and actual MCP apply pass |
| Refuse malformed/external SVG | Same preview/apply commands | Same data-only parser and model validation | Script/image/URL/unsupported inputs refused without model mutation or external requests |

The export dialog/download and review selection are human presentation state; MCP receives the same document/loss data and supplies selected IDs explicitly. Figma plugin actions occur in Figma and are not TurboUX live-session commands. Adapter fixtures pass; authenticated Figma execution remains pending.
