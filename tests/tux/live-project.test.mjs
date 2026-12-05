// Live runtime on a real project folder (dev build, served with a fake live service).
// The projects: the demo project of the repository, and a private project when the environment
// variable TURBOUX_PRIVATE_PROJECT names one (tests/tux/helpers/projects.mjs). The test reads states,
// screens, element IDs and the chrome selectors from the project files, so it has no project name or
// page function in it. Skipped when there is no golden index or no browser. Ports: any free port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProject } from '../../tux/lib/project.mjs';
import { buildHtml, mirrorAssets } from '../../tux/commands/build.mjs';
import { startLiveServer, until, sleep, drag } from './live-service.mjs';
import { testProjects } from './helpers/projects.mjs';

const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tux');

function findGolden(proj) {
  const d = join(proj, 'golden');
  return existsSync(join(d, 'index.json')) ? d : null;
}

// In-page helper: an element with a unique mapped ID, of a fair size, whose center hits the element
// itself as the nearest mapped element (the Edit click target), and not under the overlay panel.
const PICK = `(function (stageSel, allowInline) {
  var S = document.querySelector(stageSel), maps = (__TUX__.ids || []).filter(function (m) { try { return m.when === undefined || m.when === true || m.when === 'true' || !!(0, eval)(m.when); } catch (e) { return false; } });
  maps = maps.filter(function (m) { return !(m.when === true || m.when === 'true'); }).concat(maps.filter(function (m) { return m.when === true || m.when === 'true'; }));
  function mapped(el) { for (var i = 0; i < maps.length; i++) for (var j = 0; j < maps[i].elements.length; j++) { try { if (el.matches(maps[i].elements[j].selector)) return maps[i].elements[j]; } catch (e) {} } return null; }
  for (var i = 0; i < maps.length; i++) for (var j = 0; j < maps[i].elements.length; j++) {
    var e = maps[i].elements[j]; if (/\\[\\*\\]/.test(e.id)) continue;
    var list; try { list = S.querySelectorAll(e.selector); } catch (x) { continue; }
    if (list.length !== 1) continue;
    var el = list[0], r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 20 || r.width > 1400 || r.height > 900) continue;
    if (!allowInline && getComputedStyle(el).display === 'inline') continue;
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (cx > innerWidth - 400 || cx < 0 || cy < 0 || cy > innerHeight) continue;
    var hit = document.elementFromPoint(cx, cy); if (!hit || !S.contains(hit)) continue;
    var cur = hit, m = null; while (cur && cur !== S && !(m = mapped(cur))) cur = cur.parentElement;
    if (cur !== el || !m || m.id !== e.id) continue;
    return { id: e.id, center: [cx, cy], translate: getComputedStyle(el).translate };
  }
  return null;
})`;
const RECT = `(function (stageSel, el) { var s = document.querySelector(stageSel).getBoundingClientRect(), r = el.getBoundingClientRect(), k = s.width / (__TUX__.project.stage.designWidth || s.width);
  return [r.left - s.left, r.top - s.top, r.width, r.height].map(function (v) { return Math.round(v / k * 100) / 100; }); })`;

for (const { label, dir: projDir } of testProjects()) test(`live runtime on a project (${label}): URL entry, iframe messages, Edit move, reload, text patch, remove`, async (t) => {
  const project = loadProject(projDir);
  const golden = findGolden(projDir);
  if (!golden) { t.skip('no golden index.json with state keys'); return; }
  let launch;
  try { ({ launch } = await import('../../tux/lib/cdp.mjs')); } catch { t.skip('no cdp'); return; }
  const idx = JSON.parse(readFileSync(join(golden, 'index.json'), 'utf8'));
  const keyOf = new Map(idx.states.filter(s => s.status === 'ok').map(s => [s.id, s.stateKey]));
  const flow = JSON.parse(readFileSync(join(projDir, 'flow.json'), 'utf8'));
  const statesDoc = JSON.parse(readFileSync(join(projDir, project.states || 'states.json'), 'utf8'));
  // Three default states of screens of three different groups (and keys), after the first third of the flow.
  const scr = flow.screens.filter(s => keyOf.has(s.default));
  const pick = [], groups = [];
  for (const s of [...scr.slice(Math.floor(scr.length / 3)), ...scr]) {
    if (groups.includes(s.group) || pick.some(p => keyOf.get(p) === keyOf.get(s.default))) continue;
    pick.push(s.default); groups.push(s.group); if (pick.length === 3) break;
  }
  assert.equal(pick.length, 3);

  const dir = mkdtempSync(join(tmpdir(), 'tux-live-proj-'));
  const warnings = [];
  const { html } = buildHtml(project, { mode: 'dev', toolDir, service: { base: `/api/live/${project.id}` }, golden, warn: m => warnings.push(m) });
  writeFileSync(join(dir, 'index.html'), Buffer.from(html, 'latin1'));
  mirrorAssets(project, dir);
  const provenance = JSON.parse(readFileSync(join(projDir, project.provenance || 'provenance.json'), 'utf8'));
  const srv = await startLiveServer({ root: dir, ports: [0], projectId: project.id, provenance });
  let browser;
  try { browser = await launch({ width: 1920, height: 1080, port: 0 }); } catch (e) { await srv.close(); rmSync(dir, { recursive: true, force: true }); t.skip('no browser: ' + e.message); return; }
  const stage = project.stage.selector;
  const report = { states: [], warnings };
  try {
    const page = await browser.newPage({ width: 1920, height: 1080 });
    const ev = (s, o) => page.eval(s, o);

    // 1. State entry by URL parameter, three states: the key equals the key of the golden set.
    for (const id of pick) {
      await page.goto(srv.url + 'index.html?tux-state=' + encodeURIComponent(id), { ready: 'window.__tuxLive && __tuxLive.entered()', timeout: 60000 });
      const r = await ev('__tuxLive.entered()');
      report.states.push({ id, key: r.key, ok: r.ok, error: r.error });
      assert.equal(r.ok, true, `${id}: ${r.error}`);
      assert.equal(r.key, keyOf.get(id), `state key of ${id}`);
    }

    // 2. The build in an iframe of 1920 x 1080, embed mode: the stage fills the frame at scale 1.
    const [s1, s2] = pick;
    writeFileSync(join(dir, 'parent.html'), `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;overflow:hidden}iframe{border:0;display:block}</style></head><body>
<iframe id="f" src="index.html?tux-embed=1&tux-state=${encodeURIComponent(s1)}" width="1920" height="1080"></iframe>
<script>window.msgs = []; addEventListener('message', function (e) { if (e.source === document.getElementById('f').contentWindow) msgs.push(e.data); });</script></body></html>`);
    await page.goto(srv.url + 'parent.html', { ready: 'window.msgs && msgs.some(function (m) { return m.tux === "entered"; })', timeout: 60000 });
    const f = 'document.getElementById("f").contentWindow';
    const fe = (s, o) => ev(`${f}.eval(${JSON.stringify(s)})`, o);
    const ent = await ev('msgs.filter(function (m) { return m.tux === "entered"; })[0]');
    assert.deepEqual([ent.state, ent.ok, ent.key], [s1, true, keyOf.get(s1)]);
    const st = await fe('__tuxLive.stage()');
    report.stage = st;
    assert.deepEqual([st.x, st.y, st.width, st.height, st.scale], [0, 0, 1920, 1080, 1], 'the stage fills the frame');
    const chrome = project.stage.chrome || [];
    for (const sel of (Array.isArray(chrome) ? chrome : chrome.hide || [])) assert.equal(await fe(`Array.prototype.every.call(document.querySelectorAll(${JSON.stringify(sel)}), function (e) { return getComputedStyle(e).display === 'none'; })`), true, `${sel} hidden`);
    const m1 = await until(() => ev('msgs.filter(function (m) { return m.tux === "state"; }).pop()'), { what: 'state message' });
    assert.equal(m1.key, keyOf.get(s1)); assert.equal(m1.state, s1);

    // 3. Navigation inside the page (the setup steps of another state): a state message follows.
    const st2 = statesDoc.states.find(s => s.id === s2);
    for (const step of st2.setup) {
      if (typeof step === 'string') await fe(step, { value: false });
      else if (step.advance) await sleep(step.advance);
    }
    const m2 = await until(() => ev(`msgs.filter(function (m) { return m.tux === "state" && m.key === ${JSON.stringify(keyOf.get(s2))}; }).pop()`), { what: 'state message after navigation', timeout: 15000 });
    const screensOfKey = (await fe('__TUX__.screens')).filter(s => s.keys.includes(m2.key)).map(s => s.id);
    report.navigation = m2;
    assert.ok(screensOfKey.includes(m2.screen), `screen ${m2.screen} has key ${m2.key}`);

    // 4. Edit mode from the parent; a real drag (Alt while moving = no snap) moves one element.
    await ev(`${f}.postMessage({ tux: 'mode', edit: true }, location.origin)`);
    await until(() => fe('__tuxOverlay.state().edit'), { what: 'edit on' });
    const cand = await fe(`${PICK}(${JSON.stringify(stage)}, false)`) || await fe(`${PICK}(${JSON.stringify(stage)}, true)`);
    assert.ok(cand, 'an element with a unique ID under the pointer');
    report.moved = cand.id;
    const elExpr = `document.querySelector(${JSON.stringify(stage)}).querySelector((function(){for(var i=0;i<__TUX__.ids.length;i++)for(var j=0;j<__TUX__.ids[i].elements.length;j++)if(__TUX__.ids[i].elements[j].id===${JSON.stringify(cand.id)})return __TUX__.ids[i].elements[j].selector;})())`;
    const before = await fe(`${RECT}(${JSON.stringify(stage)}, ${elExpr})`);
    await drag(page, cand.center, [cand.center[0] + 37, cand.center[1]], { moveModifiers: 1 });
    await until(() => srv.state.overrides.records.length === 1, { what: 'override record on the server' });
    const rec = srv.state.overrides.records[0];
    report.record = rec;
    assert.deepEqual(rec.target, { id: cand.id });
    const t0 = cand.translate && cand.translate !== 'none' ? cand.translate.split(' ').map(parseFloat) : [0, 0];
    // An inline element moves with position: relative + left / top (its line box stays).
    if (rec.css.left !== undefined) assert.deepEqual([rec.css.position, rec.css.left, rec.css.top], ['relative', '37px', '0px']);
    else assert.equal(rec.css.translate, `${t0[0] + 37}px ${t0[1] || 0}px`);
    const sel = await until(() => ev('msgs.filter(function (m) { return m.tux === "selected" && m.element && m.element.override; }).pop()'), { what: 'selected with override' });
    assert.equal(sel.element.id, cand.id);
    const after = await fe(`${RECT}(${JSON.stringify(stage)}, ${elExpr})`);
    report.rect = { before, after };
    assert.equal(after[0], Math.round((before[0] + 37) * 100) / 100, 'moved 37 design pixels');
    assert.equal(after[2], before[2], 'same width');
    // An inline element gets inline-block (translate needs a box): its box height can change.
    if (rec.css.display !== 'inline-block') assert.deepEqual([after[1], after[3]], [before[1], before[3]]);

    // 5. Reload (enter the state again): the override comes back from the service.
    await ev(`msgs.length = 0; ${f}.postMessage({ tux: 'enter', state: ${JSON.stringify(s2)} }, location.origin)`);
    await until(() => ev('msgs.some(function (m) { return m.tux === "entered"; })'), { what: 'entered after reload', timeout: 60000 });
    await until(async () => JSON.stringify(await fe(`${RECT}(${JSON.stringify(stage)}, ${elExpr})`)) === JSON.stringify(after), { what: 'override applied after reload' });

    // 6. Text patch on a text element; the page renders the state again; the text stays.
    const textPick = await fe(`(function(){var S=document.querySelector(${JSON.stringify(stage)});var all=S.querySelectorAll('*');for(var i=0;i<all.length;i++){var e=all[i];if(e.childElementCount)continue;var t=(e.textContent||'').trim();var r=e.getBoundingClientRect();if(t.length<3||t.length>40||r.width<20||r.height<10||r.left>innerWidth-400)continue;if(getComputedStyle(e).visibility==='hidden')continue;e.setAttribute('data-tux-pick','1');__tuxOverlay.pin('[data-tux-pick]');e.removeAttribute('data-tux-pick');window.__pickEl=e;return t;}return null;})()`);
    assert.ok(textPick, 'a text element');
    await fe('__tuxOverlay.change({ text: "TUX LIVE TEXT" })');
    await until(() => srv.state.overrides.records.length === 2, { what: 'text record' });
    const textRec = srv.state.overrides.records.find(r => typeof r.text === 'string');
    assert.equal(await fe('window.__pickEl.textContent'), 'TUX LIVE TEXT');
    const reent = await fe(`__tuxLive.enter(${JSON.stringify(s2)}, { reload: false })`, { timeout: 60000 });
    assert.equal(reent.ok, true, reent.error);
    await sleep(200);
    const texts = await fe(`__tuxLive.overrides.elements(${JSON.stringify(textRec)}).map(function (e) { return e.textContent; })`);
    report.text = { original: textPick, rerendered: await fe('!window.__pickEl.isConnected'), after: texts, scope: textRec.state };
    assert.ok(texts.length >= 1 && texts.every(x => x === 'TUX LIVE TEXT'), JSON.stringify(texts));

    // 7. Remove both records: the original geometry and text come back.
    await fe(`(function(){var e=__tuxLive.overrides.elements(${JSON.stringify(textRec)})[0];e.setAttribute('data-tux-pick','1');__tuxOverlay.pin('[data-tux-pick]');e.removeAttribute('data-tux-pick');__tuxOverlay.removeOverride();__tuxOverlay.select(${JSON.stringify(cand.id)});__tuxOverlay.removeOverride();})()`);
    await until(() => srv.state.overrides.records.length === 0, { what: 'records removed' });
    await until(async () => JSON.stringify(await fe(`${RECT}(${JSON.stringify(stage)}, ${elExpr})`)) === JSON.stringify(before), { what: 'geometry back' });
    const back = await fe(`__tuxLive.overrides.elements(${JSON.stringify(textRec)}).map(function (e) { return e.textContent.trim(); })`);
    assert.ok(back.every(x => x === textPick), JSON.stringify(back));
    const ours = page.errors.filter(e => /tux/i.test(e.text || ''));
    report.pageErrors = page.errors.map(e => e.text.slice(0, 160));
    assert.deepEqual(ours, []);
    t.diagnostic(JSON.stringify(report));
  } finally {
    await browser.close(); await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
