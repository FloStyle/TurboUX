// Design data of a live project (live-contract.md 9.1 to 9.9): tokens, components, game bindings, lint
// decisions, screen specs, concepts and intake pages. Read views and revision-checked writes. The
// files are derived by tux commands (tokens, components, the Unreal index) or authored through
// these routes. Every write goes through mutate() of live.js: revision check, atomic write, one
// journal line. Uploaded bytes are untrusted: the service checks them and chooses every file name.
import { promises as fs, existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { LiveError, readJson, revisionOf, writeAtomic, textField, safeName, itemName, under } from './live-files.js';

export const MAX_IMAGE = 16 * 1024 * 1024;
export const MAX_PAGE = 16 * 1024 * 1024;
export const MAX_CONCEPT_BODY = 2 * 1024 * 1024;
const TOKEN_NAME = /^[a-z][a-z0-9._-]{0,79}$/;
const ELEMENT_ID = /^[A-Za-z0-9_.:\-[\]*]{1,200}$/;
const CONTROL = /[\x00-\x1f\x7f]/;
const DECISIONS = ['exception', 'fix', 'wontfix'];
const VERDICTS = ['REUSE', 'EXTEND', 'NEW'];
const CONCEPT_STATUS = ['open', 'applied', 'dropped'];
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
function onlyKeys(obj, keys, name) { for (const k of Object.keys(obj)) if (!keys.includes(k)) throw new LiveError(`${name}.${k} is not allowed (${keys.join(', ')})`); }
function list(v, name, max) { if (v === undefined || v === null) return []; if (!Array.isArray(v) || v.length > max) throw new LiveError(`${name} must be a list of up to ${max} entries`); return v; }
function key(value, name, max = 300) { const t = textField(value, name, max, { required: true }); if (CONTROL.test(t)) throw new LiveError(`${name} has a control character`); return t; }
async function dirs(dir) { try { return (await fs.readdir(dir, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort(); } catch { return []; } }

// Image type from the first bytes. The Content-Type of the request must agree with it.
export function imageType(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG)) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  return null;
}

export function createDesign({ project, flowData, idMaps, mutate, unreal, lintDoc }) {
  const files = p => ({
    tokens: path.join(p.dir, 'tokens', 'tokens.json'),
    components: path.join(p.dir, 'components', 'components.json'),
    bindings: path.join(p.dir, 'bindings', 'unreal.json'),
    decisions: path.join(p.dir, p.rules || 'rules', 'decisions.json'),
    tracker: path.join(p.dir, 'tracker', 'status.json'),
  });
  const screenIds = p => new Set(flowData(p).flow.screens.map(s => s.id));
  const flowScreen = (p, value, name = 'screen') => { const s = safeName(value, name); if (!screenIds(p).has(s)) throw new LiveError(`${name} is not in flow.json`); return s; };

  // ---------- tokens (9.1) ----------
  async function tokensView(id) {
    const p = project(id);
    const doc = await readJson(files(p).tokens, null);
    if (!doc) return { version: 1, revision: 0, groups: {}, near: [], exists: false };
    return { ...doc, revision: revisionOf(doc), exists: true };
  }
  async function tokensWrite(id, body, actor) {
    const p = project(id);
    onlyKeys(body, ['expectedRevision', 'from', 'to', 'author'], 'body');
    const from = textField(body.from, 'from', 80, { required: true });
    const to = textField(body.to, 'to', 80, { required: true });
    if (!TOKEN_NAME.test(to)) throw new LiveError(`to must match ${TOKEN_NAME.source}`);
    if (!existsSync(files(p).tokens)) throw new LiveError('No token registry yet: run the tokens job first', 404);
    return mutate(p, 'tokens', { file: files(p).tokens, expectedRevision: body.expectedRevision, actor, op: 'tokens.rename', empty: () => ({ version: 1, groups: {}, near: [] }) }, doc => {
      const groups = isObj(doc.groups) ? doc.groups : {};
      let hit = null;
      for (const [g, items] of Object.entries(groups)) for (const t of Array.isArray(items) ? items : []) {
        if (t && t.name === to && from !== to) throw new LiveError(`token ${to} already exists in group ${g}`, 409);
        if (t && t.name === from) hit = { g, t };
      }
      if (!hit) throw new LiveError(`Unknown token ${from}`, 404);
      hit.t.name = to;
      for (const n of Array.isArray(doc.near) ? doc.near : []) for (const k of ['a', 'b']) if (n && n[k] === from) n[k] = to;
      return `${hit.g}: ${from} -> ${to}`;
    });
  }

  // ---------- components (9.2) ----------
  async function componentsView(id) {
    const p = project(id);
    const doc = await readJson(files(p).components, null);
    if (!doc) return { version: 1, revision: 0, components: [], exists: false };
    const components = (Array.isArray(doc.components) ? doc.components : []).map(c => ({ ...c, templateUrl: c && c.template && typeof c.id === 'string' && safeId(c.id) ? `/live/${p.id}/template/${c.id}.html` : null }));
    return { ...doc, components, revision: revisionOf(doc), exists: true };
  }
  const safeId = v => { try { safeName(v, 'id'); return true; } catch { return false; } };

  // ---------- bindings (9.4) ----------
  const bindingsEmpty = () => ({ format: 'turboux-bindings', version: 1, adapter: 'unreal', screens: {}, elements: {}, assets: {} });
  async function bindingsView(id) {
    const p = project(id);
    const doc = (await readJson(files(p).bindings, null)) || bindingsEmpty();
    const status = await readJson(files(p).tracker, null);
    const r = await unreal.resolve(p, { bindings: doc, tracker: status || {} });
    // resolved.<scope>.<key>.<field> = { status, path, ... }: one result per named field. A widget
    // name inside a Widget Blueprint ("inner") is not a file: it has no result. The worst status of
    // each entry is in entryStatus.
    const flat = part => Object.fromEntries(Object.entries(part).map(([k, e]) => [k, Object.fromEntries(Object.entries(e.fields).filter(([, x]) => x.status !== 'inner'))]));
    const entryStatus = part => Object.fromEntries(Object.entries(part).map(([k, e]) => [k, e.status]));
    const nativeMissing = Object.entries(r.native).flatMap(([s, list]) => list.filter(x => x.status !== 'found' && x.status !== 'no-index').map(x => ({ scope: 'native', key: s, field: 'native', name: String(x.name), status: x.status })));
    const resolved = { screens: flat(r.screens), elements: flat(r.elements), assets: flat(r.assets), native: r.native, missing: nativeMissing };
    const missing = new Map(); // screen -> Set of names
    const miss = (screen, x) => { if (x && x.status === 'missing') { if (!missing.has(screen)) missing.set(screen, new Set()); missing.get(screen).add(String(x.name)); } };
    // Element -> screen, from the ID maps, for the coverage and the missing lists.
    const elementScreen = new Map();
    const idsByScreen = new Map();
    for (const m of idMaps(p)) for (const e of m.elements || []) if (e && e.id) { elementScreen.set(e.id, m.screen); if (!idsByScreen.has(m.screen)) idsByScreen.set(m.screen, new Set()); idsByScreen.get(m.screen).add(e.id); }
    const elements = isObj(doc.elements) ? doc.elements : {};
    for (const [s, e] of Object.entries(r.screens)) for (const x of Object.values(e.fields)) miss(s, x);
    for (const [k, e] of Object.entries(r.elements)) for (const x of Object.values(e.fields)) miss(elementScreen.get(k) || '*', x);
    for (const e of Object.values(r.assets)) for (const x of Object.values(e.fields)) miss('*', x);
    for (const [s, list] of Object.entries(r.native)) for (const x of list) miss(s, x);
    const coverage = {};
    for (const s of flowData(p).flow.screens) {
      const ids = idsByScreen.get(s.id) || new Set();
      coverage[s.id] = { ids: ids.size, bound: [...ids].filter(x => isObj(elements[x])).length, screen: !!(isObj(doc.screens) && doc.screens[s.id]), missing: [...(missing.get(s.id) || [])].sort() };
    }
    return { ...doc, revision: revisionOf(doc), index: r.index ? { present: true, ...r.index } : { present: false }, resolved, entryStatus: { screens: entryStatus(r.screens), elements: entryStatus(r.elements), assets: entryStatus(r.assets) }, resolvedSummary: { bindings: r.summary, native: r.nativeSummary }, coverage, unassigned: { missing: [...(missing.get('*') || [])].sort() } };
  }

  function bindingEntry(v, name, fields) {
    if (v === null) return null;
    if (!isObj(v)) throw new LiveError(`${name} must be an object or null`);
    onlyKeys(v, Object.keys(fields), name);
    const out = {};
    for (const [f, max] of Object.entries(fields)) {
      if (v[f] === undefined || v[f] === null) continue;
      if (f === 'verdict') { if (!VERDICTS.includes(v[f])) throw new LiveError(`${name}.verdict must be one of ${VERDICTS.join(', ')} or null`); out[f] = v[f]; continue; }
      out[f] = key(v[f], `${name}.${f}`, max);
    }
    return out;
  }
  async function bindingsWrite(id, body, actor) {
    const p = project(id);
    onlyKeys(body, ['expectedRevision', 'screens', 'elements', 'assets', 'author'], 'body');
    const patch = { screens: {}, elements: {}, assets: {} };
    let n = 0;
    const screens = screenIds(p);
    for (const part of ['screens', 'elements', 'assets']) {
      const v = body[part];
      if (v === undefined) continue;
      if (!isObj(v) || Object.keys(v).length > 500) throw new LiveError(`${part} must be an object of up to 500 entries`);
      for (const [k, e] of Object.entries(v)) {
        if (part === 'screens') { safeName(k, 'screens key'); if (!screens.has(k)) throw new LiveError(`screens.${k} is not a screen of flow.json`); patch.screens[k] = bindingEntry(e, `screens.${k}`, { widget: 300, class: 200, definition: 300, note: 2000 }); }
        if (part === 'elements') { if (!ELEMENT_ID.test(k)) throw new LiveError(`elements key ${JSON.stringify(k).slice(0, 80)} is not an element ID`); patch.elements[k] = bindingEntry(e, `elements.${k}`, { widget: 200, class: 200, asset: 300, verdict: 0, note: 2000 }); }
        if (part === 'assets') { key(k, 'assets key'); patch.assets[k] = bindingEntry(e, `assets.${k}`, { asset: 300, note: 2000 }); }
        n++;
      }
    }
    if (!n) throw new LiveError('nothing to do: give screens, elements or assets');
    return mutate(p, 'bindings', { file: files(p).bindings, expectedRevision: body.expectedRevision, actor, op: 'bindings.update', empty: bindingsEmpty }, doc => {
      const changed = [];
      for (const part of ['screens', 'elements', 'assets']) {
        doc[part] = isObj(doc[part]) ? doc[part] : {};
        for (const [k, v] of Object.entries(patch[part])) { if (v === null) delete doc[part][k]; else doc[part][k] = v; changed.push(`${part}.${k}${v === null ? ' removed' : ''}`); }
      }
      const total = Object.keys(doc.elements).length + Object.keys(doc.screens).length + Object.keys(doc.assets).length;
      if (total > 20000) throw new LiveError('Binding limit reached (20000)');
      return changed.join(', ').slice(0, 1000);
    });
  }

  // ---------- decisions (9.6) ----------
  async function decisionsView(id) {
    const p = project(id);
    const doc = await readJson(files(p).decisions, null);
    return doc ? { ...doc, decisions: isObj(doc.decisions) ? doc.decisions : {}, revision: revisionOf(doc) } : { version: 1, revision: 0, decisions: {} };
  }
  async function decisionsWrite(id, body, actor) {
    const p = project(id);
    onlyKeys(body, ['expectedRevision', 'set', 'remove', 'author'], 'body');
    // remove: [key] is the same as set: { key: null }.
    const removeList = list(body.remove, 'remove', 500);
    if (body.set !== undefined && !isObj(body.set)) throw new LiveError('set must be an object');
    const entries = { ...(body.set || {}) };
    for (const k of removeList) entries[key(k, 'remove key')] = null;
    if (!Object.keys(entries).length || Object.keys(entries).length > 500) throw new LiveError('give 1 to 500 decisions in set or remove');
    const set = {};
    for (const [k, v] of Object.entries(entries)) {
      key(k, 'decision key');
      if (v === null) { set[k] = null; continue; }
      if (!isObj(v)) throw new LiveError(`set.${k} must be an object or null`);
      onlyKeys(v, ['decision', 'owner', 'reason'], 'set entry');
      if (!DECISIONS.includes(v.decision)) throw new LiveError(`decision must be one of ${DECISIONS.join(', ')}`);
      set[k] = { decision: v.decision, owner: textField(v.owner, 'owner', 80, { fallback: actor }), reason: textField(v.reason, 'reason', 2000, { fallback: '' }), date: new Date().toISOString() };
    }
    return mutate(p, 'decisions', { file: files(p).decisions, expectedRevision: body.expectedRevision, actor, op: 'decisions.set', empty: () => ({ version: 1, decisions: {} }) }, doc => {
      doc.decisions = isObj(doc.decisions) ? doc.decisions : {};
      for (const [k, v] of Object.entries(set)) { if (v === null) delete doc.decisions[k]; else doc.decisions[k] = v; }
      if (Object.keys(doc.decisions).length > 10000) throw new LiveError('Decision limit reached (10000)');
      return Object.entries(set).map(([k, v]) => `${k}: ${v ? v.decision : 'removed'}`).join(', ').slice(0, 1000);
    });
  }

  // ---------- screen spec (9.5) ----------
  // Screens visible in a state: idScreens of its golden geometry (the rule of tux freeze). The parsed
  // list is kept until the file changes.
  const visible = new Map(); // file -> { mtime, screens }
  function visibleIn(p, state) {
    const f = path.join(p.dir, 'golden', state + '.geom.json');
    let st; try { st = statSync(f); } catch { return []; }
    const hit = visible.get(f);
    if (hit && hit.mtime === st.mtimeMs) return hit.screens;
    let screens = [];
    try { const g = JSON.parse(readFileSync(f, 'utf8')); screens = Array.isArray(g.idScreens) ? g.idScreens.filter(x => typeof x === 'string') : []; } catch { /* a broken file shows nothing */ }
    visible.set(f, { mtime: st.mtimeMs, screens });
    return screens;
  }
  const specFile = (p, screen) => under(path.join(p.dir, 'screens'), screen, 'screen.json');
  const specEmpty = screen => ({ version: 1, screen, data: [], intents: [], focus: { onOpen: null, afterBack: null, note: '' }, dependencies: [], reviewer: null });
  async function specView(id, screen) {
    const p = project(id);
    flowScreen(p, screen);
    const doc = await readJson(specFile(p, screen), null);
    return doc ? { ...doc, revision: revisionOf(doc), exists: true } : { ...specEmpty(screen), revision: 0, exists: false };
  }
  function specBody(spec, p, screen) {
    if (!isObj(spec)) throw new LiveError('spec must be an object');
    onlyKeys(spec, ['data', 'intents', 'focus', 'dependencies', 'reviewer'], 'spec');
    const states = new Set(flowData(p).screenStates.get(screen) || []);
    const allStates = new Set(flowData(p).states.map(s => s.id));
    // freeze measures the intents over every state in which the screen is visible (golden geometry
    // idScreens), not only the states that flow.json gives to the screen: a shared prompt bar or a
    // popup over the screen. Such a state is valid here too.
    const stateOk = s => states.has(s) || (allStates.has(s) && visibleIn(p, s).includes(screen));
    const t = (v, n, max) => textField(v, n, max, { fallback: '' });
    const out = {};
    out.data = list(spec.data, 'spec.data', 200).map((d, i) => {
      if (!isObj(d)) throw new LiveError(`spec.data[${i}] must be an object`);
      onlyKeys(d, ['field', 'type', 'owner', 'read', 'event', 'note'], `spec.data[${i}]`);
      return { field: key(d.field, `spec.data[${i}].field`, 120), type: t(d.type, 'type', 60), owner: t(d.owner, 'owner', 80), read: t(d.read, 'read', 300), event: t(d.event, 'event', 300), note: t(d.note, 'note', 2000) };
    });
    const seen = new Set();
    out.intents = list(spec.intents, 'spec.intents', 200).map((x, i) => {
      if (!isObj(x)) throw new LiveError(`spec.intents[${i}] must be an object`);
      onlyKeys(x, ['id', 'label', 'pad', 'key', 'states', 'source'], `spec.intents[${i}]`);
      const iid = safeName(x.id, `spec.intents[${i}].id`);
      if (seen.has(iid)) throw new LiveError(`spec.intents: duplicate id ${iid}`); seen.add(iid);
      const st = list(x.states, `spec.intents[${i}].states`, 200).map(s => { safeName(s, 'state'); if (!stateOk(s)) throw new LiveError(`spec.intents[${i}].states: ${s} is not a state in which ${screen} is visible`); return s; });
      const source = x.source === undefined ? 'authored' : x.source;
      if (!['measured', 'authored'].includes(source)) throw new LiveError('intent source must be measured or authored');
      return { id: iid, label: t(x.label, 'label', 120), pad: t(x.pad, 'pad', 40), key: t(x.key, 'key', 40), states: st, source };
    });
    const f = spec.focus === undefined || spec.focus === null ? {} : spec.focus;
    if (!isObj(f)) throw new LiveError('spec.focus must be an object');
    onlyKeys(f, ['onOpen', 'afterBack', 'note'], 'spec.focus');
    out.focus = { onOpen: textField(f.onOpen, 'focus.onOpen', 200, { fallback: null }), afterBack: textField(f.afterBack, 'focus.afterBack', 200, { fallback: null }), note: t(f.note, 'focus.note', 2000) };
    out.dependencies = list(spec.dependencies, 'spec.dependencies', 100).map((d, i) => key(d, `spec.dependencies[${i}]`, 200));
    out.reviewer = textField(spec.reviewer, 'spec.reviewer', 80, { fallback: null });
    return out;
  }
  async function specWrite(id, screen, body, actor) {
    const p = project(id);
    flowScreen(p, screen);
    onlyKeys(body, ['expectedRevision', 'spec', 'screen', 'author'], 'body');
    const spec = specBody(body.spec, p, screen);
    return mutate(p, 'spec', { file: specFile(p, screen), expectedRevision: body.expectedRevision, actor, op: 'spec.save', empty: () => specEmpty(screen) }, doc => {
      for (const k of Object.keys(doc)) if (!['version', 'screen'].includes(k)) delete doc[k];
      Object.assign(doc, { version: 1, screen }, spec);
      return `${screen}: ${spec.data.length} data, ${spec.intents.length} intents`;
    });
  }

  // ---------- concepts (9.8) ----------
  const conceptDir = (p, screen, cid) => under(path.join(p.dir, 'concepts'), screen, cid);
  function conceptOut(p, doc) {
    const base = `/live/${p.id}/concept/${doc.screen}/${doc.id}/`;
    return { ...doc, revision: revisionOf(doc), imageUrl: doc.image ? base + doc.image : null, layersUrl: doc.layers ? base + doc.layers : null };
  }
  async function conceptsView(id, screen) {
    const p = project(id);
    if (screen !== undefined) flowScreen(p, screen);
    const root = path.join(p.dir, 'concepts'), out = [];
    for (const s of screen ? [screen] : await dirs(root)) {
      if (!safeId(s)) continue;
      for (const c of await dirs(path.join(root, s))) {
        const doc = await readJson(path.join(root, s, c, 'concept.json'), null);
        if (doc && doc.id === c && doc.screen === s) out.push(conceptOut(p, doc));
      }
    }
    out.sort((a, b) => (a.screen + (a.date || '') < b.screen + (b.date || '') ? -1 : 1));
    return { revision: out.reduce((a, c) => a + c.revision, 0), concepts: out };
  }
  function layersDoc(v) {
    if (!isObj(v) || v.format !== 'turboui-scene' || !Array.isArray(v.nodes)) throw new LiveError('layers must be a scene document (format "turboui-scene", nodes: [])');
    let count = 0;
    const walk = (nodes, depth) => { if (!Array.isArray(nodes) || depth > 40) throw new LiveError('layers: bad node tree'); for (const n of nodes) { if (!isObj(n) || ++count > 5000) throw new LiveError('layers: a node is not an object, or more than 5000 nodes'); if (n.children !== undefined) walk(n.children, depth + 1); } };
    walk(v.nodes, 0);
    return v;
  }
  async function conceptsWrite(id, body, actor) {
    const p = project(id);
    onlyKeys(body, ['expectedRevision', 'screen', 'id', 'state', 'title', 'author', 'status', 'layers'], 'body');
    const screen = flowScreen(p, body.screen);
    const isNew = body.id === undefined;
    const cid = isNew ? 'c-' + randomUUID().slice(0, 8) : itemName(body.id, 'id');
    let state = null;
    if (body.state !== undefined && body.state !== null) { state = safeName(body.state, 'state'); if (!(flowData(p).screenStates.get(screen) || []).includes(state)) throw new LiveError(`state ${state} is not a state of ${screen}`); }
    if (body.status !== undefined && !CONCEPT_STATUS.includes(body.status)) throw new LiveError(`status must be one of ${CONCEPT_STATUS.join(', ')}`);
    const layers = body.layers === undefined ? undefined : body.layers === null ? null : layersDoc(body.layers);
    const dir = conceptDir(p, screen, cid);
    const r = await mutate(p, 'concepts', {
      file: path.join(dir, 'concept.json'), expectedRevision: isNew ? (body.expectedRevision ?? 0) : body.expectedRevision, actor, op: 'concept.save',
      empty: () => ({ version: 1, id: cid, screen, state: null, title: '', author: actor, date: new Date().toISOString(), image: null, layers: null, provenance: 'authored', status: 'open' }),
      side: async () => {
        if (layers) await writeAtomic(path.join(dir, 'layers.json'), JSON.stringify(layers));
        if (layers === null) await fs.rm(path.join(dir, 'layers.json'), { force: true });
      },
    }, doc => {
      if (body.title !== undefined || isNew) doc.title = textField(body.title, 'title', 200, { required: true });
      if (body.state !== undefined) doc.state = state;
      if (body.status !== undefined) doc.status = body.status;
      if (isNew) doc.author = textField(body.author, 'author', 80, { fallback: actor });
      if (layers !== undefined) doc.layers = layers ? 'layers.json' : null;
      return `${screen}/${cid}${isNew ? ' created' : ''}${body.status ? ' ' + body.status : ''}`;
    });
    return { ...r, id: cid, screen };
  }
  // Picture upload: bytes checked by their magic number, file name chosen here.
  async function conceptImage(id, screen, cid, buf, contentType, expectedRevision, actor) {
    const p = project(id);
    flowScreen(p, screen); itemName(cid, 'concept');
    const type = imageType(buf);
    const declared = String(contentType || '').split(';')[0].trim().toLowerCase();
    if (!type) throw new LiveError('The body is not a PNG or JPEG picture (magic bytes)', 415);
    if (declared !== (type === 'png' ? 'image/png' : 'image/jpeg')) throw new LiveError(`Content-Type must be ${type === 'png' ? 'image/png' : 'image/jpeg'} for these bytes`, 415);
    const dir = conceptDir(p, screen, cid);
    if (!existsSync(path.join(dir, 'concept.json'))) throw new LiveError('Unknown concept: POST /concepts first', 404);
    const name = 'image.' + type;
    return mutate(p, 'concepts', {
      file: path.join(dir, 'concept.json'), expectedRevision, check: expectedRevision !== undefined, actor, op: 'concept.image', empty: () => { throw new LiveError('Unknown concept', 404); },
      side: async () => { await writeAtomic(path.join(dir, name), buf); await fs.rm(path.join(dir, type === 'png' ? 'image.jpg' : 'image.png'), { force: true }); },
    }, doc => { doc.image = name; return `${screen}/${cid}: ${name} ${buf.length} bytes`; });
  }

  // ---------- intake (9.9) ----------
  const intakeDir = (p, name) => under(path.join(p.dir, 'intake'), name);
  async function intakeEntry(p, name) {
    const meta = await readJson(path.join(intakeDir(p, name), 'intake.json'), null);
    if (!meta) return null;
    const rep = path.join(intakeDir(p, name), 'report.json');
    const reports = ['report.json', 'report.md', 'spec.md'].filter(f => existsSync(path.join(intakeDir(p, name), f))).map(f => `/live/${p.id}/report/intake/${name}/${f}`);
    return { name, revision: revisionOf(meta), author: meta.author || null, date: meta.date || null, bytes: meta.bytes || 0, sha256: meta.sha256 || null, url: `/live/${p.id}/intake/${name}/`, reports, checked: existsSync(rep) };
  }
  async function intakeList(id) {
    const p = project(id), out = [];
    for (const n of await dirs(path.join(p.dir, 'intake'))) { if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(n)) continue; const e = await intakeEntry(p, n); if (e) out.push(e); }
    return { revision: out.reduce((a, e) => a + e.revision, 0), intake: out };
  }
  async function intakeView(id, name) {
    const p = project(id);
    itemName(name, 'name');
    const e = await intakeEntry(p, name);
    if (!e) throw new LiveError('Unknown intake page', 404);
    let report = null;
    try { const st = await fs.stat(path.join(intakeDir(p, name), 'report.json')); if (st.size <= 1024 * 1024) report = await readJson(path.join(intakeDir(p, name), 'report.json'), null); else report = { note: 'report.json is larger than 1 MiB: open it from reports' }; } catch { /* not checked yet */ }
    return { ...e, report };
  }
  async function intakeUpload(id, name, buf, expectedRevision, actor) {
    const p = project(id);
    itemName(name, 'name');
    if (!buf.length) throw new LiveError('The page is empty');
    const dir = intakeDir(p, name);
    const sha256 = createHash('sha256').update(buf).digest('hex');
    return mutate(p, 'intake', {
      file: path.join(dir, 'intake.json'), expectedRevision, check: expectedRevision !== undefined, actor, op: 'intake.upload', empty: () => ({ version: 1, name }),
      side: async () => { await writeAtomic(path.join(dir, 'page.html'), buf); },
    }, doc => { Object.assign(doc, { name, author: actor, date: new Date().toISOString(), bytes: buf.length, sha256 }); return `${name}: ${buf.length} bytes, sha256 ${sha256.slice(0, 12)}`; });
  }

  // ---------- summary facts ----------
  async function facts(p, findings) {
    const b = await bindingsView(p.id);
    const concepts = (await conceptsView(p.id)).concepts;
    const dec = await decisionsView(p.id);
    const tok = await readJson(files(p).tokens, null);
    const comp = await readJson(files(p).components, null);
    const intake = await intakeList(p.id);
    const keyScreen = new Map((findings || []).filter(f => f && f.key).map(f => [f.key, f.screen || null]));
    const decisionScreen = k => { const parts = k.split('|'); return parts.length === 2 && !keyScreen.has(k) ? parts[1] : keyScreen.get(k) || null; };
    const perScreen = new Map();
    for (const s of flowData(p).flow.screens) {
      const cs = concepts.filter(c => c.screen === s.id);
      perScreen.set(s.id, {
        bindings: b.coverage[s.id], concepts: { open: cs.filter(c => (c.status || 'open') === 'open').length, total: cs.length },
        spec: existsSync(specFile(p, s.id)), decisions: Object.keys(dec.decisions).filter(k => decisionScreen(k) === s.id).length,
      });
    }
    const groups = tok && isObj(tok.groups) ? tok.groups : null;
    const comps = comp && Array.isArray(comp.components) ? comp.components : null;
    return {
      perScreen,
      counts: {
        tokens: groups ? { total: Object.values(groups).reduce((a, g) => a + (Array.isArray(g) ? g.length : 0), 0), groups: Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, Array.isArray(g) ? g.length : 0])), near: Array.isArray(tok.near) ? tok.near.length : 0 } : null,
        components: comps ? { total: comps.length, mapped: comps.filter(c => c && c.status === 'mapped').length, candidate: comps.filter(c => c && c.status === 'candidate').length } : null,
        bindings: { index: b.index.present, screens: Object.keys(isObj(b.screens) ? b.screens : {}).length, elements: Object.keys(isObj(b.elements) ? b.elements : {}).length, missing: Object.values(b.coverage).reduce((a, c) => a + c.missing.length, 0) + b.unassigned.missing.length },
        decisions: Object.keys(dec.decisions).length,
        concepts: { open: concepts.filter(c => (c.status || 'open') === 'open').length, total: concepts.length },
        intake: intake.intake.length,
      },
    };
  }

  return { tokensView, tokensWrite, componentsView, bindingsView, bindingsWrite, decisionsView, decisionsWrite, specView, specWrite, conceptsView, conceptsWrite, conceptImage, intakeList, intakeView, intakeUpload, facts, files };
}
