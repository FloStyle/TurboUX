// runtime/overlay.js: static rules, then a headless browser check on a synthetic page
// (no game data). The browser part is skipped when no Edge or Chrome is installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { forbiddenNames } from './helpers/markers.mjs';

const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tux');
const overlayFile = join(toolDir, 'runtime', 'overlay.js');
const SRC = readFileSync(overlayFile, 'utf8');
const DEBUG_PORT = 0; // any free port: the browser reports the port it took

test('overlay.js is ASCII, generic, and compiles', () => {
  assert.ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(SRC), 'non-ASCII character in overlay.js');
  assert.doesNotMatch(SRC, forbiddenNames());
  assert.doesNotThrow(() => new vm.Script(SRC, { filename: 'overlay.js' }));
});

// The page mimics the hard case: a window capture keydown listener that runs before
// anything else and calls stopImmediatePropagation, a stage scaled with a transform,
// and a stage rebuilt with innerHTML.
function pageHtml(config) {
  return `<!doctype html><html><head><meta charset="utf-8">
<script id="tux-config">window.__TUX__ = ${JSON.stringify(config)};</script>
<script id="tux-overlay">${SRC}</script>
<style>body{margin:0;background:#111}#wrap{position:absolute;left:0;top:0;width:960px;height:540px;overflow:hidden}
#S{position:absolute;left:0;top:0;width:1920px;height:1080px;transform:scale(.5);transform-origin:0 0;background:#222}
.t{position:absolute;width:200px;height:100px;background:#444;cursor:pointer}</style></head>
<body><div id="wrap"><div id="S"></div></div>
<script>
let st = { screen: 'shop', keys: 0, clicks: 0 };
function render() {
  document.getElementById('S').innerHTML =
    '<div class="t" data-act="a" style="left:100px;top:50px"><span class="lbl">A</span></div>' +
    '<div class="t" data-act="b" style="left:400px;top:50px;background-image:url(img/gen/b.svg)"></div>' +
    '<div class="fx" style="position:absolute;left:700px;top:300px;width:50px;height:60px;background:red"></div>' +
    '<div class="t" style="left:100px;top:600px"></div>';
}
addEventListener('keydown', e => { st.keys++; e.preventDefault(); e.stopImmediatePropagation(); }, true);
document.addEventListener('click', () => { st.clicks++; });
render();
</script></body></html>`;
}
const CONFIG = {
  project: { id: 'demo.test', title: 'Demo', stage: { selector: '#S', designWidth: 1920, designHeight: 1080 },
    runtime: { stateKey: "st.screen" }, grid: { unit: 'px', v: [100, 300, 400], h: [50, 600] } },
  ids: [
    { screen: '_shared', when: 'true', elements: [{ id: 'shared.tile[*]', selector: '.t', component: 'tile' }] },
    { screen: 'shop', when: "st.screen === 'shop'", elements: [{ id: 'shop.first', selector: '.t[data-act="a"]', component: 'tile.first' }] },
  ],
  provenance: { version: 1,
    assets: [{ match: 'img/gen/*.svg', provenance: 'unknown', hint: 'test', standsFor: 'generated icon' }],
    elements: [{ selector: '.fx', provenance: 'ai-placeholder', hint: 'test', standsFor: 'effect' }] },
  build: { mode: 'test' },
};

test('overlay in a headless browser: off = no effect, inspect, ids, provenance, comments', async (t) => {
  let launch;
  try { ({ launch } = await import(pathToFileURL(join(toolDir, 'lib', 'cdp.mjs')).href)); } catch { t.skip('lib/cdp.mjs not available'); return; }
  let browser;
  try { browser = await launch({ width: 1280, height: 800, port: DEBUG_PORT }); } catch (e) { t.skip('no browser: ' + e.message); return; }
  const dir = mkdtempSync(join(tmpdir(), 'tux-overlay-test-'));
  try {
    const file = join(dir, 'page.html');
    writeFileSync(file, pageHtml(CONFIG));
    const page = await browser.newPage({ width: 1280, height: 800 });
    // file:// on purpose: the overlay must work with no server.
    await page.goto(pathToFileURL(file).href, { ready: 'window.__tuxOverlay && document.querySelector("tux-overlay")' });
    const ev = (s) => page.eval(s);
    const key = async (code, keyName, vk, modifiers = 0) => {
      await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: keyName, code, windowsVirtualKeyCode: vk, modifiers });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk, modifiers });
    };

    // 1. All off: keys and clicks reach the page; the overlay draws nothing.
    await ev('localStorage.clear()');
    await key('ArrowRight', 'ArrowRight', 39);
    await page.click(150, 50);
    assert.deepEqual(await ev('[st.keys, st.clicks]'), [1, 1]);
    assert.equal(await ev('document.querySelector("tux-overlay").shadowRoot.querySelectorAll(".box,.mk").length'), 0);

    // 2. The hotkey works although the page listener stops every keydown (overlay is first in <head>).
    await key('KeyI', 'I', 73, 1 | 8); // Alt + Shift
    assert.equal(await ev('__tuxOverlay.state().inspect'), true);
    assert.equal(await ev('st.keys'), 1, 'the hotkey must not reach the page');

    // 3. Inspect: keys and stage clicks stay in the overlay. The click pins the element.
    await key('ArrowRight', 'ArrowRight', 39);
    await page.click(75, 50); // design (150, 100): inside tile A
    assert.deepEqual(await ev('[st.keys, st.clicks]'), [1, 1]);
    const d = await ev('__tuxOverlay.describe("#S > div.t:nth-of-type(1)")');
    assert.equal(d.info.id, 'shop.first');          // the screen map wins over the shared map
    assert.deepEqual(d.rect, [100, 50, 200, 100]);   // design pixels, measured through the scale
    assert.match(d.grid, /L on 100/);
    assert.match(d.grid, /R \+0\b|R on 300/);
    const shared = await ev('__tuxOverlay.idOf("#S > div.t:nth-of-type(4)")');
    assert.equal(shared.id, 'shared.tile[*]'); assert.equal(shared.index, 3); assert.equal(shared.count, 3);
    const auto = await ev('__tuxOverlay.idOf("#S .lbl")');
    assert.equal(auto.source, 'auto'); assert.match(auto.id, /^shop :: div\.t:nth-of-type\(1\) > span\.lbl$/);

    // A redraw replaces every element: the pin is a path, so it still resolves.
    await ev('render()');
    await key('Escape', 'Escape', 27);  // unpin
    await key('Escape', 'Escape', 27);  // leave inspect
    assert.equal(await ev('__tuxOverlay.state().inspect'), false);

    // 4. AI content: counters and outlines.
    await ev('__tuxOverlay.set("ai", true)');
    const scan = await ev('__tuxOverlay.scan()');
    assert.deepEqual(scan.counts, { unknown: 1, 'ai-placeholder': 1 });
    assert.deepEqual(scan.cov, { total: 3, mapped: 3 });
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(await ev('document.querySelector("tux-overlay").shadowRoot.querySelectorAll(".box.ai-placeholder").length'), 1);

    // 5. Comments: import a file, see its marker, export again.
    const fb = { format: 'turboux-feedback', version: 1, project: 'demo.test', build: {}, author: 'ann', exportedAt: '2026-12-03T00:00:00Z',
      comments: [{ n: 1, elementId: 'shop.first', idSource: 'map', selector: '#S > div.t:nth-of-type(1)', stateKey: 'shop', rect: [100, 50, 200, 100],
        viewport: [1280, 800], text: 'move up', status: 'open', createdAt: '2026-12-03T00:00:00Z', uid: 'x1' }] };
    assert.equal(await ev(`__tuxOverlay.importFeedback(${JSON.stringify(fb)})`), 1);
    assert.equal(await ev(`__tuxOverlay.importFeedback(${JSON.stringify(fb)})`), 0);
    await ev('__tuxOverlay.set("comments", true)');
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(await ev('document.querySelector("tux-overlay").shadowRoot.querySelectorAll(".mk").length'), 1);
    const out = await ev('__tuxOverlay.exportFeedback()');
    assert.equal(out.format, 'turboux-feedback'); assert.equal(out.comments.length, 1);

    // 6. Everything off again: the page gets its keys back, and no page error at any time.
    await ev('__tuxOverlay.set("ai", false); __tuxOverlay.set("comments", false)');
    await key('ArrowLeft', 'ArrowLeft', 37);
    assert.equal(await ev('st.keys'), 2);
    assert.deepEqual(page.errors.filter((e) => e.type !== 'log'), []);
    await page.close();
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
