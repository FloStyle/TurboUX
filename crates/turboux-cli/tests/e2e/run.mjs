// End-to-end proof of the turboux binary against the JavaScript reference (tux/).
//
// Runs the pipeline of steps.json twice, each on its own copy of a project: once with
// `node tux/bin/tux.mjs`, once with the turboux binary. Then compares every file of the two
// trees and the output of every step, after the normalization below, and prints a table.
//
//   node crates/turboux-cli/tests/e2e/run.mjs [--project <dir>] [--bin <turboux>] [--expected] [--keep]
//
// --project   default examples/live-demo; the private project: --project "$TURBOUX_PRIVATE_PROJECT"
// --bin       default target/release/turboux(.exe); build it with `cargo build --release -p turboux-cli`
// --expected  write tests/expected/e2e/ from the reference run (demo only; the cargo test
//             tests/e2e.rs compares turboux with it, with no Node)
// --keep      keep the work folder
//
// The project is COPIED; the original is never written. Normalization (docs/turboux-cli.md):
//  1. the work folder of the run, in every spelling (native, forward slashes, JSON-escaped,
//     HTML-escaped) -> ROOT, and "\" or "\\" after ROOT -> "/";
//  2. an ISO date-time, or a "YYYY-MM-DD HH:MM" UTC date of a page, inside the time window of
//     the run -> DATE (dates read from data stay);
//  3. "tux X.Y.Z" and "turboux X.Y.Z" -> TOOL; at the start of an error line, "tux " and
//     "turboux " -> "TOOL ";
//  4. durations: `"ms": N` -> `"ms": 0`, "N ms" and "(N s)" -> "N ms" and "(N s)" (wall time
//     is not a result);
//  5. in a build log, "size N bytes (...), sha256 H" -> "size SIZE, sha256 SHA": the page
//     carries the date and the tool name (rules 2 and 3), and the page itself is compared;
//  6. `.turboux/write.lock` is left out: the turboux storage keeps its lock file (the
//     folder is ignored in a project), the reference has none.
// A binary file (not UTF-8, or with a NUL byte) is compared byte for byte.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../..');
const argv = process.argv.slice(2);
const flag = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt; };
const has = name => argv.includes(`--${name}`);
const project = resolve(flag('project', join(root, 'examples/live-demo')));
const exe = process.platform === 'win32' ? 'turboux.exe' : 'turboux';
const bin = resolve(flag('bin', join(root, 'target/release', exe)));
const steps = JSON.parse(readFileSync(join(here, 'steps.json'), 'utf8')).steps;
if (!existsSync(bin)) { console.error(`no binary at ${bin}: cargo build --release -p turboux-cli`); process.exit(2); }

// A folder with a space and "&": the paths of the run take the same route as a user path.
const work = mkdtempSync(join(realpathSync.native(tmpdir()), 'turboux e2e & run-'));

function screensOf(proj) {
  const flow = JSON.parse(readFileSync(join(proj, 'flow.json'), 'utf8'));
  return (flow.screens || []).map(s => s.id);
}

function pageOf(proj) {
  const m = JSON.parse(readFileSync(join(proj, 'project.json'), 'utf8'));
  const p = m.source && m.source.path;
  if (p && existsSync(p)) return resolve(p);
  return join(proj, 'source', m.source.file);
}

function gameReadable(proj) {
  const m = JSON.parse(readFileSync(join(proj, 'project.json'), 'utf8'));
  const r = m.game && m.game.root;
  try { return !!r && statSync(r).isDirectory() && readdirSync(r).length >= 0; } catch { return false; }
}

// Every file of a tree: relative path (with "/") -> { size, mtimeMs }.
function snapshot(dir, base = dir, out = new Map()) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name);
    if (e.isDirectory()) snapshot(f, base, out);
    else if (e.isFile()) { const s = statSync(f); out.set(relative(base, f).split(sep).join('/'), `${s.size}:${s.mtimeMs}`); }
  }
  return out;
}

const OPS = {
  'inject-raw-value'(ctx) {
    const dir = join(ctx.proj, 'styles');
    const css = readdirSync(dir).filter(f => f.endsWith('.css')).sort()[0];
    ctx.injected = { file: join(dir, css), bytes: readFileSync(join(dir, css)) };
    writeFileSync(ctx.injected.file, Buffer.concat([ctx.injected.bytes, Buffer.from('\n.turboux-e2e-injected { color: #12345a; }\n')]));
  },
  'undo-raw-value'(ctx) { writeFileSync(ctx.injected.file, ctx.injected.bytes); },
  'shift-geometry'(ctx) {
    const flow = JSON.parse(readFileSync(join(ctx.proj, 'flow.json'), 'utf8'));
    const state = flow.screens[0].states[0];
    const file = join(ctx.proj, 'golden', `${state}.geom.json`);
    const g = JSON.parse(readFileSync(file, 'utf8'));
    const e = g.elements.find(x => x.id && Array.isArray(x.rect));
    e.rect[0] += 3.5;
    e.text = (e.text || '') + ' (e2e)';
    writeFileSync(file, JSON.stringify(g, null, 1));
  },
};

function expand(s, ctx, screen) {
  return s.replaceAll('{PROJ}', ctx.proj).replaceAll('{OUT}', ctx.out).replaceAll('{PAGE}', ctx.page)
    .replaceAll('{FIRST_SCREEN}', ctx.screens[0]).replaceAll('{SCREEN}', screen ?? '');
}

function runAll(impl) {
  const base = join(work, impl);
  const ctx = { base, proj: join(base, 'proj'), out: join(base, 'out'), steps: [] };
  mkdirSync(ctx.out, { recursive: true });
  cpSync(project, ctx.proj, { recursive: true });
  ctx.page = pageOf(ctx.proj);
  ctx.screens = screensOf(ctx.proj);
  ctx.start = Date.now();
  let prev = snapshot(base);
  for (const st of steps) {
    const list = st.each === 'screen' ? ctx.screens : [null];
    for (const screen of list) {
      const name = expand(st.name, ctx, screen);
      if (st.unlessExists && existsSync(expand(st.unlessExists, ctx, screen))) continue;
      if (st.ifGame && !gameReadable(ctx.proj)) continue;
      const rec = { name, ms: 0, code: null, stdout: '', stderr: '', changed: [] };
      const t0 = process.hrtime.bigint();
      if (st.op) OPS[st.op](ctx);
      else {
        const args = st.args.map(a => expand(a, ctx, screen));
        const r = impl === 'ref'
          ? spawnSync(process.execPath, [join(root, 'tux/bin/tux.mjs'), ...args], { cwd: root, maxBuffer: 1 << 30 })
          : spawnSync(bin, args, { cwd: root, maxBuffer: 1 << 30 });
        rec.code = r.status;
        rec.stdout = r.stdout.toString('utf8');
        rec.stderr = r.stderr.toString('utf8');
        rec.args = args;
      }
      rec.ms = Number(process.hrtime.bigint() - t0) / 1e6;
      if (st.samePage) rec.samePage = Buffer.compare(readFileSync(expand(st.samePage, ctx, screen)), readFileSync(ctx.page)) === 0;
      const now = snapshot(base);
      for (const [f, v] of now) if (prev.get(f) !== v) rec.changed.push(f);
      prev = now;
      ctx.steps.push(rec);
      mkdirSync(join(ctx.base, 'log'), { recursive: true });
    }
  }
  ctx.end = Date.now();
  // Step logs are part of the compared tree.
  for (const r of ctx.steps) {
    writeFileSync(join(ctx.base, 'log', `${r.name}.txt`), `exit ${r.code}\n--- stdout\n${r.stdout}--- stderr\n${r.stderr}`);
  }
  return ctx;
}

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function rootForms(base) {
  const forms = new Set();
  for (const f of [base, base.split(sep).join('/')]) {
    forms.add(f); forms.add(JSON.stringify(f).slice(1, -1)); forms.add(esc(f)); forms.add(esc(JSON.stringify(f).slice(1, -1)));
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

const ISO = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z/g;
const MINUTE = /\b\d{4}-\d\d-\d\d \d\d:\d\d\b/g;
function normalize(buf, ctx, isLog) {
  let s;
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return buf; }
  if (s.includes('\0')) return buf;
  for (const f of rootForms(ctx.base)) s = s.split(f).join('ROOT');
  // Separators after ROOT as "/", so the expected files hold on Windows and Unix.
  s = s.replace(/ROOT[^\s"'<>|)`*]*/g, m => m.replace(/\\\\|\\/g, '/'));
  s = s.replace(/\b(?:tux|turboux) \d+\.\d+\.\d+\b/g, 'TOOL');
  s = s.replace(ISO, m => { const t = Date.parse(m); return t >= ctx.start - 2000 && t <= ctx.end + 2000 ? 'DATE' : m; });
  // The pages also print the date of the run to the minute, in UTC ("2026-12-04 10:28").
  s = s.replace(MINUTE, m => { const t = Date.parse(m.replace(' ', 'T') + 'Z'); return t >= ctx.start - 62000 && t <= ctx.end + 2000 ? 'DATE' : m; });
  s = s.replace(/"ms": \d+(?:\.\d+)?/g, '"ms": 0').replace(/\b\d+(?:\.\d+)? ms\b/g, 'N ms').replace(/\b\d+(?:\.\d+)? s\)/g, 'N s)');
  s = s.replace(/size \d+ bytes \([^)]*\), sha256 [0-9a-f]{64}/g, 'size SIZE, sha256 SHA');
  if (isLog) s = s.replace(/^(tux|turboux) /gm, 'TOOL ');
  return Buffer.from(s, 'utf8');
}

function treeOf(ctx) {
  const files = new Map();
  for (const f of snapshot(ctx.base).keys()) if (!f.endsWith('.turboux/write.lock')) files.set(f, normalize(readFileSync(join(ctx.base, f)), ctx, f.startsWith('log/')));
  return files;
}

console.log(`project: ${project === resolve(root, 'examples/live-demo') ? 'examples/live-demo' : '(private project, path not printed)'}`);
console.log(`work folder: ${work}`);
const ref = runAll('ref');
const rust = runAll('rust');
const A = treeOf(ref), B = treeOf(rust);
const all = new Set([...A.keys(), ...B.keys()]);
const diff = new Set();
for (const f of all) { const a = A.get(f), b = B.get(f); if (!a || !b || Buffer.compare(a, b) !== 0) diff.add(f); }

// Table: per step, the files it changed (in either run) and its log.
const rows = [];
let totalRef = 0, totalRust = 0;
for (let i = 0; i < ref.steps.length; i++) {
  const r = ref.steps[i], t = rust.steps[i] || { changed: [], ms: 0 };
  const files = [...new Set([...r.changed, ...t.changed, `log/${r.name}.txt`])];
  const bad = files.filter(f => diff.has(f));
  totalRef += r.ms; totalRust += t.ms;
  const extra = r.samePage === undefined ? '' : r.samePage && t.samePage ? ', exact == page' : ', EXACT DIFFERS FROM PAGE';
  rows.push(`| ${r.name} | ${r.code ?? 'op'} / ${t.code ?? 'op'} | ${files.length} | ${bad.length ? 'DIFF ' + bad.length : 'equal'}${extra} | ${r.ms.toFixed(0)} | ${t.ms.toFixed(0)} |`);
}
console.log('\n| step | exit ref / turboux | files | result | ref ms | turboux ms |\n|---|---|---|---|---|---|');
console.log(rows.join('\n'));
console.log(`| total | | ${all.size} | ${diff.size ? 'DIFF ' + diff.size : 'equal'} | ${totalRef.toFixed(0)} | ${totalRust.toFixed(0)} |`);
if (diff.size) {
  console.log('\nFiles that differ (first 40):');
  for (const f of [...diff].slice(0, 40)) console.log(`  ${f}${A.has(f) ? '' : ' (only turboux)'}${B.has(f) ? '' : ' (only reference)'}`);
}

if (has('expected')) {
  // The expected files of the cargo test: every file of the reference tree that is not an
  // unchanged copy of the demo, as text or as a hash.
  const exp = join(root, 'crates/turboux-cli/tests/expected/e2e');
  rmSync(exp, { recursive: true, force: true });
  mkdirSync(join(exp, 'tree'), { recursive: true });
  const manifest = {};
  for (const f of [...A.keys()].sort()) {
    const inProj = f.startsWith('proj/') ? join(project, f.slice(5)) : null;
    const a = A.get(f);
    if (inProj && existsSync(inProj) && Buffer.compare(readFileSync(inProj), readFileSync(join(ref.base, f))) === 0) { manifest[f] = 'same'; continue; }
    if (f === 'out/exact.html' && ref.steps.find(s => s.name === 'build-exact').samePage) { manifest[f] = 'page'; continue; }
    let isText = true;
    try { new TextDecoder('utf-8', { fatal: true }).decode(a); if (a.includes(0)) isText = false; } catch { isText = false; }
    // Large text files are kept as a hash of the normalized text: the repository stays small.
    if (isText && a.length <= 32768) { const t = join(exp, 'tree', f); mkdirSync(dirname(t), { recursive: true }); writeFileSync(t, a); manifest[f] = 'text'; }
    else manifest[f] = 'sha256:' + createHash('sha256').update(a).digest('hex');
  }
  writeFileSync(join(exp, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');
  // `turboux help <command>` prints the help of the reference with the name of the binary.
  const hdir = join(root, 'crates/turboux-cli/tests/expected/help');
  rmSync(hdir, { recursive: true, force: true });
  mkdirSync(hdir, { recursive: true });
  for (const f of readdirSync(join(root, 'tux/commands')).filter(f => f.endsWith('.mjs'))) {
    const name = f.slice(0, -4);
    const r = spawnSync(process.execPath, [join(root, 'tux/bin/tux.mjs'), 'help', name], { cwd: root, encoding: 'utf8' });
    writeFileSync(join(hdir, `${name}.txt`), r.stdout.replace(/^( {2})?tux /gm, '$1turboux ').replace('(tux help', '(turboux help'));
  }
  console.log(`\nexpected files written: ${Object.keys(manifest).length} paths`);
}

if (!has('keep')) rmSync(work, { recursive: true, force: true });
process.exitCode = diff.size ? 1 : 0;
