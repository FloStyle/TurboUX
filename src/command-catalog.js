// Shared UI/MCP command discovery. Runtime domain validators remain authoritative.
export const commandCatalog = [
  {
    "name": "selection.set",
    "ui": "Canvas / select screen and elements",
    "description": "Persist a validated selection. Browser camera and focus are local.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "controls": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "screen",
        "controls"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "screen.patch",
    "ui": "Canvas / Properties / screen",
    "description": "Update title, description or lane.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "fields": {
          "type": "object",
          "properties": {
            "title": {
              "type": "string"
            },
            "description": {
              "type": "string"
            },
            "lane": {
              "type": "string"
            }
          },
          "additionalProperties": false
        }
      },
      "required": [
        "screen",
        "fields"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "component.add",
    "ui": "Element Factory / Insert or drag",
    "description": "Insert a built-in or project preset. Optional preset carries a validated reusable leaf definition.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "component": {
          "type": "string"
        },
        "label": {
          "type": "string"
        },
        "tab": {
          "type": "string"
        },
        "box": {
          "type": "object"
        },
        "preset": {
          "type": "object"
        }
      },
      "required": [
        "screen",
        "component"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "elements.append",
    "ui": "Canvas / Build with agent / Accept",
    "description": "Append 1\u201320 leaf controls with authored geometry.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "controls": {
          "type": "array",
          "items": {
            "type": "object"
          },
          "minItems": 1,
          "maxItems": 20
        }
      },
      "required": [
        "screen",
        "controls"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "project.replace",
    "ui": "Canvas / property editor, import and legacy layer edits",
    "description": "Validated whole working model replacement. Specific command paths are preferred when available; baseline is retained.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "working": {
          "type": "object"
        }
      },
      "required": [
        "working"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "assets.bind",
    "ui": "Library / bind shared dependencies",
    "description": "Bind project-relative asset paths to shared content IDs.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "bindings": {
          "type": "object",
          "additionalProperties": {
            "type": "array",
            "items": {
              "type": "string"
            }
          }
        }
      },
      "required": [
        "bindings"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "frame.move",
    "ui": "Canvas / move one screen",
    "description": "Move a screen on the macro canvas.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "x": {
          "type": "number"
        },
        "y": {
          "type": "number"
        }
      },
      "required": [
        "screen",
        "x",
        "y"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "frames.move",
    "ui": "Canvas / move selected screens",
    "description": "Move several screens atomically.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "positions": {
          "type": "object"
        }
      },
      "required": [
        "positions"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "frames.arrange",
    "ui": "View / Arrange frames",
    "description": "Arrange screen positions from navigation.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {},
      "required": [],
      "additionalProperties": false
    }
  },
  {
    "name": "group.edit",
    "ui": "Canvas / Layers / grouping",
    "description": "Create, update, remove or reorder groups using the shared hierarchy validator.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "operation": {
          "type": "string"
        },
        "id": {
          "type": "string"
        },
        "parent": {
          "type": "string"
        },
        "label": {
          "type": "string"
        },
        "controls": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "fields": {
          "type": "object"
        }
      },
      "required": [
        "screen",
        "operation"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "grid.edit",
    "ui": "Canvas / Panels / Grid",
    "description": "Upsert, assign or remove a grid preset.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "operation": {
          "enum": [
            "upsert",
            "assign",
            "remove"
          ]
        },
        "preset": {},
        "screen": {
          "type": "string"
        },
        "fields": {
          "type": "object"
        },
        "id": {
          "type": "string"
        },
        "detach": {
          "type": "boolean"
        }
      },
      "required": [
        "operation"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "scene.edit",
    "ui": "Canvas / Panels / 3D",
    "description": "Upsert, assign or remove a bounded showcase scene.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "operation": {
          "enum": [
            "upsert",
            "assign",
            "remove"
          ]
        },
        "scene": {},
        "screen": {
          "type": "string"
        },
        "control": {
          "type": "string"
        },
        "id": {
          "type": "string"
        }
      },
      "required": [
        "operation"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.import",
    "ui": "Inputs / Import JSON",
    "description": "Validate evidence, retain valid links and human decisions; discard derived cache.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "doc": {
          "type": "object"
        }
      },
      "required": [
        "doc"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.resolve",
    "ui": "Inputs / States; Canvas / summaries; Play",
    "description": "Resolve active state or screen contexts with explicit unknown semantics.",
    "readOnly": true,
    "payload": {
      "type": "object",
      "properties": {
        "state": {
          "type": "string"
        },
        "screen": {
          "type": "string"
        },
        "device": {
          "type": "string"
        }
      },
      "required": [],
      "additionalProperties": false
    }
  },
  {
    "name": "input.conflicts",
    "ui": "Inputs / Conflicts",
    "description": "Recompute conflict findings.",
    "readOnly": true,
    "payload": {
      "type": "object",
      "properties": {
        "state": {
          "type": "string"
        },
        "device": {
          "type": "string"
        }
      },
      "required": [],
      "additionalProperties": false
    }
  },
  {
    "name": "input.query",
    "ui": "Inputs / Actions and Devices",
    "description": "Run a bounded input inspection query.",
    "readOnly": true,
    "payload": {
      "type": "object",
      "properties": {
        "query": {
          "type": "string"
        },
        "args": {
          "type": "object"
        }
      },
      "required": [
        "query"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.export",
    "ui": "Inputs / Export JSON or Review / Export review CSV",
    "description": "Return the working input document or exact review CSV without mutating it. Defaults to JSON.",
    "readOnly": true,
    "payload": {
      "type": "object",
      "properties": {
        "format": {
          "type": "string",
          "enum": [
            "json",
            "review-csv"
          ]
        }
      },
      "required": [],
      "additionalProperties": false
    }
  },
  {
    "name": "input.mapping.set",
    "ui": "Inputs / Contexts / mapping proposal",
    "description": "Append or replace one mapping.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "context": {
          "type": "string"
        },
        "action": {
          "type": "string"
        },
        "key": {
          "type": "string"
        },
        "device": {
          "type": "string"
        },
        "index": {
          "type": "integer",
          "minimum": 0
        }
      },
      "required": [
        "context",
        "action",
        "key",
        "device"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.state.context.set",
    "ui": "Inputs / States / context activation",
    "description": "Set context priority or remove an active context.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "state": {
          "type": "string"
        },
        "context": {
          "type": "string"
        },
        "priority": {
          "type": "number"
        },
        "remove": {
          "type": "boolean"
        }
      },
      "required": [
        "state",
        "context",
        "priority"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.action.patch",
    "ui": "Inputs / Actions / metadata proposal",
    "description": "Patch supported action metadata with schema validation.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string"
        },
        "fields": {
          "type": "object"
        }
      },
      "required": [
        "action",
        "fields"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.screen.link",
    "ui": "Inputs / Screen links; Canvas / state drag",
    "description": "Link or unlink an input state.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "state": {
          "type": "string"
        },
        "role": {
          "enum": [
            "base",
            "overlay"
          ]
        },
        "remove": {
          "type": "boolean"
        }
      },
      "required": [
        "screen",
        "state"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.intent.set",
    "ui": "Inputs / Screen links / intent",
    "description": "Bind a semantic screen intent to an action.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "intent": {
          "type": "string"
        },
        "action": {
          "type": "string"
        }
      },
      "required": [
        "screen",
        "intent",
        "action"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.decision.set",
    "ui": "Inputs / Review and Proposals",
    "description": "Record a decision using actual transport origin. MCP cannot impersonate a human.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "subject": {
          "type": "string"
        },
        "topic": {
          "type": "string"
        },
        "value": {},
        "at": {
          "type": "string"
        }
      },
      "required": [
        "subject",
        "topic",
        "value"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "style.save",
    "ui": "Styles / Save style",
    "description": "Create or update a stable style; refresh all bound elements.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "style": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string"
            },
            "name": {
              "type": "string"
            },
            "fill": {
              "type": "string"
            },
            "ink": {
              "type": "string"
            },
            "fontSize": {
              "type": "number"
            },
            "radius": {
              "type": "number"
            },
            "spacing": {
              "type": "number"
            },
            "hover": {
              "type": "string"
            }
          },
          "required": [
            "id",
            "name",
            "fill",
            "ink",
            "fontSize",
            "radius",
            "spacing",
            "hover"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "style"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "style.apply",
    "ui": "Styles / Apply to selected elements",
    "description": "Bind a saved style to validated unlocked controls.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "screen": {
          "type": "string"
        },
        "controls": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "id",
        "screen",
        "controls"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "style.remove",
    "ui": "Styles / Delete style",
    "description": "Remove a reusable style, retain detached appearances.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "guidance.save",
    "ui": "Skills / Save reusable skill",
    "description": "Create or update project guidance with stable ID.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "skill": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string"
            },
            "title": {
              "type": "string"
            },
            "markdown": {
              "type": "string"
            },
            "resources": {
              "type": "object"
            }
          },
          "required": [
            "id",
            "title",
            "markdown"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "skill"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "guidance.apply",
    "ui": "Skills / Apply guidance",
    "description": "Attach an explicit saved guidance snapshot to a screen.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "screen": {
          "type": "string"
        }
      },
      "required": [
        "id",
        "screen"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "guidance.detach",
    "ui": "Skills / Detach screen guidance",
    "description": "Remove the attached snapshot.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        }
      },
      "required": [
        "screen"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "guidance.remove",
    "ui": "Skills / Delete guidance",
    "description": "Remove reusable guidance while preserving attached snapshots.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "preset.save",
    "ui": "Element Factory / Save reusable preset",
    "description": "Retain a validated leaf preset in the project.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "preset": {
          "type": "object"
        }
      },
      "required": [
        "preset"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "preset.remove",
    "ui": "Element Factory / Remove from project",
    "description": "Remove a project preset; placed elements remain unchanged.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "history.restore",
    "ui": "Edit / Undo and Redo",
    "description": "Restore a validated working model and editor metadata at the current revision. MCP reads a saved revision with turboui_inspect and supplies its snapshot; human decisions remain protected.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "working": {
          "type": "object"
        },
        "editor": {
          "type": "object"
        }
      },
      "required": [
        "working",
        "editor"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "layer.edit",
    "ui": "Canvas / Layers / Delete and Duplicate",
    "description": "Delete or duplicate selected layers, repairing focus/navigation references and preserving shared actions. Locked descendants refuse mutation.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "controls": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "operation": {
          "enum": [
            "delete",
            "duplicate"
          ]
        },
        "group": {
          "type": [
            "string",
            "null"
          ]
        }
      },
      "required": [
        "screen",
        "controls",
        "operation"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "layer.boxes.set",
    "ui": "Canvas / Move, resize, align and nudge",
    "description": "Set validated boxes for selected unlocked elements atomically, preserving tab-child movement.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "items": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string"
              },
              "box": {
                "type": "object"
              }
            },
            "required": [
              "id",
              "box"
            ],
            "additionalProperties": false
          },
          "minItems": 1,
          "maxItems": 200
        }
      },
      "required": [
        "screen",
        "items"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.entity.save",
    "ui": "Inputs / Contexts, States, Actions, Devices / Save record",
    "description": "Create or edit a stable record in the working input document; native metadata remains evidence.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "kind": {
          "enum": [
            "devices",
            "actions",
            "contexts",
            "states"
          ]
        },
        "value": {
          "type": "object"
        }
      },
      "required": [
        "kind",
        "value"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.entity.remove",
    "ui": "Inputs / Contexts, States, Actions, Devices / Delete record",
    "description": "Remove an unreferenced record. Refuse dangling mappings, links or review subjects.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "kind": {
          "enum": [
            "devices",
            "actions",
            "contexts",
            "states"
          ]
        },
        "id": {
          "type": "string"
        }
      },
      "required": [
        "kind",
        "id"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.mapping.remove",
    "ui": "Inputs / Contexts / Remove mapping",
    "description": "Remove one mapping by its current index; use expectedRevision to guard reordered mappings.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "context": {
          "type": "string"
        },
        "index": {
          "type": "integer",
          "minimum": 0
        }
      },
      "required": [
        "context",
        "index"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.intent.remove",
    "ui": "Inputs / Screen links / Unbind intent",
    "description": "Remove one authored intent binding.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "intent": {
          "type": "string"
        }
      },
      "required": [
        "screen",
        "intent"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "input.decision.remove",
    "ui": "Inputs / Review / Remove decision",
    "description": "Remove a decision with actual origin checks; assistants cannot remove human or imported decisions.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "subject": {
          "type": "string"
        },
        "topic": {
          "type": "string"
        },
        "origin": {
          "enum": [
            "human",
            "assistant",
            "import"
          ]
        }
      },
      "required": [
        "subject",
        "topic",
        "origin"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "model.batch",
    "ui": "Canvas / property forms and connections",
    "description": "Apply an atomic list of semantic edits; one validation, revision and Undo checkpoint. Each edit uses a listed model operation.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "edits": {
          "type": "array",
          "minItems": 1,
          "maxItems": 1000,
          "items": {
            "type": "object",
            "properties": {
              "type": {
                "type": "string"
              },
              "payload": {
                "type": "object"
              }
            },
            "required": [
              "type",
              "payload"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "edits"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "project.fields",
    "ui": "Canvas / viewport, theme; scene import / grid resources",
    "description": "Set supported project fields; IDs and baseline are immutable.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "fields": {
          "type": "object"
        },
        "remove": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "fields"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "project.order",
    "ui": "Canvas / screen/action/setting collection order",
    "description": "Reorder an existing collection using every stable ID exactly once.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "collection": {
          "enum": [
            "screens",
            "actions",
            "settings"
          ]
        },
        "ids": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "collection",
        "ids"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "screen.fields",
    "ui": "Canvas / Properties, focus/navigation, input binding, grid/backdrop",
    "description": "Patch screen fields excluding ID and controls. Native metadata remains evidence.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "fields": {
          "type": "object"
        },
        "remove": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "screen",
        "fields"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "controls.order",
    "ui": "Canvas / control collection order",
    "description": "Reorder direct controls using every stable ID exactly once.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "ids": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "screen",
        "ids"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "project.export",
    "ui": "Export / Project JSON, Scene JSON, Structured SVG reference, UMG mapping report",
    "description": "Return the same export used by UI. Does not save a project or write native assets.",
    "readOnly": true,
    "payload": {
      "type": "object",
      "properties": {
        "format": {
          "enum": [
            "project",
            "scene",
            "handoff",
            "svg"
          ]
        }
      },
      "required": [
        "format"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "play.simulate",
    "ui": "Canvas / Play / activate, Back, focus, values, tabs, context keys",
    "description": "Replay at most 200 intents or keyboard keys using the shared navigation model and input resolver. Returns state/trace; no physical device or native execution.",
    "readOnly": true,
    "payload": {
      "type": "object",
      "properties": {
        "path": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "device": {
          "type": "string"
        },
        "steps": {
          "type": "array",
          "maxItems": 200,
          "items": {
            "type": "object"
          }
        }
      },
      "required": [
        "steps"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "screen.upsert",
    "ui": "Canvas / add, duplicate, remove screen",
    "description": "Edit one stable screen record. Use model.batch for changes with linked records; the final model must remain valid.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "value": {
          "type": "object"
        }
      },
      "required": [
        "value"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "screen.remove",
    "ui": "Canvas / add, duplicate, remove screen",
    "description": "Edit one stable screen record. Use model.batch for changes with linked records; the final model must remain valid.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "action.upsert",
    "ui": "Canvas / route and input action editing",
    "description": "Edit one stable action record. Use model.batch for changes with linked records; the final model must remain valid.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "value": {
          "type": "object"
        }
      },
      "required": [
        "value"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "action.remove",
    "ui": "Canvas / route and input action editing",
    "description": "Edit one stable action record. Use model.batch for changes with linked records; the final model must remain valid.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "setting.upsert",
    "ui": "Canvas / setting and dropdown property editing",
    "description": "Edit one stable setting record. Use model.batch for changes with linked records; the final model must remain valid.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "value": {
          "type": "object"
        }
      },
      "required": [
        "value"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "setting.remove",
    "ui": "Canvas / setting and dropdown property editing",
    "description": "Edit one stable setting record. Use model.batch for changes with linked records; the final model must remain valid.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        }
      },
      "required": [
        "id"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "control.upsert",
    "ui": "Canvas / layers, appearance, animation, tabs, native mapping, Library Apply",
    "description": "Edit one stable control record. Use model.batch for changes with linked records; the final model must remain valid.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "value": {
          "type": "object"
        }
      },
      "required": [
        "screen",
        "value"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "control.remove",
    "ui": "Canvas / layers, appearance, animation, tabs, native mapping, Library Apply",
    "description": "Edit one stable control record. Use model.batch for changes with linked records; the final model must remain valid.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string"
        },
        "id": {
          "type": "string"
        }
      },
      "required": [
        "screen",
        "id"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "scene.import.preview",
    "ui": "Project / Import scene / review",
    "description": "Preview scene changes and unsupported data without mutation. Provide exactly one scene object or svg text; structured SVG is parsed as data and unsupported/executable constructs are refused.",
    "readOnly": true,
    "payload": {
      "type": "object",
      "properties": {
        "scene": {
          "type": "object"
        },
        "svg": {
          "type": "string",
          "maxLength": 1048576
        }
      },
      "required": [],
      "additionalProperties": false
    }
  },
  {
    "name": "scene.import.apply",
    "ui": "Project / Import scene / review",
    "description": "Apply chosen reviewed scene changes through shared validation and revision history. Provide exactly one scene object or svg text; structured SVG is parsed as data and unsupported/executable constructs are refused.",
    "readOnly": false,
    "payload": {
      "type": "object",
      "properties": {
        "scene": {
          "type": "object"
        },
        "screens": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "uniqueItems": true
        },
        "includeGrids": {
          "type": "boolean"
        },
        "svg": {
          "type": "string",
          "maxLength": 1048576
        }
      },
      "required": [
        "screens"
      ],
      "additionalProperties": false
    }
  }
];
