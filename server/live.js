// Live project service: serves project folders (format v2) to the application and to MCP clients.
// Read routes merge the project files; write routes change the mutable files (comments, provenance,
// tracker status, overrides, and the design data of live-design.js) with a revision check, an atomic
// write and one journal line; jobs run the tux CLI. The routes and shapes are the contract of
// live-contract.md sections 4 and 9.13.
import { promises as fs, readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { loadProject } from '../tux/lib/project.mjs';
import { loadFlow, checkFlow, layoutFlow } from '../tux/lib/flow-data.mjs';
import { buildTracker, EVIDENCE, PROVENANCE } from '../tux/lib/tracker-data.mjs';
import { buildCanvasDoc } from '../tux/lib/canvas-doc.mjs';
import { readStates } from '../tux/commands/flow.mjs';
import { loadContracts, loadComments } from '../tux/commands/tracker.mjs';
import { LiveError, conflict, readJson, revisionOf, writeAtomic, withRevision, formatJson, ascii, appendJournal, createQueue, readBody, readRaw, textField, safeName, SAFE_NAME } from './live-files.js';
import { createJobs, projectPaths, JOB_TYPES } from './live-jobs.js';
import { createStatic } from './live-static.js';
import { createPulse } from './live-pulse.js';
import { createUnreal } from './live-unreal.js';
import { createDesign, MAX_IMAGE, MAX_PAGE, MAX_CONCEPT_BODY } from './live-design.js';
import { applyWrite, emptyOverrides, validateRecord, componentIds } from '../tux/lib/overrides.mjs';
import { contractToScene, validateScene } from '../tux/lib/scene.mjs';
import { orderIdMaps } from '../tux/lib/id-map.mjs';

const PROJECT_ID = /^[a-z][a-z0-9._-]{0,79}$/;
const KINDS = ['flow', 'states', 'ids', 'provenance', 'rules', 'tracker', 'feedback', 'overrides'];
const MAX_TEXT = 2000;
const MAX_BULK = 500;
// Read kinds of the design data (section 9.13). spec, concepts and intake take a sub-path.
const DESIGN_READS = ['tokens', 'components', 'bindings', 'decisions'];
// Optional routes that this server has (live-contract.md 9.13 and the integration pass). A client reads
// the list in GET projects or the summary, instead of guessing from a 404. A server with no list is
// an older server: the client keeps its fallback.
export const CAPABILITIES = ['pulse', 'presence', 'spec', 'components', 'concepts', 'scene', 'bindings', 'tokens', 'decisions', 'intake', 'unreal-index', 'sync-conflicts', 'source'];
const commentKey = c => c.uid || createHash('sha1').update([c.author, c.createdAt, c.text].join('|')).digest('hex').slice(0, 16);

// Files of a project that this service writes. Relative to the project folder; never from a request.
const FILES = { feedback: path.join('feedback', 'comments.json'), provenance: 'provenance.json', tracker: path.join('tracker', 'status.json'), overrides: 'overrides.json' };

export function createLive({ projects = [], toolDir, store = null }) {
  // Registry: project id -> folder. The manifest is read again on each request: the owner edits it.
  const dirs = new Map();
  for (const dir of projects) {
    const project = loadProject(dir);
    if (!PROJECT_ID.test(project.id) || project.id.includes('..')) throw new Error(`project id "${project.id}" in ${dir} does not match the store ID rule`);
    if (dirs.has(project.id)) throw new Error(`project id "${project.id}" is registered twice`);
    dirs.set(project.id, project.dir);
  }
  const queues = new Map();
  const queue = id => { if (!queues.has(id)) queues.set(id, createQueue()); return queues.get(id); };
  const jobs = createJobs({ toolDir });
  const statics = createStatic({ toolDir });
  const pulses = createPulse({ dirOf: id => dirs.get(id), jobs });
  const unreal = createUnreal();

  function project(id) {
    if (typeof id !== 'string' || !dirs.has(id)) throw new LiveError('Unknown live project', 404);
    return loadProject(dirs.get(id));
  }
  const fileOf = (p, kind) => path.join(p.dir, kind === 'provenance' ? (p.provenance || FILES.provenance) : FILES[kind]);

  // ---------- reads ----------
  function flowData(p) {
    const flow = loadFlow(p.dir);
    const states = readStates(p.dir);
    const checked = checkFlow(flow, states);
    if (checked.errors.length) throw new LiveError('flow.json: ' + checked.errors.join('; '), 500);
    return { flow, states, ...checked };
  }
  function idMaps(p) {
    const d = path.join(p.dir, p.ids || 'ids');
    if (!existsSync(d)) return [];
    const maps = readdirSync(d).filter(f => f.endsWith('.json')).sort().flatMap(f => { const v = JSON.parse(readFileSync(path.join(d, f), 'utf8')); return (Array.isArray(v) ? v : [v]).map(m => ({ file: f, ...m })); });
    // The order of the build and the capture (flow.json screenOrder): the first map that claims an element wins.
    let flow = null; try { flow = loadFlow(p.dir); } catch { /* flowData reports a broken flow */ }
    return orderIdMaps(maps, flow, m => ({ file: m.file, screen: m.screen || m.file.replace(/\.json$/, ''), shared: m.file.startsWith('_') }));
  }
  async function overridesDoc(p) {
    const doc = await readJson(fileOf(p, 'overrides'), null);
    return doc || emptyOverrides();
  }
  const overrideList = doc => (Array.isArray(doc.records) ? doc.records : Array.isArray(doc.overrides) ? doc.overrides : []);
  async function feedbackView(p) {
    const own = await readJson(fileOf(p, 'feedback'), null);
    const { comments, bad } = loadComments(p.dir);
    const ownKeys = new Set(((own && own.comments) || []).map(commentKey));
    return { format: 'turboux-feedback', version: 1, project: p.id, revision: revisionOf(own),
      comments: comments.map(c => { const { when, ...rest } = c; return { ...rest, id: commentKey(c), editable: ownKeys.has(commentKey(c)) }; }), skippedFiles: bad };
  }

  async function projectEntry(id) {
    const p = project(id);
    const { flow, states } = flowData(p);
    const fb = await feedbackView(p);
    const revs = await Promise.all(Object.keys(FILES).map(async k => revisionOf(await readJson(fileOf(p, k), null))));
    return { id: p.id, title: p.title, screens: flow.screens.length, states: states.length, ids: idMaps(p).reduce((a, m) => a + (m.elements || []).length, 0),
      comments: fb.comments.filter(c => c.status === 'open').length, revision: revs.reduce((a, b) => a + b, 0), capabilities: CAPABILITIES };
  }
  // The page that the project follows (project.json source): the Sync panel shows it.
  const sourceOf = p => { const s = p.source && typeof p.source === 'object' ? p.source : null; return s ? { path: typeof s.path === 'string' ? s.path : null, file: typeof s.file === 'string' ? s.file : null, sha256: typeof s.sha256 === 'string' ? s.sha256 : null, splitAt: typeof s.splitAt === 'string' ? s.splitAt : null } : null; };

  async function summary(id) {
    const p = project(id);
    const { flow, states, screenStates, warnings } = flowData(p);
    const paths = projectPaths(p.dir, p.id);
    const status = await readJson(fileOf(p, 'tracker'), null);
    const provenance = await readJson(fileOf(p, 'provenance'), null);
    const goldenIndex = await readJson(path.join(paths.golden, 'index.json'), null);
    const lint = await readJson(paths.lint, null);
    const ov = await overridesDoc(p);
    const fb = await feedbackView(p);
    const maps = idMaps(p);
    const stateKeys = new Map(((goldenIndex && goldenIndex.states) || []).filter(s => s.stateKey).map(s => [s.id, s.stateKey]));
    // No geometry measure here (it reads every golden geometry file): the tracker job does that.
    const t = buildTracker({ project: { id: p.id, title: p.title }, flow, states, screenStates, status, idMaps: maps, provenance, measures: new Map(),
      contracts: loadContracts(p.dir), lint, comments: fb.comments, goldenIndex, stateKeys });
    // A comment written by the live overlay names its screen: that wins over the guess of the tracker.
    const flowIds = new Set(flow.screens.map(s => s.id));
    const commentScreen = new Map(t.comments.map((c, i) => [i, fb.comments[i].screen && flowIds.has(fb.comments[i].screen) ? fb.comments[i].screen : c.screen]));
    const overrides = overrideList(ov);
    const title = new Map(states.map(s => [s.id, s.title || s.id]));
    const tracked = await readJson(path.join(paths.report, 'tracker.json'), null);
    const facts = await design.facts(p, lint && lint.findings);
    const screens = t.screens.map(s => {
      const cm = [...commentScreen].filter(([, sc]) => sc === s.id).map(([i]) => fb.comments[i]);
      return {
        id: s.id, title: s.title, group: s.group, pattern: s.pattern,
        states: (screenStates.get(s.id) || []).map(st => ({ id: st, title: title.get(st) || st })), defaultState: s.defaultState,
        evidence: s.evidence, game: s.game, owner: s.owner,
        comments: { open: cm.filter(c => c.status === 'open').length, total: cm.length },
        lint: s.lint ? { error: s.lint.error, warning: s.lint.warning, info: s.lint.info, fresh: s.lint.fresh } : null,
        contract: s.contract ? { revision: s.contract.revision, date: s.contract.date } : null,
        overrides: overrides.filter(o => o.screen === s.id && (o.status || 'pending') === 'pending').length,
        issues: { open: s.issues.filter(i => !['fixed', 'closed'].includes(i.state)).length, total: s.issues.length },
        golden: s.golden,
        ...(facts.perScreen.get(s.id) || {}),
      };
    });
    const T = t.totals;
    return {
      id: p.id, title: p.title, start: flow.start || null, groups: flow.groups || [], source: sourceOf(p), capabilities: CAPABILITIES,
      revision: (await Promise.all(Object.keys(FILES).map(async k => revisionOf(await readJson(fileOf(p, k), null))))).reduce((a, b) => a + b, 0),
      revisions: { feedback: fb.revision, provenance: revisionOf(provenance), tracker: revisionOf(status), overrides: revisionOf(ov) },
      counts: {
        screens: T.screens, states: T.states, statesMapped: T.statesMapped, ids: T.ids, contracts: T.contracts,
        comments: { open: fb.comments.filter(c => c.status === 'open').length, total: fb.comments.length },
        overrides: { pending: overrides.filter(o => (o.status || 'pending') === 'pending').length, total: overrides.length },
        issues: T.issues, evidence: T.evidence, game: T.game, provenanceRules: T.provenanceRules,
        lint: T.lint ? { error: T.lint.error, warning: T.lint.warning, info: T.lint.info, fresh: T.lint.fresh } : null,
        ...facts.counts,
      },
      golden: goldenIndex ? { date: goldenIndex.date || null, states: (goldenIndex.states || []).length, ok: (goldenIndex.states || []).filter(s => s.status === 'ok').length } : null,
      lint: lint ? { date: lint.date || null, findings: (lint.findings || []).length } : null,
      jobs: { running: jobs.running(p.id), last: await jobs.last(p) },
      // Provenance usage per screen needs the golden geometry: it comes from the last tracker job.
      review: tracked && Array.isArray(tracked.review) ? tracked.review.map(r => ({ key: (r.kind === 'element' ? 'element:' : 'asset:') + r.match, kind: r.kind, match: r.match, provenance: r.provenance, screens: r.screens })) : null,
      warnings: [...warnings, ...t.warnings].slice(0, 50),
      screens,
    };
  }

  async function canvas(id, { strict = false } = {}) {
    const p = project(id);
    const { flow, states } = flowData(p);
    const sum = await summary(id);
    const working = buildCanvasDoc({ project: p, flow, states, summary: sum }, { liveField: !strict, thumbs: await statics.thumbsExist(p) });
    const saved = store ? await store.read('projects', p.id) : null;
    const ids = new Set(working.screens.map(s => s.id));
    let positions = {};
    if (saved && saved.data.editor && saved.data.editor.positions) {
      for (const [k, v] of Object.entries(saved.data.editor.positions)) if (ids.has(k)) positions[k] = v;
    }
    // First open: use the compact seed of the canvas document, so the service, the MCP tools and
    // the frontend agree. The lane layout below stays as the fallback for a document with no seed.
    if (!Object.keys(positions).length && working.positions) {
      for (const [k, v] of Object.entries(working.positions)) if (ids.has(k)) positions[k] = { x: Math.round(v.x), y: Math.round(v.y) };
    }
    if (!Object.keys(positions).length) {
      const lay = layoutFlow(flow, { nodeW: 520, nodeH: 340, gapX: 140, gapY: 40, laneGap: 90, laneHead: 70 });
      for (const [k, n] of lay.nodes) if (ids.has(k)) positions[k] = { x: Math.round(n.x), y: Math.round(n.y) };
    }
    return { working, baseline: saved ? saved.data.baseline : working, editor: { ...(saved && saved.data.editor || {}), positions, space: 'frames-v1' }, revision: saved ? saved.revision : 0, saved: !!saved, warnings: working.warnings, bytes: working.bytes };
  }

  async function fileView(id, kind) {
    const p = project(id);
    if (kind === 'flow') return { ...flowData(p).flow, revision: 0 };
    if (kind === 'states') { const doc = await readJson(path.join(p.dir, p.states || 'states.json'), { states: [] }); return { ...(Array.isArray(doc) ? { states: doc } : doc), revision: revisionOf(doc) }; }
    if (kind === 'ids') return { maps: idMaps(p), revision: 0 };
    if (kind === 'rules') {
      const d = path.join(p.dir, p.rules || 'rules'), files = {};
      if (existsSync(d)) for (const f of readdirSync(d).filter(f => f.endsWith('.json')).sort()) files[f.slice(0, -5)] = JSON.parse(readFileSync(path.join(d, f), 'utf8'));
      return { files, revision: 0 };
    }
    if (kind === 'feedback') return feedbackView(p);
    if (kind === 'overrides') { const doc = await overridesDoc(p); return { ...doc, records: overrideList(doc), revision: revisionOf(doc) }; }
    const doc = await readJson(fileOf(p, kind), null);
    return doc ? { ...doc, revision: revisionOf(doc) } : { revision: 0 };
  }

  async function contracts(id, screen, rev, pack) {
    const p = project(id);
    const root = path.join(p.dir, 'screens');
    if (!screen) {
      const list = [];
      if (existsSync(root)) for (const sc of readdirSync(root).sort()) {
        if (!SAFE_NAME.test(sc) || !statSync(path.join(root, sc)).isDirectory()) continue;
        const revisions = readdirSync(path.join(root, sc)).map(n => /^rev-(\d+)$/.exec(n)).filter(Boolean).map(m => Number(m[1])).sort((a, b) => a - b);
        const latest = await readJson(path.join(root, sc, 'latest.json'), null);
        // A folder with only screen.json (the authored spec) has no contract yet.
        if (revisions.length || latest) list.push({ screen: sc, revisions, latest: latest ? { revision: latest.revision, date: latest.date || null } : null });
      }
      return { contracts: list };
    }
    safeName(screen, 'screen');
    let n = rev;
    if (n === undefined) { const latest = await readJson(path.join(root, screen, 'latest.json'), null); if (!latest) throw new LiveError('No contract for this screen', 404); n = latest.revision; }
    if (!Number.isInteger(n) || n < 1) throw new LiveError('Bad revision');
    const dir = path.join(root, screen, 'rev-' + n);
    if (pack) { try { return { text: await fs.readFile(path.join(dir, 'pack.md'), 'utf8') }; } catch { throw new LiveError('No pack for this revision', 404); } }
    const doc = await readJson(path.join(dir, 'contract.json'), null);
    if (!doc) throw new LiveError('No contract for this revision', 404);
    return doc;
  }

  // Scene document (src/interchange.js format) of the latest contract of a screen, or of one revision.
  async function scene(id, screen, { rev, state } = {}) {
    const p = project(id);
    safeName(screen, 'screen');
    const f = flowData(p).flow.screens.find(s => s.id === screen);
    if (!f) throw new LiveError('screen is not in flow.json', 404);
    let contract;
    try { contract = await contracts(id, screen, rev); }
    catch (e) { if (e.status === 404) throw new LiveError(`No contract for ${screen}: freeze the screen first (Contracts panel or the freeze job)`, 404); throw e; }
    if (state !== undefined && state !== null) safeName(state, 'state');
    const tok = await readJson(design.files(p).tokens, null), tokens = {};
    for (const list of Object.values((tok && tok.groups) || {})) for (const t of Array.isArray(list) ? list : []) if (t && typeof t.name === 'string') tokens[t.name] = t.value;
    const { designWidth = 1920, designHeight = 1080 } = p.stage || {};
    let doc;
    try { doc = contractToScene(contract, { projectId: p.id, state: state || null, tokens, title: f.title || null, viewport: { width: designWidth, height: designHeight, safeArea: 0.06 } }); }
    catch (e) { throw new LiveError(e.message, 404); }
    const errs = validateScene(doc);
    if (errs.length) throw new LiveError('scene is not valid: ' + errs.slice(0, 5).join('; '), 500);
    return doc;
  }

  // ---------- writes ----------
  // Read the file, check the revision, let `change` edit a copy, write it atomically, add a journal line.
  // file: an explicit file of the kind (a screen spec, a concept); side: async work after the change
  // is valid and before the JSON file is written (an uploaded file next to it).
  async function mutate(p, kind, { expectedRevision, actor, op, empty, check = true, file: fileOpt, side }, change) {
    return queue(p.id)(async () => {
      const file = fileOpt || fileOf(p, kind);
      const current = await readJson(file, null);
      const rev = revisionOf(current);
      if (check) {
        if (!Number.isInteger(expectedRevision)) throw new LiveError('expectedRevision (integer) is required');
        if (expectedRevision !== rev) throw conflict(rev, expectedRevision);
      }
      const doc = structuredClone(current || empty());
      const summaryText = change(doc);
      const next = withRevision(doc, rev + 1);
      const text = ascii(formatJson(next));
      if (Buffer.byteLength(text) > 4 * 1024 * 1024) throw new LiveError('The file would exceed 4 MiB');
      if (side) await side(next);
      await writeAtomic(file, text);
      await appendJournal(p.dir, { actor, op, summary: summaryText });
      await pulses.touch(p.id, kind, file, rev + 1);
      return { revision: rev + 1, summary: summaryText };
    });
  }

  const design = createDesign({ project, flowData, idMaps, mutate, unreal });

  async function feedback(id, body, actorDefault) {
    const p = project(id);
    const action = body.action;
    if (!['add', 'resolve', 'reopen', 'delete'].includes(action)) throw new LiveError('action must be add, resolve, reopen or delete');
    const author = textField(body.author, 'author', 80, { required: true });
    const empty = () => ({ format: 'turboux-feedback', version: 1, project: p.id, author: 'turboux-service', exportedAt: new Date().toISOString(), comments: [] });
    const nextN = doc => doc.comments.reduce((a, c) => Math.max(a, Number.isInteger(c.n) ? c.n : 0), 0) + 1;
    if (action === 'add') {
      const c = body.comment;
      if (!c || typeof c !== 'object' || Array.isArray(c)) throw new LiveError('comment must be an object');
      const allowed = ['elementId', 'idSource', 'stateKey', 'text', 'rect', 'selector', 'screen', 'state'];
      for (const k of Object.keys(c)) if (!allowed.includes(k)) throw new LiveError(`comment.${k} is not allowed`);
      const record = {
        elementId: textField(c.elementId, 'comment.elementId', 200, { required: true }),
        idSource: c.idSource === undefined ? 'auto' : (['map', 'auto'].includes(c.idSource) ? c.idSource : (() => { throw new LiveError('comment.idSource must be map or auto'); })()),
        stateKey: textField(c.stateKey, 'comment.stateKey', 200, { fallback: '' }),
        text: textField(c.text, 'comment.text', MAX_TEXT, { required: true }),
      };
      if (c.rect !== undefined) { if (!(Array.isArray(c.rect) && c.rect.length === 4 && c.rect.every(v => Number.isFinite(v) && Math.abs(v) <= 100000))) throw new LiveError('comment.rect must be [x, y, w, h]'); record.rect = c.rect.map(v => Math.round(v * 100) / 100); }
      const sel = textField(c.selector, 'comment.selector', 500); if (sel) record.selector = sel;
      if (c.screen !== undefined) record.screen = safeName(c.screen, 'comment.screen');
      if (c.state !== undefined) record.state = safeName(c.state, 'comment.state');
      return mutate(p, 'feedback', { actor: author, op: 'feedback.add', empty, check: false }, doc => {
        if (doc.comments.length >= 5000) throw new LiveError('Comment limit reached (5000)');
        const n = nextN(doc), now = new Date().toISOString();
        Object.assign(record, { n, status: 'open', createdAt: now, author, uid: 'c-' + randomUUID() });
        doc.comments.push(record); doc.exportedAt = now;
        return `add ${record.uid} on ${record.elementId}`;
      }).then(r => ({ ...r, commentId: record.uid }));
    }
    const commentId = textField(body.commentId, 'commentId', 80, { required: true });
    const merged = (await feedbackView(p)).comments;
    const target = merged.find(c => c.id === commentId);
    if (!target) throw new LiveError('Unknown comment', 404);
    const check = body.expectedRevision !== undefined;
    return mutate(p, 'feedback', { expectedRevision: body.expectedRevision, actor: author, op: 'feedback.' + action, empty, check }, doc => {
      const i = doc.comments.findIndex(c => commentKey(c) === commentId);
      if (action === 'delete') {
        // An imported file is kept as the reviewer sent it: only comments of this service can go.
        if (i < 0) throw new LiveError('This comment comes from an imported feedback file; resolve it instead of deleting it');
        doc.comments.splice(i, 1);
      } else {
        const status = action === 'resolve' ? 'done' : 'open';
        if (i >= 0) doc.comments[i].status = status;
        else {
          // Copy the imported comment with the same identity fields: the newest file wins the merge.
          const { id: _id, editable: _e, file: _f, ...copy } = target;
          doc.comments.push({ ...copy, n: nextN(doc), status });
        }
        const c = doc.comments[i >= 0 ? i : doc.comments.length - 1];
        c.updatedAt = new Date().toISOString(); c.updatedBy = author;
      }
      doc.exportedAt = new Date().toISOString();
      return `${action} ${commentId}`;
    });
  }

  // One target {match}|{selector}, or a bulk write: targets: [...] with one value, note and reviewer
  // (one revision, one journal line).
  async function provenanceWrite(id, body) {
    const p = project(id);
    if (body.target !== undefined && body.targets !== undefined) throw new LiveError('give target or targets, not both');
    const raw = body.targets !== undefined ? body.targets : [body.target];
    if (!Array.isArray(raw) || !raw.length || raw.length > MAX_BULK) throw new LiveError(`targets must be a list of 1 to ${MAX_BULK} targets`);
    const targets = raw.map((t, i) => {
      const name = body.targets !== undefined ? `targets[${i}]` : 'target';
      if (!t || typeof t !== 'object' || Array.isArray(t) || Object.keys(t).length !== 1 || !(typeof t.match === 'string' || typeof t.selector === 'string')) throw new LiveError(`${name} must be {match} or {selector}`);
      const kind = t.match !== undefined ? 'assets' : 'elements', field = kind === 'assets' ? 'match' : 'selector';
      return { kind, field, value: textField(t[field], name + '.' + field, 300, { required: true }) };
    });
    const reviewer = textField(body.reviewer, 'reviewer', 80, { required: true });
    const note = textField(body.note, 'note', MAX_TEXT, { fallback: '' });
    const current = await readJson(fileOf(p, 'provenance'), null);
    const values = (current && Array.isArray(current.values) && current.values.length ? current.values : PROVENANCE);
    if (!values.includes(body.provenance)) throw new LiveError(`provenance must be one of ${values.join(', ')}`);
    return mutate(p, 'provenance', { expectedRevision: body.expectedRevision, actor: reviewer, op: targets.length > 1 ? 'provenance.bulk' : 'provenance.set', empty: () => ({ version: 1, values: PROVENANCE, assets: [], elements: [] }) }, doc => {
      const lines = [], now = new Date().toISOString();
      for (const { kind, field, value } of targets) {
        doc[kind] = Array.isArray(doc[kind]) ? doc[kind] : [];
        let rec = doc[kind].find(r => r[field] === value);
        if (!rec) { if (doc[kind].length >= 2000) throw new LiveError('Provenance record limit reached'); rec = { [field]: value }; doc[kind].push(rec); }
        const before = rec.provenance;
        Object.assign(rec, { provenance: body.provenance, note, reviewer, reviewedAt: now });
        lines.push(`${field} ${value}: ${before || 'none'} -> ${body.provenance}`);
      }
      return lines.length > 1 ? `${lines.length} targets -> ${body.provenance}: ${lines.join('; ')}`.slice(0, 1000) : lines[0];
    });
  }

  function trackerPatch(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new LiveError('patch must be an object');
    const out = {};
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'evidence') { if (v !== null && !EVIDENCE.includes(v)) throw new LiveError(`patch.evidence must be one of ${EVIDENCE.join(', ')}`); out[k] = v; }
      else if (k === 'game') out[k] = v === null ? null : textField(v, 'patch.game', 40, { required: true });
      else if (k === 'owner') out[k] = v === null ? null : textField(v, 'patch.owner', 80, { required: true });
      else if (k === 'notes') out[k] = textField(v, 'patch.notes', MAX_TEXT, { fallback: '' });
      else if (k === 'native') {
        if (!Array.isArray(v) || v.length > 50) throw new LiveError('patch.native must be a list of up to 50 names');
        out[k] = v.map((x, i) => textField(x, `patch.native[${i}]`, 120, { required: true }));
      } else if (k === 'issues') {
        if (!Array.isArray(v) || v.length > 100) throw new LiveError('patch.issues must be a list of up to 100 issues');
        out[k] = v.map((x, i) => {
          if (!x || typeof x !== 'object' || Array.isArray(x)) throw new LiveError(`patch.issues[${i}] must be an object`);
          for (const f of Object.keys(x)) if (!['id', 'text', 'state', 'source', 'class'].includes(f)) throw new LiveError(`patch.issues[${i}].${f} is not allowed`);
          const issue = { id: textField(x.id, `patch.issues[${i}].id`, 80, { required: true }), text: textField(x.text, `patch.issues[${i}].text`, MAX_TEXT, { required: true }) };
          if (x.state !== undefined) { if (!['reported', 'open', 'fixed', 'closed'].includes(x.state)) throw new LiveError(`patch.issues[${i}].state must be reported, open, fixed or closed`); issue.state = x.state; }
          for (const f of ['source', 'class']) if (x[f] !== undefined && x[f] !== null) issue[f] = textField(x[f], `patch.issues[${i}].${f}`, 200);
          return issue;
        });
      } else throw new LiveError(`patch.${k} is not allowed (evidence, game, owner, notes, native, issues)`);
    }
    if (!Object.keys(out).length) throw new LiveError('patch is empty');
    return out;
  }

  async function trackerWrite(id, body, actor) {
    const p = project(id);
    const screen = safeName(body.screen, 'screen');
    if (!flowData(p).flow.screens.some(s => s.id === screen)) throw new LiveError('screen is not in flow.json');
    const patch = trackerPatch(body.patch);
    return mutate(p, 'tracker', { expectedRevision: body.expectedRevision, actor, op: 'tracker.patch', empty: () => ({ version: 1, screens: {} }) }, doc => {
      doc.screens = doc.screens && typeof doc.screens === 'object' ? doc.screens : {};
      doc.screens[screen] = { ...(doc.screens[screen] || {}), ...patch };
      return `${screen}: ${Object.keys(patch).join(', ')}`;
    });
  }

  // Override records: the format and the validation belong to tux/lib/overrides.mjs (shared with the build).
  // status: [{ id, status, note? }] changes the status of existing records (section 9.3). The changed
  // record goes through the same validator as an upsert, so the status values are those of
  // tux/lib/overrides.mjs. An "insert" record (op: "insert") is an upsert like any other.
  async function overridesWrite(id, body, actor) {
    const p = project(id);
    const upsert = body.upsert === undefined ? [] : body.upsert, remove = body.remove === undefined ? [] : body.remove, status = body.status === undefined ? [] : body.status;
    if (!Array.isArray(upsert) || upsert.length > 200 || !Array.isArray(remove) || remove.length > 200 || !Array.isArray(status) || status.length > 200) throw new LiveError('upsert, remove and status must be lists of up to 200 entries');
    if (!upsert.length && !remove.length && !status.length) throw new LiveError('nothing to do: give upsert, remove or status');
    const changes = status.map((x, i) => {
      if (!x || typeof x !== 'object' || Array.isArray(x)) throw new LiveError(`status[${i}] must be { id, status, note? }`);
      for (const k of Object.keys(x)) if (!['id', 'status', 'note'].includes(k)) throw new LiveError(`status[${i}].${k} is not allowed (id, status, note)`);
      return { id: textField(x.id, `status[${i}].id`, 200, { required: true }), status: textField(x.status, `status[${i}].status`, 40, { required: true }), note: textField(x.note, `status[${i}].note`, MAX_TEXT) };
    });
    // An insert record of the client must name a component of the registry (no registry file: none is
    // known). A status change of a record already in the file is not checked again: its component can
    // have left the registry since.
    // The records are validated once here: a record with no id gets its id now (an insert id has a
    // random part), so the ids of the answer are the ids written in the file.
    const components = upsert.some(u => u && typeof u === 'object' && u.op === 'insert') ? componentIds(await readJson(design.files(p).components, null)) || new Set() : undefined;
    const checked = upsert.map((u, i) => ({ i, v: validateRecord(u, components ? { components } : {}) }));
    const bad = checked.filter(x => !x.v.ok).map(x => `upsert[${x.i}]: ${x.v.errors.join('; ')}`);
    if (bad.length) throw new LiveError(bad.join('; ').slice(0, 1000));
    const records0 = checked.map(x => x.v.record);
    let ids = [];
    const r = await mutate(p, 'overrides', { expectedRevision: body.expectedRevision, actor, op: 'overrides.update', empty: emptyOverrides }, doc => {
      const records = overrideList(doc);
      const known = new Set(records.map(x => x.id));
      const missing = [...remove, ...changes.map(c => c.id)].filter(x => !known.has(x));
      if (missing.length) throw new LiveError('Unknown override record: ' + missing.map(String).join(', ').slice(0, 300), 404);
      const statusUpserts = changes.map(c => {
        // reason: the record field (tux/lib/overrides.mjs) for a rejection or the note of a hand-off.
        const rec = { ...records.find(x => x.id === c.id), status: c.status };
        // Back to pending with no note: the reason of a reject or of a hand-off no longer holds.
        if (c.note !== undefined) rec.reason = c.note; else if (c.status === 'pending') delete rec.reason;
        return rec;
      });
      const res = applyWrite({ ...doc, records }, { upsert: [...records0, ...statusUpserts], remove });
      if (res.errors.length) throw new LiveError(res.errors.join('; ').slice(0, 1000));
      for (const k of Object.keys(doc)) if (!['format', 'version'].includes(k)) delete doc[k];
      doc.version = res.doc.version; doc.records = res.doc.records;
      ids = records0.map(x => x.id);
      return [`upsert ${ids.join(', ') || '-'}`, `remove ${remove.join(', ') || '-'}`, ...(changes.length ? [`status ${changes.map(c => c.id + '=' + c.status + (c.note ? ' (' + c.note.slice(0, 80) + ')' : '')).join(', ')}`] : [])].join('; ').slice(0, 1500);
    });
    return { ...r, ids };
  }

  async function startJob(id, body, actor) {
    const p = project(id);
    if (!JOB_TYPES.includes(body.type)) throw new LiveError(`type must be one of ${JOB_TYPES.join(', ')}`);
    const overrideIds = new Set(overrideList(await overridesDoc(p)).map(x => x.id));
    const job = await jobs.start(p, body.type, body.args === undefined ? {} : body.args, { actor, screens: new Set(flowData(p).flow.screens.map(s => s.id)), overrideIds });
    return { jobId: job.id, status: job.status };
  }

  const write = {
    feedback: (id, b) => feedback(id, b), provenance: (id, b) => provenanceWrite(id, b), tracker: (id, b, a) => trackerWrite(id, b, a), overrides: (id, b, a) => overridesWrite(id, b, a), jobs: (id, b, a) => startJob(id, b, a),
    tokens: (id, b, a) => design.tokensWrite(id, b, a), bindings: (id, b, a) => design.bindingsWrite(id, b, a), decisions: (id, b, a) => design.decisionsWrite(id, b, a),
    concepts: (id, b, a) => design.conceptsWrite(id, b, a), presence: (id, b) => pulses.setPresence(id, b),
    spec: (id, b, a) => design.specWrite(id, typeof b.screen === 'string' ? b.screen : '', b, a),
  };
  // Size limits of the POST bodies; the default is the 256 KB of readBody.
  const BODY_LIMIT = { concepts: MAX_CONCEPT_BODY };

  async function unrealSearch(id, query, kind) {
    const p = project(id);
    const q = textField(query, 'query', 120, { fallback: '' });
    if (!['all', 'asset', 'class'].includes(kind)) throw new LiveError('kind must be all, asset or class');
    return unreal.search(p.dir, q, { kind, limit: 50 });
  }
  // Uploads replace a file: the revision in the query is checked when the client gives it.
  const expectedFrom = url => { const v = url.searchParams.get('expectedRevision'); if (v === null) return undefined; if (!/^\d{1,9}$/.test(v)) throw new LiveError('expectedRevision must be an integer'); return Number(v); };

  // ---------- HTTP ----------
  const send = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(value)); };

  // Returns true when the request was a live route. keyOk: the session key check of the caller.
  async function handle(req, res, url, { keyOk }) {
    const isApi = url.pathname.startsWith('/api/live/') || url.pathname === '/api/live';
    if (!isApi && !url.pathname.startsWith('/live/')) return false;
    try {
      if (!isApi) {
        const m = /^\/live\/([^/]+)(\/.*)?$/.exec(url.pathname);
        if (!m || !dirs.has(m[1])) throw new LiveError('Not found', 404);
        return await statics.handle(req, res, url, project(m[1]));
      }
      if (!keyOk) { send(res, { error: 'Session authorization required' }, 401); return true; }
      const parts = url.pathname.slice('/api/live/'.length).split('/').filter(Boolean);
      if (req.method === 'GET') {
        if (parts.length === 1 && parts[0] === 'projects') { send(res, await Promise.all([...dirs.keys()].map(projectEntry))); return true; }
        const [id, kind, a, b] = parts;
        project(id);
        if (kind === 'summary' && parts.length === 2) { send(res, await summary(id)); return true; }
        if (kind === 'canvas' && parts.length === 2) { send(res, await canvas(id, { strict: url.searchParams.has('strict') })); return true; }
        if (kind === 'lint' && parts.length === 2) { send(res, await readJson(projectPaths(dirs.get(id), id).lint, null)); return true; }
        if (KINDS.includes(kind) && parts.length === 2) { send(res, await fileView(id, kind)); return true; }
        if (kind === 'contracts' && parts.length <= 4) {
          const rev = b === undefined ? undefined : /^\d{1,6}$/.test(b) ? Number(b) : NaN;
          if (Number.isNaN(rev)) throw new LiveError('Bad revision');
          const value = await contracts(id, a, rev, url.searchParams.has('pack'));
          if (url.searchParams.has('pack') && a) { res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(value.text); return true; }
          send(res, value); return true;
        }
        if (kind === 'pulse' && parts.length === 2) { send(res, await pulses.pulse(id)); return true; }
        if (kind === 'scene' && parts.length === 3) {
          const r = url.searchParams.get('rev'), st = url.searchParams.get('state');
          if (r !== null && !/^\d{1,6}$/.test(r)) throw new LiveError('Bad revision');
          send(res, await scene(id, a, { rev: r === null ? undefined : Number(r), state: st })); return true;
        }
        if (DESIGN_READS.includes(kind) && parts.length === 2) { send(res, await design[kind + 'View'](id)); return true; }
        if (kind === 'spec' && parts.length === 3) { send(res, await design.specView(id, a)); return true; }
        if (kind === 'concepts' && parts.length <= 3) { send(res, await design.conceptsView(id, a)); return true; }
        if (kind === 'intake' && parts.length === 2) { send(res, await design.intakeList(id)); return true; }
        if (kind === 'intake' && parts.length === 3) { send(res, await design.intakeView(id, a)); return true; }
        if (kind === 'unreal-index' && parts.length === 2) { send(res, await unrealSearch(id, url.searchParams.get('query'), url.searchParams.get('kind') || 'all')); return true; }
        if (kind === 'jobs' && parts.length === 2) { send(res, { running: jobs.running(id), last: await jobs.last(project(id)) }); return true; }
        if (kind === 'jobs' && parts.length === 3) { const j = jobs.get(id, a); if (!j) throw new LiveError('Unknown job', 404); send(res, j); return true; }
        throw new LiveError('Not found', 404);
      }
      if (req.method === 'PUT') {
        // Uploads: the body is the bytes; the revision and the author are in the query.
        const [id, kind, a, b, c] = parts;
        project(id);
        const actor = textField(url.searchParams.get('author'), 'author', 80, { fallback: 'human' });
        if (kind === 'concepts' && parts.length === 5 && c === 'image') { const expected = expectedFrom(url); send(res, await design.conceptImage(id, a, b, await readRaw(req, MAX_IMAGE), req.headers['content-type'], expected, actor)); return true; }
        if (kind === 'intake' && parts.length === 4 && b === 'page') {
          const expected = expectedFrom(url);
          if (!/^text\/html(;|$)/i.test(String(req.headers['content-type'] || ''))) throw new LiveError('Content-Type must be text/html', 415);
          send(res, await design.intakeUpload(id, a, await readRaw(req, MAX_PAGE), expected, actor)); return true;
        }
        throw new LiveError('Not found', 404);
      }
      if (req.method !== 'POST') throw new LiveError('Method not allowed', 405);
      const [id, kind, sub] = parts;
      if (!write[kind] || !(parts.length === 2 || (kind === 'spec' && parts.length === 3))) throw new LiveError('Not found', 404);
      if (kind === 'spec' && parts.length !== 3) throw new LiveError('POST /spec/<screen>', 404);
      project(id);
      const body = await readBody(req, BODY_LIMIT[kind]);
      if (kind === 'spec') body.screen = sub;
      // The actor of the journal line: the author of the request, else the author of the first record.
      const first = Array.isArray(body.upsert) && body.upsert[0] && typeof body.upsert[0] === 'object' ? body.upsert[0].author : undefined;
      const actor = textField(body.author ?? body.reviewer ?? first, 'author', 80, { fallback: 'human' });
      send(res, await write[kind](id, body, actor));
      return true;
    } catch (e) {
      const status = e.status || (e.code === 'ENOENT' ? 404 : 400);
      if (!res.headersSent) send(res, { error: status === 404 && e.code === 'ENOENT' ? 'Not found' : e.message }, status); else res.destroy();
      return true;
    }
  }

  // ---------- MCP ----------
  // Bounded pages: an agent never gets a whole golden set or the full lint list in one answer.
  const page = (items, offset, limit) => ({ items: items.slice(offset, offset + limit), total_count: items.length, has_more: offset + limit < items.length, next_offset: offset + limit < items.length ? offset + limit : null });
  async function inspect(a) {
    const id = a.project, off = a.offset, lim = Math.min(a.limit, 100);
    const p = project(id);
    const stateOk = s => !a.state || s === a.state;
    const screenStates = a.screen ? new Set((flowData(p).screenStates.get(a.screen) || [])) : null;
    switch (a.kind) {
      case 'summary': { const s = await summary(id); const { screens, ...rest } = s; return { ...rest, screens: page(screens.filter(x => !a.screen || x.id === a.screen), off, lim) }; }
      case 'flow': { const f = flowData(p).flow; const edges = (f.edges || []).filter(e => !a.screen || e.from === a.screen || e.to === a.screen); return { start: f.start, groups: f.groups, screens: page(f.screens.filter(s => !a.screen || s.id === a.screen), off, lim), edges: a.screen ? edges : edges.length }; }
      case 'states': { const st = flowData(p).states.filter(s => (!screenStates || screenStates.has(s.id)) && stateOk(s.id)); return page(st, off, lim); }
      case 'ids': { const maps = idMaps(p).filter(m => !a.screen || m.screen === a.screen); return a.screen ? { maps: maps.map(m => ({ ...m, elements: page(m.elements || [], off, lim) })) } : page(maps.map(m => ({ file: m.file, screen: m.screen, when: m.when, elements: (m.elements || []).length })), off, lim); }
      case 'provenance': { const doc = await fileView(id, 'provenance'); const rows = [...(doc.assets || []).map(r => ({ kind: 'asset', ...r })), ...(doc.elements || []).map(r => ({ kind: 'element', ...r }))]; return { revision: doc.revision, values: doc.values, ...page(rows, off, lim) }; }
      case 'lint': {
        const doc = await readJson(projectPaths(p.dir, p.id).lint, null);
        if (!doc) return { findings: null, note: 'No lint result yet: start a lint job.' };
        const f = (doc.findings || []).filter(x => (!screenStates || x.screen === a.screen || screenStates.has(x.state)) && stateOk(x.state));
        return { date: doc.date, summary: (doc.summary || []).map(s => ({ id: s.id, counts: s.counts, configured: s.configured })), ...page(f, off, lim) };
      }
      case 'feedback': { const fb = await feedbackView(p); const list = fb.comments.filter(c => (!a.screen || c.screen === a.screen || (screenStates && screenStates.has(c.state))) && stateOk(c.state)); return { revision: fb.revision, ...page(list, off, lim) }; }
      case 'tracker': { const doc = await fileView(id, 'tracker'); const rows = Object.entries(doc.screens || {}).filter(([k]) => !a.screen || k === a.screen).map(([k, v]) => ({ screen: k, ...v })); return { revision: doc.revision, ...page(rows, off, lim) }; }
      case 'overrides': { const doc = await fileView(id, 'overrides'); return { revision: doc.revision, ...page(doc.records.filter(o => !a.screen || o.screen === a.screen), off, lim) }; }
      case 'contract': {
        if (!a.screen) return contracts(id);
        const c = await contracts(id, a.screen, a.revision);
        const { elements = [], ...rest } = c;
        return { ...rest, elements: page(elements, off, lim) };
      }
      case 'pack': {
        if (!a.screen) throw new LiveError('screen is required for kind pack');
        const lines = (await contracts(id, a.screen, a.revision, true)).text.split('\n');
        const n = Math.min(a.limit * 10, 1000);
        return { text: lines.slice(off, off + n).join('\n'), total_lines: lines.length, next_offset: off + n < lines.length ? off + n : null };
      }
      case 'tokens': {
        const doc = await design.tokensView(id);
        const rows = Object.entries(doc.groups || {}).flatMap(([group, items]) => (Array.isArray(items) ? items : []).map(t => ({ group, ...t, files: Array.isArray(t.files) ? t.files.slice(0, 5) : t.files })));
        return { revision: doc.revision, exists: doc.exists, near: (doc.near || []).length, ...page(rows, off, lim) };
      }
      case 'components': {
        const doc = await design.componentsView(id);
        const rows = doc.components.filter(c => !a.screen || (c.instances && c.instances[a.screen]));
        return { revision: doc.revision, exists: doc.exists, ...page(rows, off, lim) };
      }
      case 'bindings': {
        const doc = await design.bindingsView(id);
        const elements = Object.entries(doc.elements || {}).map(([k, v]) => ({ id: k, ...v, resolved: doc.resolved.elements[k] || {} }));
        const screenIds = a.screen ? new Set(idMaps(p).filter(m => m.screen === a.screen).flatMap(m => (m.elements || []).map(e => e.id))) : null;
        return { revision: doc.revision, index: doc.index, coverage: a.screen ? { [a.screen]: doc.coverage[a.screen] } : doc.coverage,
          screens: Object.fromEntries(Object.entries(doc.screens || {}).filter(([k]) => !a.screen || k === a.screen).map(([k, v]) => [k, { binding: v, resolved: doc.resolved.screens[k] }])),
          native: a.screen ? { [a.screen]: doc.resolved.native[a.screen] || [] } : doc.resolved.native,
          elements: page(elements.filter(e => !screenIds || screenIds.has(e.id)), off, lim) };
      }
      case 'decisions': {
        const doc = await design.decisionsView(id);
        const rows = Object.entries(doc.decisions).map(([key, v]) => ({ key, ...v })).filter(r => !a.screen || r.key.split('|').includes(a.screen));
        return { revision: doc.revision, ...page(rows, off, lim) };
      }
      case 'spec': {
        if (!a.screen) throw new LiveError('screen is required for kind spec');
        return design.specView(id, a.screen);
      }
      case 'concepts': { const doc = await design.conceptsView(id, a.screen); return { revision: doc.revision, ...page(doc.concepts, off, lim) }; }
      case 'intake': { const doc = await design.intakeList(id); return { revision: doc.revision, ...page(doc.intake, off, lim) }; }
    }
    throw new LiveError('unknown kind');
  }

  function registerTools({ server, z, result, monitor }) {
    const reg = (name, description, inputSchema, readOnly, fn) => server.registerTool(name, { description, inputSchema, outputSchema: z.object({ data: z.unknown() }), annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, idempotentHint: readOnly, openWorldHint: false } }, async args => {
      try { const value = await fn(args); monitor.lastOperation = name; const out = result(value); const text = out.content[0].text; if (text.length > 200000) throw new LiveError('Result too large: use offset and limit, or a screen filter'); return out; }
      catch (e) { monitor.error = e.message; return { isError: true, content: [{ type: 'text', text: e.message }] }; }
    });
    const pid = z.string().max(80).describe('Live project ID (turboux_live_inspect kind summary lists them with project "*")');
    reg('turboux_live_inspect', 'Read a live project folder: summary, flow, states, element IDs, provenance, lint findings, feedback comments, tracker status, override records, frozen contracts and packs, tokens, components, game bindings (resolved against the Unreal index), lint decisions, screen spec (screen required), concepts and intake pages. Bounded pages; filter by screen or state. Project "*" lists the live projects.',
      z.object({ project: z.string().max(80), kind: z.enum(['summary', 'flow', 'states', 'ids', 'provenance', 'lint', 'feedback', 'tracker', 'overrides', 'contract', 'pack', 'tokens', 'components', 'bindings', 'decisions', 'spec', 'concepts', 'intake']).default('summary'), screen: z.string().max(120).optional(), state: z.string().max(120).optional(), revision: z.number().int().positive().optional().describe('Contract revision (default latest)'), offset: z.number().int().nonnegative().default(0).describe('Page offset (lines for pack)'), limit: z.number().int().min(1).max(100).default(25).describe('Page size (pack: 10 lines per unit)') }),
      true, a => (a.project === '*' ? Promise.all([...dirs.keys()].map(projectEntry)) : inspect(a)));
    reg('turboux_live_feedback', 'Add, resolve or reopen a comment on an element of a live project. Comments are stored by the server and shared by all users.',
      z.object({ project: pid, action: z.enum(['add', 'resolve', 'reopen']), author: z.string().min(1).max(80), commentId: z.string().max(80).optional(), comment: z.object({ elementId: z.string().max(200), text: z.string().max(MAX_TEXT), stateKey: z.string().max(200).optional(), idSource: z.enum(['map', 'auto']).optional(), screen: z.string().max(120).optional(), state: z.string().max(120).optional(), selector: z.string().max(500).optional() }).optional() }),
      false, a => feedback(a.project, { action: a.action, author: a.author, commentId: a.commentId, comment: a.comment }));
    reg('turboux_live_update', 'Revision-checked update of a live project file. tracker: data {screen, patch}; provenance: data {target: {match}|{selector} or targets: [...], provenance, note, reviewer}; overrides: data {upsert?: [record], remove?: [recordId], status?: [{id, status, note?}]}; bindings: data {screens?, elements?, assets?: {key: entry|null}}; decisions: data {set: {findingKey|"rule|screen": {decision, owner?, reason?}|null}}; spec: data {screen, spec: {data, intents, focus, dependencies, reviewer}}; tokens: data {from, to} (rename). Agents set provenance "unknown" with a note; only the UI owner sets the other values.',
      z.object({ project: pid, target: z.enum(['tracker', 'provenance', 'overrides', 'bindings', 'decisions', 'spec', 'tokens']), expectedRevision: z.number().int().nonnegative(), data: z.record(z.string(), z.unknown()) }),
      false, a => write[a.target](a.project, { ...a.data, expectedRevision: a.expectedRevision }, 'MCP client'));
    reg('turboux_live_job', `Start a background job of a live project (${JOB_TYPES.join(', ')}) or read its status and last log lines. args: freeze {screen, note?}, export {lite?}, golden {only?}, intake-check {name}, concept-diff {screen, concept, propose?}, overrides-verify {records: [id], close?}; the others take none. One job per project at a time.`,
      z.object({ project: pid, action: z.enum(['start', 'status']), type: z.enum(JOB_TYPES).optional(), args: z.record(z.string(), z.unknown()).optional(), jobId: z.string().max(40).optional() }),
      false, async a => {
        project(a.project);
        if (a.action === 'start') return startJob(a.project, { type: a.type, args: a.args || {} }, 'MCP client');
        if (!a.jobId) return { running: jobs.running(a.project), last: await jobs.last(project(a.project)) };
        const j = jobs.get(a.project, a.jobId); if (!j) throw new LiveError('Unknown job', 404);
        return { ...j, log: j.log.slice(-60) };
      });
  }

  return { handle, registerTools, close: () => jobs.close(), projects: () => [...dirs.keys()], summary, canvas, jobs, statics };
}
