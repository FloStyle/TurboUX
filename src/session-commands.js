// Named live UI actions. Separate view revisions; no arbitrary selectors or scripts.
export const sessionCommandCatalog = [
  {
    "name": "workspace.open",
    "ui": "Primary workspace navigation / Help Documentation",
    "payload": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "enum": [
            "Canvas",
            "Element Factory",
            "Styles",
            "Skills",
            "Inputs",
            "Library",
            "Documentation"
          ]
        }
      },
      "required": [
        "name"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "workspace.subview",
    "ui": "Inputs and Library local tabs / current Inputs device filter (device ID or all) and named disclosures from session inspection / Documentation topic ID (returns packaged text)",
    "payload": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "maxLength": 200
        },
        "device":{"type":"string","maxLength":200},
        "disclosures":{"type":"array","maxItems":100,"items":{"type":"object","properties":{"id":{"type":"string","maxLength":22000},"expanded":{"type":"boolean"}},"required":["id","expanded"],"additionalProperties":false}}
      },
      "required": [
        "name"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "workspace.filter",
    "ui": "Project menu, Documentation, Screen, Factory, Inputs, asset-page and command search",
    "payload": {
      "type": "object",
      "properties": {
        "target": {
          "type": "string",
          "enum": [
            "projects",
            "documentation",
            "screens",
            "factory",
            "inputs",
            "assets",
            "commands"
          ]
        },
        "text": {
          "type": "string",
          "maxLength": 200
        }
      },
      "required": [
        "target",
        "text"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "canvas.mode",
    "ui": "Overview / Edit / Play / Restart",
    "payload": {
      "type": "object",
      "properties": {
        "mode": {
          "type": "string",
          "enum": [
            "overview",
            "edit",
            "play",
            "restart"
          ]
        }
      },
      "required": [
        "mode"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "canvas.panel",
    "ui": "Panels / Hide / Open / Help MCP / Shared Skill Library open, recover-draft, recover-revision (historicalRevision + inspected expectedRevision), or close; explicit discard/cancel for unsaved form",
    "payload": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "enum": [
            "screens",
            "properties",
            "inputs",
            "grid",
            "showcase",
            "skills",
            "mcp",
            "hide",
            "open"
          ]
        },
        "operation":{"type":"string","enum":["open","recover-draft","recover-revision","close"]},
        "decision":{"type":"string","enum":["discard","cancel"]},
        "historicalRevision":{"type":"number","minimum":1,"maximum":9007199254740991},
        "expectedRevision":{"type":"number","minimum":1,"maximum":9007199254740991},
        "section":{"type":"string","enum":["operations","commands","service"]},
        "command":{"type":"string","maxLength":200},
        "expanded":{"type":"boolean"}
      },
      "required": [
        "name"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "canvas.camera",
    "ui": "Canvas pan / zoom / Fit",
    "payload": {
      "type": "object",
      "properties": {
        "operation": {
          "type": "string",
          "enum": [
            "set",
            "fit-all",
            "fit-selection",
            "zoom-in",
            "zoom-out",
            "reset"
          ]
        },
        "view": {
          "type": "object",
          "properties": {
            "x": {
              "type": "number",
              "minimum": -100000,
              "maximum": 100000
            },
            "y": {
              "type": "number",
              "minimum": -100000,
              "maximum": 100000
            },
            "scale": {
              "type": "number",
              "minimum": 0.08,
              "maximum": 2.5
            }
          },
          "required": [
            "x",
            "y",
            "scale"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "operation"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "canvas.select",
    "ui": "Screen and layer selection",
    "payload": {
      "type": "object",
      "properties": {
        "screen": {
          "type": "string",
          "maxLength": 200
        },
        "controls": {
          "type": "array",
          "maxItems": 40,
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "screen"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "canvas.view",
    "ui": "Representation / links / cable preferences / input summaries / Edit Grid, Snap, Guides, Reference and grid units / screen groups and inspector disclosures / animation track preview",
    "payload": {
      "type": "object",
      "properties": {
        "lanes":{"type":"array","maxItems":100,"items":{"type":"object","properties":{"name":{"type":"string","maxLength":200},"expanded":{"type":"boolean"}},"required":["name","expanded"],"additionalProperties":false}},
        "disclosures":{"type":"array","maxItems":100,"items":{"type":"object","properties":{"id":{"type":"string","maxLength":200},"expanded":{"type":"boolean"}},"required":["id","expanded"],"additionalProperties":false}},
        "motionPreview":{"type":"object","properties":{"track":{"type":"number","minimum":0,"maximum":7}},"required":["track"],"additionalProperties":false},
        "representation": {
          "type": "string",
          "enum": [
            "reference",
            "wireframe",
            "styled"
          ]
        },
        "links": {
          "type": "string",
          "enum": [
            "selected",
            "all",
            "hidden"
          ]
        },
        "incoming": {
          "type": "boolean"
        },
        "outgoing": {
          "type": "boolean"
        },
        "bundle": {
          "type": "boolean"
        },
        "colors": {
          "type": "boolean"
        },
        "dots": {
          "type": "boolean"
        },
        "inputSummaries": {
          "type": "boolean"
        },
        "artboard": {
          "type":"object",
          "properties": {
            "grid":{"type":"boolean"},
            "snap":{"type":"boolean"},
            "guides":{"type":"boolean"},
            "reference":{"type":"boolean"},
            "gridUnits":{"type":"number","minimum":1,"maximum":128}
          },
          "additionalProperties":false
        }
      },
      "required": [],
      "additionalProperties": false
    }
  },
  {
    "name": "input.device",
    "ui": "Canvas input device menu",
    "payload": {
      "type": "object",
      "properties": {
        "device": {
          "type": "string",
          "enum": [
            "auto",
            "keyboard",
            "gamepad"
          ]
        }
      },
      "required": [
        "device"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "project.tab.select",
    "ui": "Project tab selection / Saved projects (source saved requires projectRevision) / Recover browser tabs (source recovery, id all)",
    "payload": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "maxLength": 200
        },
        "source": {"type":"string","enum":["open","saved","recovery"]},
        "projectRevision": {"type":"number","minimum":1,"maximum":1000000000}
      },
      "required": [
        "id"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "project.tab.close",
    "ui": "Project tab close / Save / Discard / Cancel / Discard browser recovery (source recovery, id all)",
    "payload": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "maxLength": 200
        },
        "source": {"type":"string","enum":["open","recovery"]},
        "decision": {
          "type": "string",
          "enum": [
            "save",
            "discard",
            "cancel"
          ]
        }
      },
      "required": [
        "id",
        "decision"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "library.offline.export",
    "ui": "Fonts/Icons / Export offline library",
    "payload": {
      "type": "object",
      "properties": {},
      "required": [],
      "additionalProperties": false
    }
  },
  {
    "name": "library.offline.import",
    "ui": "Fonts/Icons / Import library",
    "payload": {
      "type": "object",
      "properties": {
        "records": {
          "type": "array",
          "maxItems": 100,
          "items": {
            "type": "object"
          }
        }
      },
      "required": [
        "records"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "library.offline.remove",
    "ui": "Fonts/Icons / Remove browser record",
    "payload": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "maxLength": 200
        }
      },
      "required": [
        "id"
      ],
      "additionalProperties": false
    }
  }
];
export function validateSessionCommand(command){
 if(!command||Object.keys(command).some(k=>!['type','payload'].includes(k)))throw Error('Provide only action type and payload');const entry=sessionCommandCatalog.find(c=>c.name===command.type);if(!entry)throw Error('Unknown session action');
 function check(value,schema){if(schema.type==='object'){if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Object payload required');if(schema.properties){for(const key of schema.required??[])if(!Object.hasOwn(value,key))throw Error('Missing field: '+key);for(const [key,field]of Object.entries(value)){if(!schema.properties[key])throw Error('Unsupported field: '+key);check(field,schema.properties[key]);}}}else if(schema.type==='array'){if(!Array.isArray(value)||value.length>schema.maxItems)throw Error('Array exceeds bounds');for(const item of value)check(item,schema.items);}else if(typeof value!==schema.type)throw Error('Invalid field type');if(schema.enum&&!schema.enum.includes(value))throw Error('Unsupported field value');if(schema.type==='number'&&(!Number.isFinite(value)||value<schema.minimum||value>schema.maximum))throw Error('Numeric field exceeds bounds');if(schema.type==='string'&&value.length>schema.maxLength)throw Error('Text field exceeds bounds');}
 check(command.payload,entry.payload);return command;
}
