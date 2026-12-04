// tux freeze: freeze the measured contract of one screen as a numbered revision (SPEC section 12).
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadProject, toolVersion } from '../lib/project.mjs';
import { loadIdMaps, elementsForScreen } from '../lib/id-map.mjs';
import { openGolden, writeAsciiJson, escMd, fmtRect } from '../lib/geom-util.mjs';
import { buildContract, statesOfScreen, diffContracts, diffMarkdown, packMarkdown, compareNative } from '../lib/contract.mjs';
import { buildAssetIndex } from '../lib/asset-index.mjs';
import { lintProject } from '../lib/lint-engine.mjs';
import { loadStates } from '../lib/golden-config.mjs';
import { loadSpec, measureIntents, mergeSpec, elementTokens, contractBindings, SPEC_FILE } from '../lib/screen-spec.mjs';
import { loadTokens } from '../lib/tokens.mjs';
import { resolveBindings } from '../lib/unreal.mjs';
import { writeRevisioned } from '../lib/project-write.mjs';

export const describe = 'Freeze the measured contract of a screen (revision, pack, pictures), diff revisions, compare to a native layout';

export const usage = `tux freeze --project <dir> --screen <screen id> --golden <golden dir with element IDs> [--note "text"]
  Writes <project>/screens/<screen>/rev-<N>/ (contract.json, pack.md, <state>.png, diff.md from N-1)
  and latest.json. Refuses (exit 1) when nothing changed since the last revision.
  Contract version 2 adds: spec (Data, Input intents, Focus from screens/<screen>/screen.json, intents
  measured from the action bar with rules/navigation.json), bindings (bindings/unreal.json, resolved)
  and tokens (token name of each style value, tokens/tokens.json). screen.json is updated when the
  measured intents change (authored fields are kept).
tux freeze diff --project <dir> --screen <screen id> [--from N] [--to M] [--out file.md]
tux freeze list --project <dir>
tux freeze compare --contract <contract.json> --native <geom.json> --bindings <file> [--state <id>] [--tolerance 1] [--out file.md]`;

const screenDir = (project, screen) => join(project.dir, 'screens', screen);
const readJson = f => JSON.parse(readFileSync(f, 'utf8'));

export function revisions(project, screen) {
  const d = screenDir(project, screen);
  if (!existsSync(d)) return [];
  return readdirSync(d).map(n => /^rev-(\d+)$/.exec(n)).filter(Boolean).map(m => Number(m[1])).sort((a, b) => a - b);
}
const loadRev = (project, screen, n) => readJson(join(screenDir(project, screen), `rev-${n}`, 'contract.json'));

export async function run(args, ctx) {
  const sub = args._[0];
  if (sub === 'compare') return compare(args, ctx);
  const f = args.flags;
  if (typeof f.project !== 'string') { ctx.log(usage); return ctx.fail('--project <dir> is required'); }
  const project = loadProject(resolve(ctx.cwd, f.project));
  if (sub === 'list') return list(project, ctx);
  if (sub === 'diff') return diff(project, args, ctx);
  if (sub) { ctx.log(usage); return ctx.fail(`unknown subcommand "${sub}"`); }
  return freeze(project, args, ctx);
}

async function freeze(project, args, ctx) {
  const f = args.flags;
  const screen = f.screen;
  if (typeof screen !== 'string' || !/^[A-Za-z0-9._-]+$/.test(screen)) return ctx.fail('--screen <screen id> is required (letters, digits, . _ -)');
  if (typeof f.golden !== 'string') return ctx.fail('--golden <dir> is required: capture it first with "tux golden capture" (the project ID maps add the element IDs)');
  const golden = openGolden(resolve(ctx.cwd, f.golden));
  const maps = loadIdMaps(project.dir, project.ids || 'ids');
  if (!maps.some(m => m.screen === screen && !m.shared)) return ctx.fail(`no ID map for screen "${screen}" (screens: ${maps.filter(m => !m.shared).map(m => m.screen).join(', ')})`);
  const stateIds = statesOfScreen(golden, screen);
  if (!stateIds.length) return ctx.fail(`no state of ${golden.dir} shows screen "${screen}" (geometry idScreens). Was the golden set captured with the ID maps?`);
  let titles = {};
  try { titles = Object.fromEntries(loadStates(join(project.dir, project.states || 'states.json')).states.map(s => [s.id, s.title || ''])); } catch { /* titles are optional */ }
  const lint = await lintProject({ projectDir: project.dir, goldenDir: golden.dir });
  const inScreen = new Set(stateIds);
  const findings = lint.findings.filter(x => x.state && inScreen.has(x.state));
  const lintCounts = {};
  for (const x of findings) lintCounts[x.rule] = (lintCounts[x.rule] || 0) + 1;
  const revs = revisions(project, screen);
  const prevN = revs.length ? revs[revs.length - 1] : 0;
  const assetIndex = buildAssetIndex(project.dir);
  const contract = buildContract({
    screen, maps, golden, stateIds, stateTitles: titles, provenance: lint.ctx.provenance, assetIndex,
    lintCounts, revision: prevN + 1, tool: toolVersion(ctx.toolDir),
  });
  if (typeof f.note === 'string') contract.note = f.note;
  // Screen spec (live-contract.md 9.5): measured intents merged with the authored part of screen.json.
  const spec = specFor(project, screen, golden, stateIds, assetIndex, ctx, !!f['dry-run']);
  contract.version = 2;
  contract.spec = { revision: spec.revision, data: spec.data || [], intents: spec.intents || [], focus: spec.focus || null, dependencies: spec.dependencies || [], reviewer: spec.reviewer || null };
  const bindingsFile = join(project.dir, 'bindings', 'unreal.json');
  const bindings = existsSync(bindingsFile) ? readJson(bindingsFile) : null;
  let resolved = null;
  try { resolved = bindings ? resolveBindings(project, { bindings }) : null; } catch (e) { ctx.log(`  warning: bindings not resolved: ${e.message}`); }
  contract.bindings = contractBindings(contract, resolved, bindings);
  contract.tokens = elementTokens(contract, loadTokens(project.dir));
  let changes = null;
  if (prevN) {
    const prev = loadRev(project, screen, prevN);
    changes = diffContracts(prev, contract);
    if (!changes.length) { ctx.log(`nothing changed since rev-${prevN}: no new revision`); return 1; }
  }
  const dir = join(screenDir(project, screen), `rev-${contract.revision}`);
  if (existsSync(dir)) return ctx.fail(`${dir} exists: a revision is never changed`);
  mkdirSync(dir, { recursive: true });
  for (const s of stateIds) if (existsSync(golden.png(s))) copyFileSync(golden.png(s), join(dir, `${s}.png`));
  writeAsciiJson(join(dir, 'contract.json'), contract);
  const ids = new Set(elementsForScreen(maps, screen).filter(e => !e.shared).map(e => e.id));
  const feedback = readFeedback(project).filter(c => c.status === 'open' && (ids.has(c.elementId) || String(c.elementId).startsWith(screen + '.')));
  if (changes) writeFileSync(join(dir, 'diff.md'), diffMarkdown(changes, loadRev(project, screen, prevN), contract));
  writeFileSync(join(dir, 'pack.md'), packMarkdown(contract, { findings, feedback, diff: changes, projectTitle: project.title }));
  writeAsciiJson(join(screenDir(project, screen), 'latest.json'), { screen, revision: contract.revision, date: contract.date, path: `rev-${contract.revision}` });
  ctx.log(`frozen ${screen} rev-${contract.revision}: ${stateIds.length} states, ${contract.elements.length} element IDs, ${contract.assets.length} assets, ${contract.spec.intents.length} intents, ${contract.bindings ? contract.bindings.coverage.bound + ' bound' : 'no bindings'}, tokens ${contract.tokens ? contract.tokens.onToken + ' on / ' + contract.tokens.offToken + ' off' : '-'}, lint ${JSON.stringify(lintCounts)}${changes ? `, ${changes.length} changes since rev-${prevN}` : ''} -> ${dir}`);
  ctx.result = { dir, contract, changes };
  return 0;
}

// Measured intents of the action bar merged with screen.json. screen.json is written (revision + 1,
// journal line) only when its measured intents changed, so the authored fields are never touched.
function specFor(project, screen, golden, stateIds, assetIndex, ctx, dry) {
  const navFile = join(project.dir, project.rules || 'rules', 'navigation.json');
  const nav = existsSync(navFile) ? readJson(navFile) : null;
  // A translated state (second state of a rules/strings.json pair) shows the same prompts with other
  // labels: it would give a second intent for each action, so it is not measured.
  const strFile = join(project.dir, project.rules || 'rules', 'strings.json');
  const translated = new Set(existsSync(strFile) ? ((readJson(strFile).pairs) || []).map(p => p && p[1]).filter(Boolean) : []);
  const measured = nav ? measureIntents(golden, stateIds.filter(s => !translated.has(s)), nav, assetIndex) : [];
  const cur = loadSpec(project.dir, screen);
  const merged = mergeSpec(cur, measured);
  const before = JSON.stringify((cur && cur.intents) || []);
  if (!dry && before !== JSON.stringify(merged.intents)) {
    const out = writeRevisioned(project.dir, `screens/${screen}/${SPEC_FILE}`, merged, { expectedRevision: cur && Number.isInteger(cur.revision) ? cur.revision : 0, actor: 'tux freeze', op: 'spec.intents', summary: `${screen}: ${measured.length} measured intent(s)` });
    ctx.log(`  ${SPEC_FILE}: revision ${out.revision}, ${merged.intents.length} intent(s) (${measured.length} measured)`);
    return out;
  }
  return merged;
}

function writeOut(file, text) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); }

function readFeedback(project) {
  const d = join(project.dir, 'feedback');
  if (!existsSync(d)) return [];
  const out = [];
  for (const file of readdirSync(d).filter(n => n.endsWith('.json'))) {
    try { const doc = readJson(join(d, file)); for (const c of doc.comments || []) out.push({ ...c, author: c.author || doc.author || 'anonymous' }); } catch { /* a broken file is reported by tux feedback list */ }
  }
  return out;
}

function diff(project, args, ctx) {
  const f = args.flags;
  if (typeof f.screen !== 'string') return ctx.fail('--screen <screen id> is required');
  const revs = revisions(project, f.screen);
  if (revs.length < 1) return ctx.fail(`no revision for ${f.screen}`);
  const to = f.to !== undefined ? Number(f.to) : revs[revs.length - 1];
  const from = f.from !== undefined ? Number(f.from) : revs.filter(n => n < to).pop();
  if (!from || !revs.includes(from) || !revs.includes(to)) return ctx.fail(`need two revisions (have: ${revs.join(', ')})`);
  const a = loadRev(project, f.screen, from), b = loadRev(project, f.screen, to);
  const changes = diffContracts(a, b);
  const md = diffMarkdown(changes, a, b);
  if (typeof f.out === 'string') { writeOut(resolve(ctx.cwd, f.out), md); ctx.log(`${changes.length} change(s) -> ${resolve(ctx.cwd, f.out)}`); }
  else ctx.log(md);
  ctx.result = { changes };
  return 0;
}

function list(project, ctx) {
  const root = join(project.dir, 'screens');
  const screens = existsSync(root) ? readdirSync(root).filter(n => existsSync(join(root, n, 'latest.json'))).sort() : [];
  for (const s of screens) {
    const latest = readJson(join(root, s, 'latest.json'));
    const c = loadRev(project, s, latest.revision);
    ctx.log(`${s.padEnd(20)} rev ${latest.revision} (${revisions(project, s).join(',')})  ${latest.date}  ${c.states.length} states, ${c.elements.length} IDs, ${c.assets.length} assets`);
  }
  ctx.log(`${screens.length} frozen screen(s)`);
  return 0;
}

function compare(args, ctx) {
  const f = args.flags;
  for (const k of ['contract', 'native', 'bindings']) if (typeof f[k] !== 'string') return ctx.fail(`--${k} <file> is required`);
  const contract = readJson(resolve(ctx.cwd, f.contract));
  const native = readJson(resolve(ctx.cwd, f.native));
  const bindings = readJson(resolve(ctx.cwd, f.bindings));
  const tol = f.tolerance !== undefined ? Number(f.tolerance) : 1;
  const r = compareNative(contract, native, bindings, { state: typeof f.state === 'string' ? f.state : null, tolerance: tol });
  const L = [`# Contract against native layout: ${contract.screen} rev ${contract.revision}`, '',
    `State \`${r.state}\`. Native file \`${escMd(f.native)}\`. Bindings \`${escMd(f.bindings)}\`. Tolerance ${tol} px.`, '',
    '| Element ID | Native widget | Contract rect | Native rect | Delta (x, y, w, h) | Verdict | Binding note | Native evidence |', '|---|---|---|---|---|---|---|---|'];
  for (const x of r.rows) L.push(`| \`${x.id}\` | \`${escMd(x.native)}\` | ${fmtRect(x.contract)} | ${fmtRect(x.nativeRect)} | ${x.delta ? x.delta.map(d => (d === null ? '?' : d)).join(', ') : '-'} | ${x.verdict} | ${escMd(x.note || '-')} | ${escMd(x.evidence || '-')} |`);
  const n = v => r.rows.filter(x => x.verdict.startsWith(v)).length;
  L.push('', `${r.rows.length} binding(s): ${n('match')} match, ${n('differs')} differ, ${n('missing in native')} missing in native, ${n('missing in contract')} missing in contract.`, '');
  const md = L.join('\n');
  if (typeof f.out === 'string') writeOut(resolve(ctx.cwd, f.out), md);
  ctx.log(md);
  ctx.result = r;
  return 0;
}
