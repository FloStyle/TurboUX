// Concept intake (live-contract.md 9.8): compare the layers of an artist or Figma concept (scene document
// format of src/interchange.js) with the measured elements of the screen, and turn the deltas into
// proposed override records. Pure functions except loadConcept and writeProposals.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { flattenScene, contractInstances, instanceId } from './scene.mjs';
import { recordId } from './overrides.mjs';
import { visibilityMap, asciiJson } from './geom-util.mjs';

const SAFE = /^[A-Za-z0-9._-]+$/;
const r2 = v => Math.round(v * 100) / 100;

export function iou(a, b) {
  const x = Math.max(a[0], b[0]), y = Math.max(a[1], b[1]);
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - x, h = Math.min(a[1] + a[3], b[1] + b[3]) - y;
  if (w <= 0 || h <= 0) return 0;
  const i = w * h;
  return i / (a[2] * a[3] + b[2] * b[3] - i);
}
const boxRect = b => [b.x, b.y, b.width, b.height];

// P/concepts/<screen>/<id>/concept.json and its layer file. Throws with a clear message.
export function loadConcept(projectDir, screen, id) {
  if (!SAFE.test(screen) || !SAFE.test(id)) throw new Error('screen and concept IDs are letters, digits, . _ -');
  const dir = join(projectDir, 'concepts', screen, id);
  const f = join(dir, 'concept.json');
  if (!existsSync(f)) throw new Error(`no concept ${f}`);
  const concept = JSON.parse(readFileSync(f, 'utf8'));
  let layers = null;
  if (concept.layers) {
    if (!/^[A-Za-z0-9._-]+\.json$/.test(concept.layers)) throw new Error('concept.layers must be a file name in the concept folder');
    const lf = join(dir, concept.layers);
    if (!existsSync(lf)) throw new Error(`layer file not found: ${lf}`);
    layers = JSON.parse(readFileSync(lf, 'utf8'));
  }
  return { dir, concept, layers };
}

// Visible element instances of a golden geometry file: [{ nid, id, n, rect, path }].
export function goldenInstances(geom) {
  const vis = visibilityMap(geom);
  const out = [];
  for (const e of geom.elements || []) {
    if (!e.id || !vis.get(e) || !e.rect) continue;
    const rep = /\[\*\]/.test(e.id);
    out.push({ nid: instanceId(e.id, e.idn ?? 0, rep), id: e.id, n: e.idn ?? 0, rect: e.rect, path: e.path });
  }
  return out;
}

// layers: flattened scene nodes; elements: instances. A layer with the ID of an instance matches it
// first (a concept made from an exported scene keeps the IDs); the rest match greedily by IoU.
export function diffConcept(layers, elements, { minIou = 0.3, tolerance = 0.5 } = {}) {
  const matched = [];
  const freeL = new Set(layers.map((_, i) => i)), freeE = new Set(elements.map((_, i) => i));
  const byNid = new Map(elements.map((e, i) => [e.nid, i]));
  const pair = (li, ei, by) => {
    const l = layers[li], e = elements[ei], lr = boxRect(l.box);
    const delta = lr.map((v, k) => r2(v - e.rect[k]));
    matched.push({ layer: { id: l.id, name: l.name, box: l.box }, element: { id: e.id, nid: e.nid, n: e.n, rect: e.rect, path: e.path || null },
      by, iou: r2(iou(lr, e.rect)), delta, changed: delta.some(d => Math.abs(d) > tolerance) });
    freeL.delete(li); freeE.delete(ei);
  };
  layers.forEach((l, li) => { const ei = byNid.get(l.id); if (ei !== undefined && freeE.has(ei)) pair(li, ei, 'id'); });
  const cands = [];
  for (const li of freeL) for (const ei of freeE) { const s = iou(boxRect(layers[li].box), elements[ei].rect); if (s >= minIou) cands.push([s, li, ei]); }
  cands.sort((a, b) => b[0] - a[0]);
  for (const [, li, ei] of cands) if (freeL.has(li) && freeE.has(ei)) pair(li, ei, 'overlap');
  return {
    matched,
    layersOnly: [...freeL].map(i => ({ id: layers[i].id, name: layers[i].name, box: layers[i].box })),
    elementsOnly: [...freeE].map(i => ({ id: elements[i].id, nid: elements[i].nid, rect: elements[i].rect })),
  };
}

// Elements of the screen in a state: from a golden geometry when given (it has paths), else the contract.
export function screenElements({ contract, geom, state }) {
  if (geom) return goldenInstances(geom);
  return contractInstances(contract, state).map(x => ({ nid: x.nid, id: x.id, n: x.n, rect: x.rect }));
}

// Override records with status "proposed" for the changed matches. A repeated element ID needs a path.
export function proposeRecords(diff, { screen, state, stateKey, conceptId, author = '', stage = 'body', date = new Date().toISOString() }) {
  const records = [], skipped = [];
  for (const m of diff.matched) {
    if (!m.changed) continue;
    const repeated = /\[\*\]/.test(m.element.id);
    const target = { id: m.element.id };
    if (repeated) {
      if (!m.element.path) { skipped.push({ id: m.element.nid, reason: 'repeated element ID with no path (give --golden)' }); continue; }
      target.path = `${stage} > ${m.element.path}`;
    }
    const [dx, dy, dw, dh] = m.delta;
    const css = {};
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) css.translate = `${dx}px ${dy}px`;
    if (Math.abs(dw) > 0.5) css.width = `${r2(m.layer.box.width)}px`;
    if (Math.abs(dh) > 0.5) css.height = `${r2(m.layer.box.height)}px`;
    records.push({
      id: recordId(target, state), op: 'set', target, screen, state: state || null, stateKey: state ? stateKey || null : null, css,
      note: `concept ${conceptId}: layer "${m.layer.name || m.layer.id}" (${m.by}, IoU ${m.iou})`,
      author, date, status: 'proposed', source: { concept: conceptId, layer: m.layer.id },
    });
  }
  return { records, skipped };
}

// Upsert the records into P/overrides.json (atomic write, revision + 1) and add a journal line.
export function writeProposals(projectDir, records, { actor = 'tux concept', summary = '' } = {}) {
  const f = join(projectDir, 'overrides.json');
  const doc = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : { version: 1, revision: 0, records: [] };
  if (!Array.isArray(doc.records)) throw new Error('overrides.json has no records list');
  const ids = new Set(records.map(r => r.id));
  const out = { version: doc.version || 1, revision: (Number.isInteger(doc.revision) ? doc.revision : 0) + 1, records: [...doc.records.filter(r => !ids.has(r.id)), ...records] };
  const tmp = f + '.tmp-' + process.pid;
  writeFileSync(tmp, asciiJson(out, 2) + '\n');
  renameSync(tmp, f);
  appendFileSync(join(projectDir, 'journal.jsonl'), JSON.stringify({ date: new Date().toISOString(), actor, op: 'overrides.propose', summary }) + '\n');
  return out;
}

export { flattenScene };
