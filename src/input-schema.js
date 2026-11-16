export const inputSchema = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "turboux-input/1",
  "title": "TurboUX input document v1",
  "description": "Engine-neutral description of input actions, mapping contexts, input states, screens and review decisions. Engine-specific data goes in `native` objects, keyed by the adapter id.",
  "type": "object",
  "additionalProperties": false,
  "required": ["format", "version", "source", "devices", "actions", "contexts", "states"],
  "properties": {
    "format": { "const": "turboux-input" },
    "version": { "const": 1 },
    "id": { "type": "string" },
    "title": { "type": "string" },
    "source": {
      "type": "object", "additionalProperties": false, "required": ["adapter", "readAt"],
      "properties": {
        "adapter": { "type": "string", "description": "adapter identifier" },
        "adapterVersion": { "type": "string" },
        "engine": { "type": "string", "description": "e.g. 5.8.4" },
        "revision": { "type": "string", "description": "VCS revision the data was read at" },
        "readAt": { "type": "string", "format": "date-time" },
        "method": { "$ref": "#/$defs/method" },
        "note": { "type": "string" }
      }
    },
    "devices": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["id", "kind"],
        "properties": {
          "id": { "$ref": "#/$defs/id" },
          "kind": { "enum": ["keyboard", "mouse", "gamepad", "touch", "other"] },
          "label": { "type": "string" },
          "keyPattern": { "type": "string", "description": "Regex that assigns a key to this device, e.g. ^Gamepad_" }
        }
      }
    },
    "actions": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["id"],
        "properties": {
          "id": { "$ref": "#/$defs/id" },
          "label": { "type": "string" },
          "description": { "type": "string" },
          "group": { "type": "string", "description": "Folder or feature group" },
          "valueType": { "enum": ["digital", "axis1d", "axis2d", "axis3d"] },
          "consumesInput": { "type": "boolean" },
          "triggersWhenPaused": { "type": "boolean" },
          "triggers": { "$ref": "#/$defs/stack" },
          "modifiers": { "$ref": "#/$defs/stack" },
          "display": {
            "type": "object", "additionalProperties": false,
            "properties": {
              "remapName": { "type": ["string", "null"], "description": "Player-mappable name; null = not exposed for remap" },
              "displayName": { "type": "string" },
              "category": { "type": "string" },
              "metadataStatus": { "enum": ["ok", "missing", "mismatch", "unknown"] },
              "metadataNote": { "type": "string" }
            }
          },
          "evidence": { "$ref": "#/$defs/evidence" },
          "native": { "$ref": "#/$defs/native" }
        }
      }
    },
    "contexts": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["id", "mappings"],
        "properties": {
          "id": { "$ref": "#/$defs/id" },
          "label": { "type": "string" },
          "mappings": {
            "type": "array",
            "items": {
              "type": "object", "additionalProperties": false, "required": ["action", "key"],
              "properties": {
                "action": { "$ref": "#/$defs/id" },
                "key": { "type": "string", "description": "Opaque engine key name" },
                "device": { "$ref": "#/$defs/id" },
                "triggers": { "$ref": "#/$defs/stack" },
                "modifiers": { "$ref": "#/$defs/stack" },
                "remapName": { "type": ["string", "null"] }
              }
            }
          },
          "evidence": { "$ref": "#/$defs/evidence" },
          "native": { "$ref": "#/$defs/native" }
        }
      }
    },
    "states": {
      "type": "array",
      "description": "A named set of active contexts (adapter-defined input state asset).",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["id", "contexts"],
        "properties": {
          "id": { "$ref": "#/$defs/id" },
          "label": { "type": "string" },
          "priority": { "type": "number" },
          "mode": { "enum": ["game", "ui", "game-and-ui", "other"] },
          "flags": {
            "type": "object", "description": "Engine-neutral booleans, e.g. showCursor, flushInput, ignoreLook, ignoreMove, lockGear",
            "additionalProperties": { "type": "boolean" }
          },
          "contexts": {
            "type": "array",
            "items": {
              "type": "object", "additionalProperties": false, "required": ["context", "priority"],
              "properties": { "context": { "$ref": "#/$defs/id" }, "priority": { "type": "number" } }
            }
          },
          "evidence": { "$ref": "#/$defs/evidence" },
          "native": { "$ref": "#/$defs/native" }
        }
      }
    },
    "screens": {
      "type": "array",
      "description": "Optional. Links to UX screens (TurboUX flow screen ids) and their states.",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["id", "states"],
        "properties": {
          "id": { "$ref": "#/$defs/id" },
          "label": { "type": "string" },
          "states": {
            "type": "array",
            "items": {
              "type": "object", "additionalProperties": false, "required": ["state", "evidence"],
              "properties": { "state": { "$ref": "#/$defs/id" }, "role": { "enum": ["base", "overlay"] }, "evidence": { "$ref": "#/$defs/evidence" } }
            }
          },
          "intents": {
            "type": "object", "description": "Semantic intent -> input action id, e.g. back -> menu.back",
            "additionalProperties": { "$ref": "#/$defs/id" }
          },
          "image": { "type": "string", "description": "Relative asset path; optional" }
        }
      }
    },
    "decisions": {
      "type": "array",
      "description": "Human review records (remap review, conflict verdicts). Never derived.",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["subject", "topic", "value"],
        "properties": {
          "subject": { "type": "string", "description": "Ref like action:IA_Jump, state:GIS_Driving, conflict:<id>" },
          "topic": { "enum": ["remappable", "linkedGroup", "note", "conflictVerdict", "other"] },
          "value": { "type": ["string", "boolean"] },
          "author": { "type": "string" },
          "origin": { "enum": ["human", "assistant", "import"] },
          "at": { "type": "string", "format": "date-time" }
        }
      }
    },
    "derived": {
      "type": "object",
      "description": "Optional cache of computed results (conflicts, resolved tables). Readers must be able to recompute it; it is never the source of truth.",
      "properties": {
        "computedAt": { "type": "string", "format": "date-time" },
        "resolverVersion": { "type": "string" },
        "conflicts": {
          "type": "array",
          "items": {
            "type": "object", "required": ["id", "state", "key", "entries", "kind"],
            "properties": {
              "id": { "type": "string" },
              "state": { "$ref": "#/$defs/id" },
              "key": { "type": "string" },
              "kind": { "enum": ["same-priority", "priority-shadowed", "both-fire", "trigger-overlap"] },
              "entries": {
                "type": "array",
                "items": {
                  "type": "object", "required": ["context", "action", "priority"],
                  "properties": { "context": { "type": "string" }, "action": { "type": "string" }, "priority": { "type": "number" }, "triggers": { "$ref": "#/$defs/stack" } }
                }
              }
            }
          }
        }
      }
    }
  },
  "$defs": {
    "id": { "type": "string", "minLength": 1, "maxLength": 200 },
    "method": { "enum": ["source-review", "native-capture", "browser-replay", "synthetic", "manual"] },
    "evidence": {
      "type": "object", "additionalProperties": false, "required": ["status", "method"],
      "properties": {
        "status": { "enum": ["observed", "proposed"] },
        "method": { "$ref": "#/$defs/method" },
        "note": { "type": "string" }
      }
    },
    "stack": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["type"],
        "properties": {
          "type": { "type": "string", "description": "e.g. pressed, released, hold, tap, chorded, negate, swizzle, deadzone" },
          "params": { "type": "object" },
          "native": { "type": "string", "description": "Raw engine text, kept for traceability" }
        }
      }
    },
    "native": {
      "type": "object",
      "description": "Adapter-owned data, keyed by adapter id. Core never interprets it.",
      "additionalProperties": { "type": "object" }
    }
  }
}
;
