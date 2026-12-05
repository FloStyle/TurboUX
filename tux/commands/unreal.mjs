// tux unreal: read-only Unreal adapter (live-contract.md 9.4, 9.7). The index lists asset file names and
// C++ reflection declarations of the game tree named in project.json "game". Nothing is written in
// the game tree; the outputs go into the project folder or to --out.
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { loadProject } from '../lib/project.mjs';
import { asciiJson } from '../lib/geom-util.mjs';
import { buildIndex, gameConfig, indexPath, loadIndex, provenancePlan, resolveBindings, searchIndex } from '../lib/unreal.mjs';

export const describe = 'Read-only Unreal adapter: index the game tree (names only), resolve bindings, provenance tag plan';

export const usage = `tux unreal index --project <dir>
  Reads project.json "game" { root, content: [..], source: [..], assetPrefixes: [..], skipDirs?: [..] }.
  Writes <project>/.turboux/unreal-index.json: .uasset file names with a listed prefix (name, path,
  modified, size; the file content is never opened) and UCLASS / USTRUCT / UENUM / UINTERFACE declarations of the headers.
tux unreal resolve --project <dir> [--json <file>]
  Resolves bindings/unreal.json and the "native" names of tracker/status.json: found, missing, ambiguous.
tux unreal search --project <dir> --query <text> [--limit 50]
tux unreal provenance-plan --project <dir> --out <file.json>
  For each provenance key bound to a game asset (bindings "assets"), the metadata tags to set in the game.`;

function writeOut(file, value) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, asciiJson(value, 1) + '\n'); }

export async function run(args, ctx) {
  const sub = args._[0];
  const f = args.flags;
  if (typeof f.project !== 'string') { ctx.log(usage); return ctx.fail('--project <dir> is required'); }
  const project = loadProject(resolve(ctx.cwd, f.project));
  if (sub === 'index') {
    const cfg = gameConfig(project);
    if (!cfg) return ctx.fail('project.json has no "game" { root, content, source, assetPrefixes }');
    const doc = buildIndex(cfg);
    const file = indexPath(project);
    writeOut(file, doc);
    const s = doc.stats;
    ctx.log(`unreal index: ${s.assets} assets (of ${s.assetFilesSeen} .uasset files), ${s.classes} classes (${s.headersSeen} headers), ${s.ms} ms`);
    ctx.log(`  -> ${file} (${(statSync(file).size / 1048576).toFixed(2)} MB)`);
    ctx.result = { file, stats: s };
    return 0;
  }
  if (sub === 'resolve') {
    const r = resolveBindings(project);
    if (!r.index) ctx.log('no index: run "tux unreal index" first');
    const line = (where, k, e) => ctx.log(`  ${e.status.padEnd(9)} ${where} ${k}: ${Object.entries(e.fields).map(([fk, x]) => `${fk}=${x.name} (${x.status}${x.path ? ' ' + x.path : x.file ? ' ' + x.file + (x.line ? ':' + x.line : '') : ''}${x.count ? ', ' + x.count + ' candidates' : ''})`).join(', ')}`);
    for (const [k, e] of Object.entries(r.screens)) line('screen', k, e);
    for (const [k, e] of Object.entries(r.elements)) line('element', k, e);
    for (const [k, e] of Object.entries(r.assets)) line('asset', k, e);
    for (const [screen, list] of Object.entries(r.native)) for (const x of list)
      ctx.log(`  ${x.status.padEnd(9)} native ${screen}: ${x.name}${x.status === 'found' ? ` -> ${x.path || x.file}${x.line ? ':' + x.line : ''}` : x.status === 'ambiguous' ? ` (${x.count}: ${x.candidates.map(c => c.path || c.file).slice(0, 3).join(', ')})` : ''}`);
    ctx.log(`bindings: ${JSON.stringify(r.summary)}; tracker native: ${JSON.stringify(r.nativeSummary)}`);
    if (typeof f.json === 'string') writeOut(resolve(ctx.cwd, f.json), r);
    ctx.result = r;
    return 0;
  }
  if (sub === 'search') {
    const idx = loadIndex(project);
    if (!idx) return ctx.fail('no index: run "tux unreal index" first');
    const list = searchIndex(idx, typeof f.query === 'string' ? f.query : '', f.limit ? Number(f.limit) : 50);
    for (const x of list) ctx.log(`${x.kind.padEnd(6)} ${x.name}  ${x.path || x.file + ':' + x.line}`);
    ctx.result = list;
    return 0;
  }
  if (sub === 'provenance-plan') {
    if (typeof f.out !== 'string') return ctx.fail('--out <file.json> is required');
    const plan = provenancePlan(project);
    const out = resolve(ctx.cwd, f.out);
    writeOut(out, plan);
    ctx.log(`provenance plan: ${plan.summary.items} item(s), ${plan.summary.found} resolved in the index -> ${out}`);
    ctx.result = plan;
    return 0;
  }
  ctx.log(usage);
  return sub ? ctx.fail(`unknown subcommand "${sub}"`) : 2;
}
