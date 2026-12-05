// Live runtime of the gap-closing wave (live-contract.md 9) on a real project, with a fake service:
// the move of an inline element leaves its neighbors still (position: relative), an insert of a
// component under a mapped container survives a new render of the state, then goes with Delete;
// the "selected" message names tokens. The project is found by data only (see live-project.test.mjs).
// The test builds from a light copy of the project (no asset folder, no golden picture) with a
// fixture component registry and token registry, and serves the asset folders of the project.
// The projects: the demo project, and a private project when TURBOUX_PRIVATE_PROJECT names one.
// Ports: any free port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProject } from '../../tux/lib/project.mjs';
import { buildHtml, mirrorAssets } from '../../tux/commands/build.mjs';
import { startLiveServer, until, sleep } from './live-service.mjs';
import { testProjects } from './helpers/projects.mjs';

const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tux');

// In the page: the first unique mapped element with display inline, a visible box and element
// siblings (its neighbors on the line). Returns { id, selector } or null.
const PICK_INLINE = `(function (stageSel) {
  var S = document.querySelector(stageSel);
  var maps = (__TUX__.ids || []).filter(function (m) { try { return m.when === undefined || m.when === true || m.when === 'true' || !!(0, eval)(m.when); } catch (e) { return false; } });
  for (var i = 0; i < maps.length; i++) for (var j = 0; j < maps[i].elements.length; j++) {
    var e = maps[i].elements[j]; if (/\\[\\*\\]/.test(e.id)) continue;
    var list; try { list = S.querySelectorAll(e.selector); } catch (x) { continue; }
    if (list.length !== 1) continue;
    var el = list[0], r = el.getBoundingClientRect();
    if (getComputedStyle(el).display !== 'inline' || r.width < 10 || !el.parentElement || el.parentElement.children.length < 2) continue;
    return { id: e.id, selector: e.selector };
  }
  return null;
})`;
// Rectangles of the element, its siblings and its parent, in design pixels.
const RECTS = `(function (stageSel, sel) {
  var S = document.querySelector(stageSel), s = S.getBoundingClientRect(), k = s.width / 1920, el = S.querySelector(sel);
  var f = function (x) { var r = x.getBoundingClientRect(); return [r.left - s.left, r.top - s.top, r.width, r.height].map(function (v) { return Math.round(v / k * 100) / 100; }); };
  return { el: f(el), parent: f(el.parentElement), siblings: Array.prototype.filter.call(el.parentElement.children, function (x) { return x !== el; }).map(f) };
})`;

for (const { label, dir: projDir } of testProjects()) test(`project (${label}): inline move leaves the neighbors still; insert under a mapped container, re-render, delete; tokens`, async (t) => {
  const real = loadProject(projDir);
  const goldenIdx = join(projDir, 'golden', 'index.json');
  if (!existsSync(goldenIdx)) { t.skip('no golden index.json'); return; }
  let launch;
  try { ({ launch } = await import('../../tux/lib/cdp.mjs')); } catch { t.skip('no cdp'); return; }

  const dir = mkdtempSync(join(tmpdir(), 'tux-live-insp-'));
  const copy = join(dir, 'proj'), out = join(dir, 'out');
  // Light copy: the sources, not the asset folders, the golden pictures or the screen folders.
  const skip = new Set([...real.assetDirs, 'golden', 'screens', '.turboux']);
  cpSync(projDir, copy, { recursive: true, filter: src => { const r = relative(projDir, src); return !r || !skip.has(r.split(sep)[0]); } });
  mkdirSync(join(copy, 'golden'), { recursive: true }); cpSync(goldenIdx, join(copy, 'golden', 'index.json'));
  mkdirSync(join(copy, 'components', 'templates'), { recursive: true }); mkdirSync(join(copy, 'tokens'), { recursive: true });
  writeFileSync(join(copy, 'components', 'templates', 'fx-card.html'), '<div class="tux-fx-card" style="width:240px;height:90px;background:#20242c" onmouseover="window.__pwned=1"><b data-tux-prop="title" style="color:#fff;font-size:24px">Card</b><script>window.__pwned=2</script></div>');
  writeFileSync(join(copy, 'components', 'components.json'), JSON.stringify({ version: 1, revision: 1, components: [{ id: 'fx.card', title: 'Fixture card', pattern: 'card', selectors: [], instances: {}, template: 'templates/fx-card.html', props: [{ name: 'title', kind: 'text' }], recipe: null, status: 'mapped' }] }));
  writeFileSync(join(copy, 'tokens', 'tokens.json'), JSON.stringify({ version: 1, revision: 1, groups: { color: [{ name: 'color.white.1', value: '#ffffff', uses: 9, files: [], states: 1 }], fontSize: [{ name: 'size.1', value: '27px', uses: 3, files: [], states: 1 }], radius: [], fontFamily: [] }, near: [] }));
  writeFileSync(join(copy, 'overrides.json'), JSON.stringify({ version: 1, revision: 0, records: [] }));

  const project = loadProject(copy);
  const warnings = [];
  const { html, info } = buildHtml(project, { mode: 'dev', toolDir, service: { base: `/api/live/${project.id}` }, warn: m => warnings.push(m) });
  assert.deepEqual([info.components, info.tokens], [1, 2]);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'index.html'), Buffer.from(html, 'latin1'));
  mirrorAssets(real, out);
  const srv = await startLiveServer({ root: out, ports: [0], projectId: project.id, provenance: JSON.parse(readFileSync(join(projDir, project.provenance || 'provenance.json'), 'utf8')), components: ['fx.card'] });
  let browser;
  try { browser = await launch({ width: 1920, height: 1080, port: 0 }); } catch (e) { await srv.close(); rmSync(dir, { recursive: true, force: true }); t.skip('no browser: ' + e.message); return; }
  const stage = project.stage.selector;
  const report = {};
  try {
    const page = await browser.newPage({ width: 1920, height: 1080 });
    const ev = (s, o) => page.eval(s, o);
    const idx = JSON.parse(readFileSync(goldenIdx, 'utf8'));
    // 1. A state with an inline mapped element among siblings.
    let pick = null, state = null;
    for (const s of idx.states.filter(x => x.status === 'ok').slice(0, 40)) {
      await page.goto(srv.url + 'index.html?tux-state=' + encodeURIComponent(s.id), { ready: 'window.__tuxLive && __tuxLive.entered()', timeout: 60000 });
      pick = await ev(`${PICK_INLINE}(${JSON.stringify(stage)})`);
      if (pick) { state = s.id; break; }
    }
    assert.ok(pick, 'an inline mapped element');
    report.inline = { state, id: pick.id };
    await ev('__tuxOverlay.live({ tux: "user", name: "e2-test" }); __tuxOverlay.setMode("edit", true)');
    await ev(`__tuxOverlay.select(${JSON.stringify(pick.id)})`);
    const before = await ev(`${RECTS}(${JSON.stringify(stage)}, ${JSON.stringify(pick.selector)})`);
    // Real keys: 10 x right, 3 x down (1 design pixel each).
    for (let i = 0; i < 10; i++) await page.press('ArrowRight');
    for (let i = 0; i < 3; i++) await page.press('ArrowDown');
    await until(() => srv.state.overrides.records[0] && srv.state.overrides.records[0].css.top === '3px', { what: 'inline move record' });
    const rec = srv.state.overrides.records[0];
    assert.deepEqual(rec.css, { position: 'relative', left: '10px', top: '3px' });
    assert.equal(rec.author, 'e2-test');
    const after = await ev(`${RECTS}(${JSON.stringify(stage)}, ${JSON.stringify(pick.selector)})`);
    report.inline.before = before; report.inline.after = after;
    assert.deepEqual(after.siblings, before.siblings, 'the neighbors stay');
    assert.deepEqual(after.parent, before.parent, 'the line box stays');
    assert.deepEqual([after.el[0] - before.el[0], after.el[1] - before.el[1], after.el[2], after.el[3]], [10, 3, before.el[2], before.el[3]]);
    // For the record: the earlier rule (inline-block + translate) on the same element.
    await ev(`__tuxOverlay.change({ css: { position: null, left: null, top: null, display: 'inline-block', translate: '10px 3px' } })`);
    await until(() => srv.state.overrides.records[0].css.translate === '10px 3px', { what: 'inline-block record' });
    await sleep(100);
    const ib = await ev(`${RECTS}(${JSON.stringify(stage)}, ${JSON.stringify(pick.selector)})`);
    report.inline.inlineBlock = { el: ib.el, parentChanged: JSON.stringify(ib.parent) !== JSON.stringify(before.parent), siblingsChanged: JSON.stringify(ib.siblings) !== JSON.stringify(before.siblings) };
    await ev('__tuxOverlay.removeOverride()');
    await until(() => srv.state.overrides.records.length === 0, { what: 'inline record removed' });

    // 2. Tokens in the "selected" facts (the white text of the current element, when it is white).
    const facts = await ev(`__tuxOverlay.select(${JSON.stringify(pick.id)}), __tuxOverlay.selected()`);
    report.tokens = facts.tokens; report.style = facts.style;
    assert.ok(facts.tokens && 'color' in facts.tokens && 'fontSize' in facts.tokens);
    if (facts.style.color === 'rgb(255, 255, 255)') assert.equal(facts.tokens.color, 'color.white.1');

    // 3. Insert under the mapped container at a point, then the state renders again, then Delete.
    await ev('__tuxOverlay.select(null)');
    const at = [960, 540];
    const id = await ev(`__tuxOverlay.insert('fx.card', ${JSON.stringify(at)})`);
    assert.match(id, /^i-/);
    await until(() => srv.state.overrides.records.length === 1, { what: 'insert record' });
    const ins = srv.state.overrides.records[0];
    report.insert = { target: ins.target, state: ins.state, css: ins.css };
    assert.equal(ins.op, 'insert'); assert.equal(ins.author, 'e2-test');
    const nodeSel = `${stage} [data-tux-inserted="${id}"]`;
    const pos = await ev(`(function(){var s=document.querySelector(${JSON.stringify(stage)}).getBoundingClientRect(),n=document.querySelector(${JSON.stringify(nodeSel)}).getBoundingClientRect(),k=s.width/1920;return [Math.round((n.left-s.left)/k),Math.round((n.top-s.top)/k)];})()`);
    assert.deepEqual(pos, at, 'top left corner at the point');
    assert.equal(await ev(`document.querySelector(${JSON.stringify(nodeSel)}).querySelectorAll('script').length + (document.querySelector(${JSON.stringify(nodeSel)}).hasAttribute('onmouseover') ? 1 : 0) + (window.__pwned ? 1 : 0)`), 0);
    const reent = await ev(`__tuxLive.enter(${JSON.stringify(state)}, { reload: false })`, { timeout: 60000 });
    assert.equal(reent.ok, true, reent.error);
    await until(async () => (await ev(`document.querySelectorAll('[data-tux-inserted]').length`)) === 1, { what: 'insert after a new render' });
    await sleep(300);
    assert.equal(await ev(`document.querySelectorAll('[data-tux-inserted]').length`), 1, 'once');
    report.insert.rerendered = true;
    await ev(`__tuxOverlay.select(${JSON.stringify(id)})`);
    await page.press('Delete');
    await until(() => srv.state.overrides.records.length === 0, { what: 'insert removed' });
    await until(async () => (await ev(`document.querySelectorAll('[data-tux-inserted]').length`)) === 0, { what: 'node removed' });
    report.pageErrors = page.errors.filter(e => /tux/i.test(e.text || '')).map(e => e.text.slice(0, 160));
    assert.deepEqual(report.pageErrors, []);
    t.diagnostic(JSON.stringify(report));
  } finally {
    await browser.close(); await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
