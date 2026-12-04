// Screen tracking of the live bridge on a real project folder (live-contract.md 8, row 6): for each
// state of states.json, after the state is entered, the bridge names the flow screen that lists
// this state, through the `when` expressions of flow.json (not through the key table).
// States are entered as the golden runner enters them: dev build with the harness (virtual clock),
// clean storage, page reload, the "before" and "setup" steps, the settle time. The bridge then
// evaluates the expressions in the page (__tuxLive.screenNow()).
// The projects: the demo project of the repository, and a private project when the environment
// variable TURBOUX_PRIVATE_PROJECT names one. Skipped without a flow with `when` expressions or a browser.
// Env TUX_SCREEN_REPORT=<file.md> writes the table of results. Ports: any free port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProject } from '../../tux/lib/project.mjs';
import { buildHtml } from '../../tux/commands/build.mjs';
import { normalizeStates } from '../../tux/lib/golden-config.mjs';
import { resolveUnder, MIME } from '../../tux/lib/static-server.mjs';
import { testProjects } from './helpers/projects.mjs';

const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tux');


// The built page at /index.html; the asset folders of the project under it.
async function serve(project, html, ports) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/' || path === '/index.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(html); }
    const top = decodeURIComponent(path).split('/')[1];
    const file = project.assetDirs.includes(top) ? resolveUnder(project.dir, path) : null;
    const data = file ? await readFile(file).catch(() => null) : null;
    if (!data) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
  for (const p of ports) {
    try { await new Promise((ok, ko) => { server.once('error', ko); server.listen(p, '127.0.0.1', ok); }); return { server, url: `http://127.0.0.1:${server.address().port}/` }; } catch { /* next port */ }
  }
  throw new Error(`no free port in ${ports}`);
}

async function runStep(page, step) {
  if (typeof step === 'string') { await page.eval(step, { value: false, timeout: 60000 }); await page.eval('__tux.flush()'); return; }
  if (typeof step.advance === 'number') { await page.eval(`__tux.advance(${step.advance})`, { timeout: 180000 }); return; }
  if (step.key) { await page.press(step.key); await page.eval('__tux.flush()'); return; }
  if (step.wait) {
    const ok = await page.eval(`(async function(){for(var i=0;i<${Math.ceil((step.timeout || 10000) / 16)};i++){if(${step.wait})return true;await __tux.frame();}return !!(${step.wait});})()`, { timeout: 60000 });
    if (!ok) throw new Error(`wait condition not met: ${step.wait}`);
  }
}

for (const { label, dir: projDir } of testProjects()) test(`screen tracking (${label}): each state of states.json resolves to its flow screen through the when expressions`, async (t) => {
  const project = loadProject(projDir);
  const flow = JSON.parse(readFileSync(join(projDir, 'flow.json'), 'utf8'));
  if (!flow.screens.some(s => typeof s.when === 'string')) { t.skip('flow.json has no when expressions'); return; }
  let launch;
  try { ({ launch } = await import('../../tux/lib/cdp.mjs')); } catch { t.skip('no cdp'); return; }
  const { defaults, states } = normalizeStates(JSON.parse(readFileSync(join(projDir, project.states || 'states.json'), 'utf8')));
  const screenOf = new Map();
  for (const s of flow.screens) for (const id of s.states || []) screenOf.set(id, s.id);
  const { html } = buildHtml(project, { mode: 'dev', toolDir, harness: true, overrides: false, warn: () => {} });
  const srv = await serve(project, Buffer.from(html, 'latin1'), [0]);
  let browser;
  try { browser = await launch({ width: 1920, height: 1080, port: 0 }); } catch (e) { srv.server.close(); t.skip('no browser: ' + e.message); return; }
  const ready = project.runtime && project.runtime.ready || "document.readyState === 'complete'";
  const rows = [];
  const t0 = Date.now();
  try {
    const page = await browser.newPage({ width: 1920, height: 1080 });
    const origin = new URL(srv.url).origin;
    for (const st of states) {
      const row = { state: st.id, want: screenOf.get(st.id) || null, got: null, via: null, key: null, expect: null, error: null };
      try {
        await page.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' }).catch(() => {});
        await page.goto(srv.url + 'index.html', { ready, timeout: 30000 });
        await page.eval('__tux.flush()');
        for (const step of [...st.before, ...st.setup]) await runStep(page, step);
        await page.eval(`__tux.advance(${Number(st.settleMs ?? defaults.settleMs) || 0})`, { timeout: 180000 });
        if (st.expect) row.expect = await page.eval(`(function(){try{return !!(${st.expect});}catch(e){return false;}})()`);
        const now = await page.eval('__tuxLive.screenNow()');
        Object.assign(row, { got: now.screen, via: now.via, key: now.key });
      } catch (e) { row.error = String(e.message || e).slice(0, 200); }
      rows.push(row);
    }
  } finally {
    await browser.close();
    await new Promise(r => srv.server.close(r));
  }
  const bad = rows.filter(r => r.error || r.got !== r.want || r.via !== 'when' || r.expect === false);
  const report = process.env.TUX_SCREEN_REPORT;
  if (report) {
    const line = r => `| ${r.state} | ${r.want} | ${r.got} | ${r.via} | ${r.key} | ${r.expect === null ? '-' : r.expect} | ${r.error || ''} |`;
    mkdirSync(dirname(resolve(report)), { recursive: true });
    writeFileSync(resolve(report), [
      '# Screen tracking: states of states.json against flow.json',
      '',
      `Run: ${new Date().toISOString()}, ${rows.length} states, ${bad.length} mismatch(es), ${Math.round((Date.now() - t0) / 1000)} s.`,
      'Method: dev build with the golden harness (virtual clock), clean storage and reload per state, then the `before`, `setup` and settle steps of the state.',
      'Then `__tuxLive.screenNow()`: the first `when` expression of flow.json (order: `screenOrder`) that is true in the page.',
      '',
      '## Mismatches', '',
      bad.length ? '| state | flow screen | bridge screen | via | state key | expect | error |\n|---|---|---|---|---|---|---|\n' + bad.map(line).join('\n') : 'None.',
      '', '## All states', '',
      '| state | flow screen | bridge screen | via | state key | expect | error |', '|---|---|---|---|---|---|---|',
      ...rows.map(line), '',
    ].join('\n'));
  }
  t.diagnostic(`${rows.length} states, ${bad.length} mismatch(es), ${Math.round((Date.now() - t0) / 1000)} s`);
  assert.equal(rows.length, states.length);
  assert.deepEqual(bad, []);
});
