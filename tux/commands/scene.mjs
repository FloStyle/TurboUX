// tux scene: the frozen contract of a screen as a scene document (turboui-scene v1 of src/interchange.js),
// for the Figma adapter and the Export menu (live-contract.md 9.12).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadProject } from '../lib/project.mjs';
import { asciiJson } from '../lib/geom-util.mjs';
import { contractToScene, validateScene } from '../lib/scene.mjs';

export const describe = 'Export the frozen contract of a screen as a scene document (turboui-scene v1)';
export const usage = `tux scene --project <dir> --screen <id> [--rev N] [--state <state id>] --out <file.json>
  Reads <project>/screens/<screen>/rev-<N>/contract.json (default: latest.json). One frame, one node per
  visible element instance of the state (default: the first state of the contract), nested by element ID.`;

const readJson = f => JSON.parse(readFileSync(f, 'utf8'));

// Flat token map "name -> value" from tokens/tokens.json, when the project has one.
export function tokenMap(project) {
  const f = join(project.dir, 'tokens', 'tokens.json');
  if (!existsSync(f)) return {};
  const out = {};
  try { for (const list of Object.values(readJson(f).groups || {})) for (const t of list || []) if (t && t.name) out[t.name] = t.value; } catch { /* a broken token file gives no tokens */ }
  return out;
}

export function loadContract(project, screen, rev) {
  const dir = join(project.dir, 'screens', screen);
  let n = rev;
  if (n === undefined) {
    const latest = join(dir, 'latest.json');
    if (!existsSync(latest)) throw new Error(`no frozen contract for screen "${screen}" (run tux freeze)`);
    n = readJson(latest).revision;
  }
  const f = join(dir, `rev-${n}`, 'contract.json');
  if (!existsSync(f)) throw new Error(`no contract ${f}`);
  return readJson(f);
}

export async function run(args, ctx) {
  const f = args.flags;
  for (const k of ['project', 'screen', 'out']) if (typeof f[k] !== 'string') { ctx.log(usage); return ctx.fail(`--${k} is required`); }
  if (!/^[A-Za-z0-9._-]+$/.test(f.screen)) return ctx.fail('bad --screen');
  const project = loadProject(resolve(ctx.cwd, f.project));
  let contract;
  try { contract = loadContract(project, f.screen, f.rev !== undefined ? Number(f.rev) : undefined); } catch (e) { return ctx.fail(e.message); }
  const flowFile = join(project.dir, 'flow.json');
  let title = null;
  if (existsSync(flowFile)) { try { const s = (readJson(flowFile).screens || []).find(x => x.id === f.screen); if (s) title = s.title || null; } catch { /* title is optional */ } }
  let scene;
  try {
    scene = contractToScene(contract, { projectId: project.id, state: typeof f.state === 'string' ? f.state : null, tokens: tokenMap(project), title,
      viewport: { width: (project.stage && project.stage.designWidth) || 1920, height: (project.stage && project.stage.designHeight) || 1080, safeArea: 0.06 } });
  } catch (e) { return ctx.fail(e.message); }
  const errs = validateScene(scene);
  if (errs.length) return ctx.fail('scene is not valid:\n  ' + errs.join('\n  '));
  const out = resolve(ctx.cwd, f.out);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, asciiJson(scene, 1) + '\n');
  let n = 0; const count = l => { for (const x of l || []) { n++; count(x.children); } };
  count(scene.nodes[0].children);
  ctx.log(`scene ${f.screen} rev ${contract.revision}, state ${scene.source.state}: ${n} nodes, ${Object.keys(scene.tokens).length} tokens -> ${out}`);
  ctx.result = { file: out, scene, nodes: n };
  return 0;
}
