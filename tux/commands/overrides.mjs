// tux overrides: override records to source changes (live-contract.md 9.3).
//   list    each record with its target, selector, change and the source lines to edit
//   verify  prove that the source now gives what the records asked for, with no regression
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadProject, loadSideData } from '../lib/project.mjs';
import { loadIdMaps } from '../lib/id-map.mjs';
import { openGolden, escMd } from '../lib/geom-util.mjs';
import { parseList } from '../lib/args.mjs';
import { validateOverrides, applyWrite, selectorFor } from '../lib/overrides.mjs';
import { recordNeedles, sourceHints, changeText, withRecords } from '../lib/override-source.mjs';
import { stateScreenMap } from '../lib/components.mjs';
import { readJsonFile, writeRevisioned } from '../lib/project-write.mjs';
import { servePages, PASS_HTTP_PORTS, PASS_CDP_PORTS } from '../lib/page-server.mjs';
import { resolveConfig, loadStates, selectStates } from '../lib/golden-config.mjs';
import { capture } from '../lib/golden-capture.mjs';
import { compareDirs } from '../lib/golden-compare.mjs';
import { buildHtml } from './build.mjs';

export const describe = 'Override records to source: list with source hints, verify a source change (A/B capture, regression)';
export const usage = `tux overrides list --project <dir> [--status pending|requested|proposed|...] [--golden <dir>] [--md <file>] [--json <file>]
  Per record: target, selector, screen, state, change, and the files and lines of styles/ and modules/
  that hold the classes or the text of the target (source hints).
tux overrides verify --project <dir> --records <id,id> [--golden <dir>] [--regression all|none|<state,prefix*>]
    [--out <dir>] [--close] [--http-port N] [--cdp-port N]
  (A) captures the states of the records from a build WITH these records, (B) the same states from a
  build with --no-overrides (the edited source). A and B must be equal (geometry and pixels).
  (C) the other states of B against the golden set (default <project>/golden): a difference is a regression.
  Exit 0 only when both hold. --close then removes the records (revision + 1, journal line).`;

const ports = (v, def) => (v === undefined || v === true ? def : parseList(String(v)).map(Number));

function loadDoc(project) {
  const f = join(project.dir, 'overrides.json');
  const raw = readJsonFile(f, { version: 1, revision: 0, records: [] });
  return { raw, ...validateOverrides(raw) };
}

export async function run(args, ctx) {
  const sub = args._[0];
  const f = args.flags;
  if (typeof f.project !== 'string') { ctx.log(usage); return ctx.fail('--project <dir> is required'); }
  const project = loadProject(resolve(ctx.cwd, f.project));
  if (sub === 'list') return list(project, f, ctx);
  if (sub === 'verify') return verify(project, f, ctx);
  ctx.log(usage);
  return ctx.fail(sub ? `unknown subcommand "${sub}"` : 'missing subcommand');
}

// Golden geometry of the record: its state, else the first state of its screen that shows the target.
function geomFor(golden, rec, stateScreen) {
  if (!golden) return null;
  if (rec.state && golden.ids.includes(rec.state)) return golden.geom(rec.state);
  const cands = golden.ids.filter(s => !rec.screen || stateScreen.get(s) === rec.screen);
  for (const s of cands) { const g = golden.geom(s); if ((g.elements || []).some(e => rec.target && e.id === rec.target.id)) return g; }
  return cands.length ? golden.geom(cands[0]) : null;
}

function list(project, f, ctx) {
  const { doc, errors } = loadDoc(project);
  const maps = loadIdMaps(project.dir, project.ids || 'ids');
  const side = loadSideData(project);
  const gdir = typeof f.golden === 'string' ? resolve(ctx.cwd, f.golden) : join(project.dir, 'golden');
  const golden = existsSync(join(gdir, 'index.json')) ? openGolden(gdir) : null;
  const stateScreen = stateScreenMap(project.dir);
  const stage = project.stage.selector;
  const recs = doc.records.filter(r => !f.status || f.status === true || r.status === f.status);
  const rows = recs.map(r => {
    const { needles, element, selector } = recordNeedles(r, { idMaps: maps, geom: geomFor(golden, r, stateScreen), stage });
    return {
      id: r.id, status: r.status, op: r.op || 'set', target: r.target, screen: r.screen, state: r.state, author: r.author, date: r.date, note: r.note,
      selector: selectorFor(r, { idMaps: side.ids, stage }), mapSelector: selector, change: changeText(r),
      element: element ? { path: element.path, cls: element.cls, rect: element.rect, text: element.text } : null,
      hints: sourceHints(project.dir, needles),
    };
  });
  for (const e of errors) ctx.log(`warning: overrides.json ${e}`);
  for (const r of rows) {
    ctx.log(`${r.id} [${r.status}] ${r.target.id || r.target.path} ${r.screen || '-'}/${r.state || '*'}: ${r.change}`);
    ctx.log(`    selector ${r.selector || '(none)'}`);
    for (const h of r.hints) for (const x of h.hits.slice(0, 3)) ctx.log(`    ${h.kind} ${h.value}: ${x.file}:${x.line}  ${x.text.trim().slice(0, 90)}`);
  }
  ctx.log(`${rows.length} record(s)${f.status && f.status !== true ? ` with status ${f.status}` : ''} of ${doc.records.length}, overrides revision ${doc.revision}`);
  if (typeof f.json === 'string') { writeFileSync(resolve(ctx.cwd, f.json), JSON.stringify({ version: 1, revision: doc.revision, records: rows }, null, 1) + '\n'); }
  if (typeof f.md === 'string') writeFileSync(resolve(ctx.cwd, f.md), listMarkdown(project, doc, rows));
  ctx.result = { rows };
  return 0;
}

function listMarkdown(project, doc, rows) {
  const L = [`# Override records to source: ${escMd(project.title)}`, '', `Overrides revision ${doc.revision}. ${rows.length} record(s).`,
    'Each record is a request for a source change. Make the change in the files below, run `tux overrides verify --records <id> --close`, then the record goes.', ''];
  for (const r of rows) {
    L.push(`## ${r.id}: \`${escMd(r.target.id || r.target.path)}\``, '');
    L.push(`- Status: ${r.status}. Screen: ${escMd(r.screen || '-')}. State: ${escMd(r.state || 'all states')}. Author: ${escMd(r.author || '-')}, ${escMd(String(r.date || '').slice(0, 10))}.`);
    L.push(`- Change: ${escMd(r.change)}.`);
    L.push(`- Selector: \`${escMd(r.selector || '-')}\`.`);
    if (r.element) L.push(`- Golden element: \`${escMd(r.element.path)}\`, classes \`${escMd(r.element.cls || '-')}\`, rect [${(r.element.rect || []).join(', ')}].`);
    if (r.note) L.push(`- Note: ${escMd(r.note)}`);
    L.push('', '| Needle | Hits | First places |', '|---|---|---|');
    for (const h of r.hints) L.push(`| ${h.kind} \`${escMd(h.value)}\` | ${h.total} | ${h.hits.slice(0, 4).map(x => `\`${x.file}:${x.line}\``).join(', ') || '-'} |`);
    L.push('');
  }
  return L.join('\n');
}

// States that a record changes: its state, else the states of its screen, else the states that show the target.
// A record for all states (state null) applies wherever its target is: the states of its screen AND every
// other state whose geometry has the target ID (a shared tab row, for example). Leaving those out made
// a correct source change look like a regression in them.
function affectedStates(rec, golden, stateScreen) {
  if (rec.state) return [rec.state];
  const own = rec.screen ? golden.ids.filter(s => stateScreen.get(s) === rec.screen) : [];
  const hit = rec.target && rec.target.id ? golden.ids.filter(s => (golden.geom(s).elements || []).some(e => e.id === rec.target.id)) : [];
  return [...new Set([...own, ...hit])];
}

// Copy a subset of a golden folder, so compareDirs sees the same state list on both sides.
function subsetGolden(src, ids, out) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const idx = JSON.parse(readFileSync(join(src, 'index.json'), 'utf8'));
  idx.states = (idx.states || []).filter(s => ids.includes(s.id));
  writeFileSync(join(out, 'index.json'), JSON.stringify(idx));
  for (const id of ids) for (const ext of ['.geom.json', '.png']) if (existsSync(join(src, id + ext))) copyFileSync(join(src, id + ext), join(out, id + ext));
}

async function verify(project, f, ctx) {
  const ids = parseList(f.records);
  if (!ids.length) return ctx.fail('--records <id,id> is required');
  const { raw, doc } = loadDoc(project);
  const recs = ids.map(id => doc.records.find(r => r.id === id));
  const missing = ids.filter((id, i) => !recs[i]);
  if (missing.length) return ctx.fail(`no valid record ${missing.join(', ')} in overrides.json`);
  const gdir = typeof f.golden === 'string' ? resolve(ctx.cwd, f.golden) : join(project.dir, 'golden');
  if (!existsSync(join(gdir, 'index.json'))) return ctx.fail(`no golden set in ${gdir}`);
  const golden = openGolden(gdir);
  const stateScreen = stateScreenMap(project.dir);
  const affected = [...new Set(recs.flatMap(r => affectedStates(r, golden, stateScreen)))];
  if (!affected.length) return ctx.fail('no golden state shows the records');
  const cfg = resolveConfig({ project: project.dir });
  const all = loadStates(cfg.statesFile).states;
  const reg = f.regression === undefined || f.regression === true ? 'all' : String(f.regression);
  let others = reg === 'none' ? [] : (reg === 'all' ? all : selectStates(all, parseList(reg))).map(s => s.id).filter(id => !affected.includes(id) && golden.ids.includes(id));
  const out = typeof f.out === 'string' ? resolve(ctx.cwd, f.out) : join(project.dir, '.turboux', 'verify', ids.join('_').slice(0, 60));
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const warn = m => ctx.log(`  warning: ${m}`);
  const B = buildHtml(project, { mode: 'dev', toolDir: ctx.toolDir, overlay: false, overrides: false, golden: gdir, warn }).html;
  const A = withRecords(B, project, recs).html;
  ctx.log(`verify ${ids.join(', ')}: ${affected.length} affected state(s) (${affected.slice(0, 6).join(', ')}${affected.length > 6 ? ', ...' : ''}), regression ${others.length} state(s)`);
  const pass = { a: null, b: null };
  const statesOf = list => all.filter(s => list.includes(s.id));
  const cdp = ports(f['cdp-port'], PASS_CDP_PORTS);
  const http = ports(f['http-port'], PASS_HTTP_PORTS);
  const runCapture = async (html, list, dir) => {
    const srv = await servePages({ pages: { '/index.html': html }, root: project.dir, allow: project.assetDirs, ports: http });
    try {
      let last;
      for (const port of cdp) {
        try { return await capture({ cfg, states: statesOf(list), src: { url: srv.url + 'index.html' }, outDir: dir, cdpPort: port, log: () => {} }); } catch (e) { last = e; if (!/browser exited|cannot open CDP|DevTools/i.test(String(e.message))) throw e; }
      }
      throw last;
    } finally { await srv.close(); }
  };
  const t0 = Date.now();
  pass.a = await runCapture(A, affected, join(out, 'A'));
  pass.b = await runCapture(B, [...affected, ...others], join(out, 'B'));
  ctx.log(`  captures: A ${pass.a.summary.ok}/${pass.a.summary.states}, B ${pass.b.summary.ok}/${pass.b.summary.states} in ${Math.round((Date.now() - t0) / 1000)} s`);
  // A against B on the affected states.
  subsetGolden(join(out, 'B'), affected, join(out, 'B-affected'));
  const ab = compareDirs(join(out, 'A'), join(out, 'B-affected'), { report: join(out, 'a-vs-b.html') });
  // B against the golden set on the other states.
  let reg2 = { ok: true, results: [], summary: { states: 0, ok: 0 } };
  if (others.length) {
    subsetGolden(gdir, others, join(out, 'golden-others'));
    subsetGolden(join(out, 'B'), others, join(out, 'B-others'));
    reg2 = compareDirs(join(out, 'golden-others'), join(out, 'B-others'), { report: join(out, 'regression.html') });
  }
  const show = (r, label) => {
    for (const x of r.results.filter(y => !y.ok)) {
      ctx.log(`  ${label} ${x.id}: ${x.notes.join('; ')}${x.geometry && !x.geometry.equal ? ` geometry ${x.geometry.count} diff` : ''}${x.pixels ? `, pixels ${x.pixels.different}` : ''}`);
      const gb = existsSync(join(out, 'B', x.id + '.geom.json')) ? JSON.parse(readFileSync(join(out, 'B', x.id + '.geom.json'), 'utf8')) : null;
      const idOf = p => { const e = gb && gb.elements.find(z => z.path === p); return e && e.id ? ` (${e.id})` : ''; };
      for (const d of (x.geometry && x.geometry.diffs || []).slice(0, 8)) ctx.log(`      ${d.kind}${d.prop ? ' ' + d.prop : ''} ${d.path || ''}${d.path ? idOf(d.path) : ''}: ${JSON.stringify(d.a)} -> ${JSON.stringify(d.b)}`);
    }
  };
  show(ab, 'A != B');
  show(reg2, 'REGRESSION');
  const ok = ab.ok && reg2.ok;
  // verify.json: the differences in a form that a panel can show (the job of the service reads it).
  const detail = r => r.results.filter(y => !y.ok).slice(0, 40).map(x => ({ id: x.id, notes: x.notes, pixels: x.pixels ? x.pixels.different : null,
    diffs: (x.geometry && x.geometry.diffs || []).slice(0, 8).map(d => `${d.kind}${d.prop ? ' ' + d.prop : ''} ${d.path || ''}: ${JSON.stringify(d.a)} -> ${JSON.stringify(d.b)}`.slice(0, 300)) }));
  writeFileSync(join(out, 'verify.json'), JSON.stringify({ version: 1, ok, records: ids, affected, others: others.length, ab: ab.summary, regression: reg2.summary, mismatches: detail(ab), regressions: detail(reg2) }, null, 1) + '\n');
  ctx.log(`${ok ? 'PASS' : 'FAIL'}: A = B on ${ab.summary.ok}/${ab.summary.states} affected state(s); ${reg2.summary.ok}/${reg2.summary.states} other state(s) equal to the golden set. Reports: ${join(out, 'a-vs-b.html')}${others.length ? ', ' + join(out, 'regression.html') : ''}`);
  ctx.result = { ok, affected, others, ab: ab.summary, regression: reg2.summary, out };
  if (!ok || !f.close) return ok ? 0 : 1;
  const next = applyWrite(raw, { remove: ids });
  if (next.errors.length) return ctx.fail(next.errors.join('; '));
  const w = writeRevisioned(project.dir, 'overrides.json', next.doc, { expectedRevision: Number.isInteger(raw.revision) ? raw.revision : 0, actor: 'tux overrides verify', op: 'overrides.close', summary: `verified and removed ${ids.join(', ')}` });
  ctx.log(`closed: ${ids.length} record(s) removed, overrides revision ${w.revision}`);
  return 0;
}
