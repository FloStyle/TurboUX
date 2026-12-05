// tux tracker: one HTML page with the integration status of each screen.
//
//   tux tracker --project PROJ [--golden <golden dir>] [--lint <findings.json>] --out <file.html> [--json <file>]
//
// Merges the authored PROJ/tracker/status.json with the measured data: states (flow.json and
// states.json), ID maps, provenance.json, frozen contracts (PROJ/screens/<screen>/), lint
// findings, feedback comments (PROJ/feedback/). Each missing input is reported, not an error.
// Also writes the merged data as JSON (default: tracker.json next to the page).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { loadFlow, checkFlow, defaultState } from '../lib/flow-data.mjs';
import { measureScreens, compileProvenance, sourceAssetRefs, buildTracker, latestRevision } from '../lib/tracker-data.mjs';
import { trackerPage } from '../lib/tracker-page.mjs';
import { readStates, projectTitle, goldenImages } from './flow.mjs';
import { mergeFeedback, validateFeedback } from './feedback.mjs';

export const describe = 'Integration tracker page: status per screen, provenance to review, open comments';
export const usage = 'tux tracker --project <dir> [--golden <golden dir>] [--lint <findings.json>] --out <file.html> [--json <file>]';

const readJson = f => JSON.parse(readFileSync(f, 'utf8'));
const readJsonIf = f => (existsSync(f) ? readJson(f) : null);
const listDir = d => (existsSync(d) && statSync(d).isDirectory() ? readdirSync(d).sort() : []);

export function loadContracts(proj) {
  const out = new Map();
  const dir = join(proj, 'screens');
  for (const sc of listDir(dir)) {
    const latest = readJsonIf(join(dir, sc, 'latest.json'));
    const rev = latestRevision(latest);
    if (rev == null) continue;
    const c = readJsonIf(join(dir, sc, `rev-${rev}`, 'contract.json'));
    out.set((c && c.screen) || sc, { revision: rev, date: (c && c.date) || (latest && latest.date) || null,
      elements: c && Array.isArray(c.elements) ? c.elements.length : null, states: c && Array.isArray(c.states) ? c.states.length : null });
  }
  return out;
}

export function loadComments(proj) {
  const files = listDir(join(proj, 'feedback')).filter(f => f.endsWith('.json')).map(f => {
    let doc = null;
    try { doc = readJson(join(proj, 'feedback', f)); } catch { /* skipped below */ }
    return { file: f, doc };
  });
  const bad = files.filter(f => !f.doc || validateFeedback(f.doc).length).map(f => f.file);
  return { comments: mergeFeedback(files), bad };
}

export async function run(args, ctx) {
  const f = args.flags;
  if (!f.project || f.project === true) ctx.fail('--project <dir> is required. ' + usage);
  if (!f.out || f.out === true) ctx.fail('--out <file.html> is required. ' + usage);
  const proj = resolve(ctx.cwd, String(f.project));
  const out = resolve(ctx.cwd, String(f.out));
  const jsonOut = f.json && f.json !== true ? resolve(ctx.cwd, String(f.json)) : join(dirname(out), 'tracker.json');
  const golden = f.golden && f.golden !== true ? resolve(ctx.cwd, String(f.golden)) : null;
  if (golden && !existsSync(golden)) ctx.fail(`golden folder not found: ${golden}`);
  const lintFile = f.lint && f.lint !== true ? resolve(ctx.cwd, String(f.lint)) : null;
  if (lintFile && !existsSync(lintFile)) ctx.fail(`lint file not found: ${lintFile}`);
  const t0 = Date.now();

  const manifest = readJsonIf(join(proj, 'project.json')) || {};
  const flow = loadFlow(proj);
  const states = readStates(proj);
  const { errors, warnings, screenStates } = checkFlow(flow, states);
  if (errors.length) ctx.fail('flow.json: ' + errors.join('; '));
  const statusFile = join(proj, 'tracker', 'status.json');
  const status = readJsonIf(statusFile);
  if (!status) ctx.log('note: no tracker/status.json; evidence and notes are empty');
  const idMaps = listDir(join(proj, manifest.ids || 'ids')).filter(x => x.endsWith('.json')).flatMap(x => { const v = readJson(join(proj, manifest.ids || 'ids', x)); return Array.isArray(v) ? v : [v]; });
  const provenance = readJsonIf(join(proj, manifest.provenance || 'provenance.json'));
  if (!provenance) ctx.log('note: no provenance.json');

  // Golden geometry and state keys.
  const geoms = new Map(), stateKeys = new Map();
  const goldenIndex = golden ? readJsonIf(join(golden, 'index.json')) : null;
  if (golden) for (const st of states) {
    const g = readJsonIf(join(golden, st.id + '.geom.json'));
    if (g) { geoms.set(st.id, g.elements || []); if (g.stateKey) stateKeys.set(st.id, g.stateKey); }
  }
  const stage = manifest.stage && manifest.stage.selector;
  const rules = compileProvenance(provenance);
  const measures = measureScreens({ screenStates, geoms, rules, idMaps, stage });

  const texts = [];
  for (const d of ['styles', 'modules']) for (const x of listDir(join(proj, d))) texts.push([`${d}/${x}`, readFileSync(join(proj, d, x), 'utf8')]);
  const sourceRefs = sourceAssetRefs(texts, manifest.assetDirs || ['img', 'fonts', 'video', 'vendor']);

  const contracts = loadContracts(proj);
  const lint = lintFile ? readJson(lintFile) : null;
  const { comments, bad } = loadComments(proj);
  const tracker = buildTracker({ project: { id: manifest.id, title: manifest.title }, flow, states, screenStates, status, idMaps, provenance,
    measures, contracts, lint, comments, goldenIndex, sourceRefs, stateKeys });
  tracker.warnings.unshift(...warnings.map(w => 'flow: ' + w), ...bad.map(b => `feedback/${b}: not a valid feedback file, skipped`));
  tracker.inputs = { golden: golden ? basename(golden) : null, lint: lintFile, status: status ? 'tracker/status.json' : null, contracts: contracts.size };

  const pics = flow.screens.map(s => defaultState(s, screenStates)).filter(Boolean);
  const images = goldenImages(golden, pics, { cacheDir: join(dirname(out), '.thumbs'), log: ctx.log });
  const html = trackerPage({ tracker, groups: flow.groups || [], images,
    meta: { title: projectTitle(proj), date: new Date().toISOString().slice(0, 16).replace('T', ' '), golden: golden ? basename(golden) : null,
      lint: lintFile ? basename(lintFile) : null, status: status ? 'tracker/status.json' : null } });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html);
  mkdirSync(dirname(jsonOut), { recursive: true });
  writeFileSync(jsonOut, JSON.stringify({ ...tracker, date: new Date().toISOString() }, null, 2) + '\n');
  const T = tracker.totals;
  for (const w of tracker.warnings) ctx.log('warning: ' + w);
  ctx.log(`tracker: ${T.screens} screens, ${T.states} states, ${T.ids} IDs, ${T.contracts} contracts, ${T.comments.open} open comments, ${T.issues.open} open issues, ${tracker.review.length} provenance rules to review`);
  ctx.log(`written ${out} (${(Buffer.byteLength(html) / 1048576).toFixed(2)} MB) and ${jsonOut} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  ctx.result = { totals: T, review: tracker.review.length, bytes: Buffer.byteLength(html) };
  return 0;
}
