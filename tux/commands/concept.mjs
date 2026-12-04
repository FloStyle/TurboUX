// tux concept diff: map the layers of a concept to the elements of its screen (live-contract.md 9.8).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadProject } from '../lib/project.mjs';
import { asciiJson, fmtRect } from '../lib/geom-util.mjs';
import { loadContract } from './scene.mjs';
import { diffConcept, flattenScene, loadConcept, proposeRecords, screenElements, writeProposals } from '../lib/concept.mjs';

export const describe = 'Concept intake: map concept layers to screen elements, list deltas, propose override records';
export const usage = `tux concept diff --project <dir> --screen <id> --concept <id> [--golden <dir>] [--state <id>]
    [--min-iou 0.3] [--json <file>] [--propose]
  Reads <project>/concepts/<screen>/<concept>/concept.json and its layer file (turboui-scene v1).
  Elements: the visible element instances of the state (concept.state, else the first contract state),
  from the golden geometry (--golden, default <project>/golden) or else the latest contract.
  Output: matched pairs with their delta [dx, dy, dw, dh], layers with no element, elements with no layer.
  --propose writes one override record per changed pair, status "proposed", source { concept }.`;

const readJson = f => JSON.parse(readFileSync(f, 'utf8'));

export async function run(args, ctx) {
  const sub = args._[0];
  const f = args.flags;
  if (sub !== 'diff') { ctx.log(usage); return sub ? ctx.fail(`unknown subcommand "${sub}"`) : 2; }
  for (const k of ['project', 'screen', 'concept']) if (typeof f[k] !== 'string') { ctx.log(usage); return ctx.fail(`--${k} is required`); }
  const project = loadProject(resolve(ctx.cwd, f.project));
  let c;
  try { c = loadConcept(project.dir, f.screen, f.concept); } catch (e) { return ctx.fail(e.message); }
  if (!c.layers) return ctx.fail('the concept has no layer file: nothing to map (a picture alone is compared by eye in the Live view)');
  let contract = null;
  try { contract = loadContract(project, f.screen); } catch { /* the golden geometry is enough */ }
  const state = typeof f.state === 'string' ? f.state : c.concept.state || (contract && contract.states[0] && contract.states[0].id);
  if (!state) return ctx.fail('no state: give --state, set concept.state, or freeze the screen');
  const goldenDir = typeof f.golden === 'string' ? resolve(ctx.cwd, f.golden) : join(project.dir, 'golden');
  const geomFile = join(goldenDir, `${state}.geom.json`);
  const geom = existsSync(geomFile) ? readJson(geomFile) : null;
  if (!geom && !contract) return ctx.fail(`no geometry ${geomFile} and no contract for ${f.screen}`);
  if (contract && !geom && !contract.states.some(s => s.id === state)) return ctx.fail(`state ${state} is not in the contract`);
  const elements = screenElements({ contract, geom, state });
  const layers = flattenScene(c.layers);
  const diff = diffConcept(layers, elements, { minIou: f['min-iou'] !== undefined ? Number(f['min-iou']) : 0.3 });
  const stateKey = (geom && geom.stateKey) || (contract && (contract.states.find(s => s.id === state) || {}).stateKey) || null;
  const result = { version: 1, screen: f.screen, concept: f.concept, state, elementsFrom: geom ? geomFile : 'contract', ...diff, proposed: [] };
  ctx.log(`concept ${f.concept} on ${f.screen} / ${state}: ${layers.length} layers, ${elements.length} elements`);
  ctx.log(`  matched ${diff.matched.length} (${diff.matched.filter(m => m.changed).length} changed), layers with no element ${diff.layersOnly.length}, elements with no layer ${diff.elementsOnly.length}`);
  for (const m of diff.matched.filter(x => x.changed)) ctx.log(`  changed  ${m.element.nid} <- "${m.layer.name}" ${fmtRect(m.element.rect)} -> ${fmtRect([m.layer.box.x, m.layer.box.y, m.layer.box.width, m.layer.box.height])} delta ${m.delta.join(', ')} (${m.by})`);
  for (const l of diff.layersOnly) ctx.log(`  new layer ${l.id} "${l.name}" ${fmtRect([l.box.x, l.box.y, l.box.width, l.box.height])}`);
  for (const e of diff.elementsOnly) ctx.log(`  no layer ${e.nid} ${fmtRect(e.rect)}`);
  if (f.propose) {
    const { records, skipped } = proposeRecords(diff, { screen: f.screen, state, stateKey, conceptId: f.concept, author: c.concept.author || '', stage: project.stage.selector });
    for (const s of skipped) ctx.log(`  not proposed ${s.id}: ${s.reason}`);
    if (records.length) {
      const doc = writeProposals(project.dir, records, { summary: `concept ${f.screen}/${f.concept}: ${records.length} proposed record(s)` });
      ctx.log(`  proposed ${records.length} override record(s) -> overrides.json revision ${doc.revision}`);
    } else ctx.log('  nothing to propose');
    result.proposed = records.map(r => r.id);
  }
  if (typeof f.json === 'string') { const out = resolve(ctx.cwd, f.json); mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, asciiJson(result, 1) + '\n'); }
  ctx.result = result;
  return 0;
}
