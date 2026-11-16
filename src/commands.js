// Generated from typed/commands.ts by tools/package-typed.mjs. Edit the typed source.
import { inputCommand } from './input-domain.js';
import { authoringCommand } from './authoring-domain.js';
import { editLayerSelection } from './layer-edit.js';
import { layerState } from './hierarchy.js';
import { applyModelEdit } from './model-edit.js';
import { readProjectCommand } from './project-read.js';
import { importScene, sceneInput } from './interchange.js';
import { validateAssetBindings } from './assets.js';
import { editShowcase } from './showcase.js';
import { editGrid } from './grid.js';
import { validateSelection } from './context.js';
import { allLayerControls } from './hierarchy.js';
import { editGroup } from './hierarchy.js';
import { parseSpec } from './spec.js';
import { appendBrick } from './registry.js';
import { arrangeFrames } from './layout.js';
export function executeProjectCommand(current, command) {
  if (!Number.isSafeInteger(current.revision) || current.revision < 0 || current.revision >= Number.MAX_SAFE_INTEGER) throw new Error("Invalid current revision.");
  if (!command || command.expectedRevision !== current.revision) throw new Error("Stale revision. Read the current project and retry the intended change.");
  if (!["human", "assistant", "import"].includes(command.origin)) throw new Error("Command origin must be human, assistant or import.");
  if (typeof command.summary !== "string" || !command.summary.trim() || command.summary.length > 200) throw new Error("Provide a concise change summary (1\u2013200 characters).");
  const copy = (value) => JSON.parse(JSON.stringify(value));
  let working = copy(current.working), editor = copy(current.editor);
  const payload = command.payload ?? {};
  if (["project.export", "play.simulate", "scene.import.preview"].includes(command.type)) return { ...current, result: readProjectCommand(current, command.type, payload), readOnly: true };
  let result = null;
  if (command.type === "scene.import.apply") {
    const imported = importScene(current, sceneInput(payload));
    if (!Array.isArray(payload.screens) || payload.screens.some((id) => !working.screens.some((s) => s.id === id))) throw Error("Choose existing screens from the reviewed import.");
    if (payload.includeGrids) working.grids = copy(imported.working.grids ?? []);
    for (const id of payload.screens) working.screens[working.screens.findIndex((s) => s.id === id)] = copy(imported.working.screens.find((s) => s.id === id));
    result = { screens: payload.screens, losses: imported.losses };
  } else if (["model.batch", "project.fields", "project.order", "screen.fields", "controls.order", "screen.upsert", "screen.remove", "action.upsert", "action.remove", "setting.upsert", "setting.remove", "control.upsert", "control.remove"].includes(command.type)) {
    applyModelEdit(working, command.type, payload);
  } else if (command.type.startsWith("input.")) {
    result = inputCommand(working, command.type, payload, command.origin);
    if (["input.resolve", "input.conflicts", "input.query", "input.export"].includes(command.type)) return { ...current, result, readOnly: true };
  } else if (/^(style|guidance|preset)\./.test(command.type)) {
    result = authoringCommand(working, command.type, payload);
  } else if (command.type === "history.restore") {
    working = copy(payload.working);
    editor = copy(payload.editor);
    if (!editor || Object.keys(editor).some((k) => !["positions", "space", "selection", "assets"].includes(k)) || !editor.positions || editor.space !== "frames-v1") throw Error("Invalid history editor metadata.");
    if (editor.assets) editor.assets = validateAssetBindings(editor.assets);
    for (const [id, p] of Object.entries(editor.positions)) if (!working.screens.some((s) => s.id === id) || !p || ![p.x, p.y].every((n) => Number.isFinite(n) && Math.abs(n) <= 1e5)) throw Error("Invalid restored frame position.");
  } else if (command.type === "layer.edit") {
    result = editLayerSelection(working, payload.screen, payload.controls, payload.operation, payload.group ?? null);
  } else if (command.type === "layer.boxes.set") {
    const screen = working.screens.find((s) => s.id === payload.screen);
    if (!screen || !Array.isArray(payload.items) || !payload.items.length || payload.items.length > 200) throw Error("Choose a screen and 1\u2013200 element boxes.");
    for (const item of payload.items) {
      const c = allLayerControls(screen).find((c2) => c2.id === item.id);
      if (!c || layerState(screen, c).locked) throw Error("Unknown or locked element.");
      if (c.type === "tabs" && c.box) {
        const dx = item.box.x - c.box.x, dy = item.box.y - c.box.y;
        for (const child of c.tabs.flatMap((t) => t.controls)) if (child.box && !payload.items.some((i) => i.id === child.id) && !layerState(screen, child).locked) {
          child.box.x = Math.max(0, child.box.x + dx);
          child.box.y = Math.max(0, child.box.y + dy);
        }
      }
      c.box = copy(item.box);
    }
  } else if (command.type === "assets.bind") {
    editor.assets = validateAssetBindings(payload.bindings);
  } else if (command.type === "scene.edit") {
    editShowcase(working, payload);
  } else if (command.type === "grid.edit") {
    editGrid(working, payload);
  } else if (command.type === "selection.set") {
    editor.selection = validateSelection(working, payload);
  } else if (command.type === "group.edit") {
    editGroup(working, payload);
  } else if (command.type === "elements.append") {
    const screen = working.screens.find((item) => item.id === payload.screen);
    if (!screen || !Array.isArray(payload.controls) || !payload.controls.length || payload.controls.length > 20) throw new Error("Choose a screen and propose 1\u201320 controls.");
    for (const control of payload.controls) {
      if (control.type === "tabs") throw new Error("Builder currently accepts leaf components only.");
      screen.controls.push(copy(control));
      if (["button", "card", "toggle", "slider"].includes(control.type)) screen.initialFocus ??= control.id;
    }
    screen.evidence = { status: "proposed", method: "source-review", note: "Accepted agent-proposed editable elements; native behavior unverified." };
  } else if (command.type === "project.replace") {
    working = copy(payload.working);
  } else if (command.type === "screen.patch") {
    const screen = working.screens.find((item) => item.id === payload.screen);
    if (!screen) throw new Error("Unknown screen: " + payload.screen);
    for (const [key, value] of Object.entries(payload.fields ?? {})) {
      if (!["title", "description", "lane"].includes(key)) throw new Error("Unsupported screen field: " + key);
      screen[key] = value;
    }
    screen.evidence = { status: "proposed", method: "source-review", note: "Authored screen properties; native implementation unverified." };
  } else if (command.type === "component.add") {
    result = appendBrick(working, payload.screen, payload.component, payload.label, payload.tab, payload.preset);
    if (payload.box) allLayerControls(working.screens.find((item) => item.id === payload.screen)).find((item) => item.id === result).box = copy(payload.box);
  } else if (command.type === "frames.arrange") {
    editor.positions = arrangeFrames(working);
  } else if (command.type === "frames.move") {
    for (const [id, point] of Object.entries(payload.positions ?? {})) {
      if (!working.screens.some((screen) => screen.id === id) || !point || ![point.x, point.y].every((value) => Number.isFinite(value) && Math.abs(value) <= 1e5)) throw new Error("Invalid frame position: " + id);
      editor.positions[id] = { x: point.x, y: point.y };
    }
  } else if (command.type === "frame.move") {
    if (!working.screens.some((item) => item.id === payload.screen)) throw new Error("Unknown frame: " + payload.screen);
    if (![payload.x, payload.y].every((value) => Number.isFinite(value) && Math.abs(value) <= 1e5)) throw new Error("Frame coordinates must be finite and within \xB1100000.");
    editor.positions[payload.screen] = { x: payload.x, y: payload.y };
  } else throw new Error("Unsupported command: " + command.type);
  if (command.origin !== "human") {
    const previous = (current.working.inputs?.decisions ?? []).filter((d) => d.origin === "human");
    const next = (working.inputs?.decisions ?? []).filter((d) => d.origin === "human");
    if (command.type !== "input.import" && JSON.stringify(previous) !== JSON.stringify(next)) throw Error("Only human commands may create or change human decisions.");
  }
  parseSpec(JSON.stringify(working));
  if (editor.selection) {
    const screen = working.screens.find((s) => s.id === editor.selection.screen);
    if (!screen) delete editor.selection;
    else editor.selection = validateSelection(working, { screen: screen.id, controls: editor.selection.controls.filter((id) => allLayerControls(screen).some((c) => c.id === id)) });
  }
  const defaults = working.screens.some((screen) => !Object.hasOwn(editor.positions, screen.id)) ? arrangeFrames(working) : {};
  for (const screen of working.screens) if (!Object.hasOwn(editor.positions, screen.id)) {
    const point = { ...defaults[screen.id] };
    while (Object.values(editor.positions).some((other) => Math.abs(other.x - point.x) < 520 && Math.abs(other.y - point.y) < 330)) point.y += 360;
    editor.positions[screen.id] = point;
  }
  for (const id of Object.keys(editor.positions)) if (!working.screens.some((screen) => screen.id === id)) delete editor.positions[id];
  return {
    working,
    editor,
    revision: current.revision + 1,
    result,
    change: { revision: current.revision + 1, origin: command.origin, type: command.type, summary: command.summary }
  };
}

