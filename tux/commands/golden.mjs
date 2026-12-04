// tux golden capture | compare | list
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseList } from '../lib/args.mjs';
import { resolveConfig, loadStates, selectStates } from '../lib/golden-config.mjs';
import { compareDirs } from '../lib/golden-compare.mjs';

export const describe = 'Golden set: capture pictures + geometry per state, compare two sets';

export const usage = `tux golden capture --project <dir> (--url <url> | --file <html> [--file-protocol]) --out <dir> [--only id,id,prefix*]
    [--states <file>] [--stage "#S"] [--design 1920x1080] [--viewport WxH] [--no-fit]
    [--ready "<expr>"] [--state-key "<expr>"] [--clock <iso>] [--seed N] [--locale en-US] [--timezone UTC]
    [--http-port 8801] [--cdp-port 9301] [--headed] [--browser <exe>]
  Writes <out>/<id>.png (stage only, design pixels), <out>/<id>.geom.json and <out>/index.json.
  --file serves the folder of the file over http (use --file-protocol to open it as file://).
  Exit 1 when a state fails to set up or capture. Page errors are listed in index.json.

tux golden compare <dirA> <dirB> [--report <html>] [--tolerance 0] [--max-pixels 0] [--ignore backgroundImage,src]
  Geometry must be equal (strict). Pixels: different = one channel differs by more than --tolerance;
  a state fails when more than --max-pixels pixels differ (mask rects ignored). Exit 1 on a difference.

tux golden list --project <dir> [--states <file>]
  Prints the states (id, title, flags).`;

function ports(flag, def) {
  if (flag === undefined || flag === true) return def;
  const p = Number(flag);
  return [p];
}

export async function run(args, ctx) {
  const sub = args._[0];
  const f = args.flags;
  if (sub === 'capture') return capture(args, ctx);
  if (sub === 'compare') {
    const [a, b] = args._.slice(1);
    if (!a || !b) return ctx.fail('usage: tux golden compare <dirA> <dirB> [--report <html>]');
    for (const d of [a, b]) if (!existsSync(resolve(ctx.cwd, d))) return ctx.fail(`folder not found: ${d}`);
    const report = typeof f.report === 'string' ? resolve(ctx.cwd, f.report) : null;
    const r = compareDirs(resolve(ctx.cwd, a), resolve(ctx.cwd, b), {
      tolerance: f.tolerance !== undefined ? Number(f.tolerance) : 0,
      maxPixels: f['max-pixels'] !== undefined ? Number(f['max-pixels']) : 0,
      ignore: parseList(f.ignore),
      report,
      log: f.quiet ? () => {} : ctx.log,
    });
    const s = r.summary;
    ctx.log(`\n${r.ok ? 'PASS' : 'FAIL'}: ${s.ok}/${s.states} states ok; geometry equal ${s.geometryEqual}/${s.states}; pixels equal ${s.pixelEqual}/${s.pixelCompared} compared; geometry only ${s.geometryOnly}; with masks ${s.masked}`);
    if (report) ctx.log(`report: ${report}`);
    return r.ok ? 0 : 1;
  }
  if (sub === 'list') {
    const cfg = resolveConfig(f, ctx.cwd);
    const { states } = loadStates(cfg.statesFile);
    for (const s of states) ctx.log(`${s.id.padEnd(34)} ${s.pixel ? '' : '[geometry only] '}${s.mask.length ? '[mask] ' : ''}${s.title || ''}`);
    ctx.log(`${states.length} states`);
    return 0;
  }
  ctx.log(usage);
  return sub ? ctx.fail(`unknown subcommand "${sub}"`) : 2;
}

async function capture(args, ctx) {
  const f = args.flags;
  if (typeof f.out !== 'string') return ctx.fail('--out <dir> is required');
  if (typeof f.url !== 'string' && typeof f.file !== 'string') return ctx.fail('--url <url> or --file <html> is required');
  const cfg = resolveConfig(f, ctx.cwd);
  const all = loadStates(cfg.statesFile);
  const only = parseList(f.only);
  const states = selectStates(all.states, only);
  if (!states.length) return ctx.fail('no state to capture');
  const outDir = resolve(ctx.cwd, f.out);
  const idxFile = join(outDir, 'index.json');
  const prev = only.length && existsSync(idxFile) ? JSON.parse(readFileSync(idxFile, 'utf8')) : null;
  // Lazy import: the browser code is not needed by list and compare.
  const { capture: run } = await import('../lib/golden-capture.mjs');
  const index = await run({
    cfg, states, outDir,
    src: typeof f.url === 'string' ? { url: f.url } : { file: resolve(ctx.cwd, f.file), fileProtocol: !!f['file-protocol'] },
    httpPorts: ports(f['http-port'], [8801, 8802, 8803, 8804, 8805, 8806, 8807, 8808, 8809]),
    cdpPort: ports(f['cdp-port'], [9301])[0],
    headless: !f.headed,
    executable: typeof f.browser === 'string' ? f.browser : undefined,
    extraArgs: typeof f['browser-args'] === 'string' ? f['browser-args'].split(' ').filter(Boolean) : [],
    log: ctx.log,
  });
  const s = { ...index.summary }; // this run only, also after the merge below
  // A partial capture (--only) keeps the other states of an earlier capture in index.json.
  if (prev) {
    const byId = new Map(index.states.map(s => [s.id, s]));
    index.states = all.states.map(s => byId.get(s.id) || (prev.states || []).find(p => p.id === s.id)).filter(Boolean);
    index.partial = only;
    index.summary = {
      states: index.states.length,
      ok: index.states.filter(r => r.status === 'ok').length,
      errors: index.states.filter(r => r.status !== 'ok').length,
      pageErrors: index.states.reduce((n, r) => n + (r.errors || []).length, 0),
    };
    writeFileSync(idxFile, JSON.stringify(index, null, 1));
  }
  ctx.log(`\n${s.ok}/${s.states} states captured, ${s.errors} failed, ${s.pageErrors} page errors, ${(index.totalMs / 1000).toFixed(1)} s -> ${outDir}`);
  return s.errors ? 1 : 0;
}
