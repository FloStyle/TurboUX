// tux flow: draw the screen flow of a project as one self-contained HTML page.
//
//   tux flow --project PROJ [--golden <golden dir>] --out <file.html> [--check]
//
// Reads PROJ/flow.json (SPEC 13) and PROJ/states.json, checks them, and prints each warning.
// With --golden, each screen gets a picture of its default state and the side panel shows every
// state. --check only validates (no page). Exit code 1 when flow.json has an error; warnings do not fail.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { loadFlow, checkFlow, defaultState, drawEdges } from '../lib/flow-data.mjs';
import { flowPage } from '../lib/flow-page.mjs';
import { thumbDataUri } from '../lib/flow-image.mjs';

export const describe = 'Draw the screen flow (flow.json) as one HTML page, with golden pictures';
export const usage = 'tux flow --project <dir> [--golden <golden dir>] --out <file.html> [--check]';

export function readStates(projectDir) {
  let file = 'states.json';
  try { file = JSON.parse(readFileSync(join(projectDir, 'project.json'), 'utf8')).states || file; } catch { /* default name */ }
  const f = join(projectDir, file);
  if (!existsSync(f)) return [];
  const j = JSON.parse(readFileSync(f, 'utf8'));
  return Array.isArray(j) ? j : j.states || [];
}

export function projectTitle(projectDir) {
  try { const p = JSON.parse(readFileSync(join(projectDir, 'project.json'), 'utf8')); return p.title || p.id || basename(projectDir); }
  catch { return basename(projectDir); }
}

// stateId -> data URI for each state that has a picture in the golden folder.
export function goldenImages(goldenDir, stateIds, { cacheDir, log = () => {} } = {}) {
  const images = {};
  if (!goldenDir) return images;
  let n = 0;
  for (const id of stateIds) {
    const png = join(goldenDir, id + '.png');
    if (!existsSync(png)) continue;
    images[id] = thumbDataUri(png, { cacheDir });
    if (++n % 20 === 0) log(`  ${n} pictures`);
  }
  return images;
}

export async function run(args, ctx) {
  const f = args.flags;
  if (!f.project || f.project === true) ctx.fail('--project <dir> is required. ' + usage);
  const proj = resolve(ctx.cwd, String(f.project));
  const flow = loadFlow(proj);
  const states = readStates(proj);
  const { errors, warnings, screenStates } = checkFlow(flow, states);
  for (const w of warnings) ctx.log(`warning: ${w}`);
  for (const e of errors) ctx.log(`error: ${e}`);
  const nStates = [...screenStates.values()].reduce((a, l) => a + l.length, 0);
  ctx.log(`flow: ${flow.screens.length} screens, ${(flow.edges || []).length} edges, ${(flow.groups || []).length} groups, ${nStates} of ${states.length} states mapped, ${warnings.length} warning(s)`);
  if (errors.length) return 1;
  if (f.check) return 0;
  if (!f.out || f.out === true) ctx.fail('--out <file.html> is required. ' + usage);
  const out = resolve(ctx.cwd, String(f.out));
  const golden = f.golden && f.golden !== true ? resolve(ctx.cwd, String(f.golden)) : null;
  if (golden && !existsSync(golden)) ctx.fail(`golden folder not found: ${golden}`);

  const t0 = Date.now();
  const mapped = flow.screens.flatMap(s => screenStates.get(s.id) || []);
  const images = goldenImages(golden, mapped, { cacheDir: join(dirname(out), '.thumbs'), log: ctx.log });
  const pics = {};
  for (const s of flow.screens) { const d = defaultState(s, screenStates); if (d) pics[s.id] = d; }
  const html = flowPage({
    title: projectTitle(proj), flow, edges: drawEdges(flow), images, pics,
    screenStates: Object.fromEntries(screenStates),
    states: Object.fromEntries(states.map(s => [s.id, { title: s.title || '' }])),
    warnings, meta: { date: new Date().toISOString().slice(0, 16).replace('T', ' '), golden: golden ? basename(golden) : null },
  });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html);
  ctx.log(`written ${out} (${(Buffer.byteLength(html) / 1048576).toFixed(2)} MB, ${Object.keys(images).length} pictures, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  ctx.result = { screens: flow.screens.length, edges: (flow.edges || []).length, warnings: warnings.length, bytes: Buffer.byteLength(html) };
  return 0;
}
