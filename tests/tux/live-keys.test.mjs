// Keys and embed mode of the live runtime on a small synthetic page (no game data), with real key
// and mouse events (CDP Input.dispatchKeyEvent / dispatchMouseEvent) and the focus inside the frame.
// The page stops every key in its own window capture listener, as a game page can.
// - Hotkeys Alt+Shift+I/C/A/G/E toggle the modes; the page never sees them.
// - Alt+Shift+X posts { tux: "leave" } to the parent.
// - A plain key reaches the page unchanged; in Edit mode the edit keys reach the overlay only.
// - Embed: no launcher, no panel; the Edit property box only with a selection; layout scale.
// Ports: any free port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startLiveServer, until, sleep } from './live-service.mjs';

const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tux');
const BRIDGE = readFileSync(join(toolDir, 'runtime', 'live-bridge.js'), 'utf8');
const OVERLAY = readFileSync(join(toolDir, 'runtime', 'overlay.js'), 'utf8');
const PID = 'fx.keys';
const CONFIG = {
  project: { id: PID, title: 'Keys fixture', stage: { selector: '#S', designWidth: 1920, designHeight: 1080 }, runtime: { ready: "typeof render === 'function'", stateKey: 'st.screen' } },
  ids: [{ screen: 'a', when: 'true', elements: [{ id: 'fx.card', selector: '.card', component: 'card' }] }],
  provenance: { version: 1, assets: [], elements: [] },
  grid: { v: [0, 100, 1920], h: [0, 100, 1080], step: 10 },
  states: [{ id: 's.a', title: 'A', screen: 'scr.a', setup: ["go('a')"] }],
  stateDefaults: { before: [], settleMs: 0 },
  screens: [{ id: 'scr.a', title: 'A', default: 's.a', states: ['s.a'], keys: ['a'], when: "st.screen === 'a'" }, { id: 'scr.p', title: 'Popup', default: null, states: [], keys: [], when: "st.screen === 'a' && st.popup" }],
  screenOrder: ['scr.p', 'scr.a'],
  overrides: { version: 1, revision: 0, records: [] },
  service: { base: `/api/live/${PID}` },
  build: { mode: 'test' },
};
// The page: its window capture listener takes every key (as the game page does).
const CHILD = `<!doctype html><html><head><meta charset="utf-8">
<script id="tux-config">window.__TUX__ = ${JSON.stringify(CONFIG)};</script>
<script id="tux-live">${BRIDGE}</script>
<script id="tux-overlay">${OVERLAY}</script>
<style>body{margin:0;background:#111}#S{position:relative;width:1920px;height:1080px;background:#222;overflow:hidden}
.card{position:absolute;left:300px;top:300px;width:400px;height:200px;background:#345;color:#fff;font-size:30px}</style></head>
<body><div id="S"></div>
<script>
let st = { screen: 'a', popup: false };
window.gameKeys = [];
addEventListener('keydown', function (e) { e.preventDefault(); e.stopImmediatePropagation(); gameKeys.push((e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + e.code); }, true);
addEventListener('keyup', function (e) { e.stopImmediatePropagation(); }, true);
function render() { document.getElementById('S').innerHTML = '<div class="card">Card text</div>'; }
function go(s) { st.screen = s; render(); }
render();
</script></body></html>`;
const PARENT = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}iframe{border:0;display:block;transform-origin:0 0}</style></head><body>
<iframe id="f" src="child.html?tux-embed=1&tux-state=s.a" width="1920" height="1080"></iframe>
<script>window.msgs = []; addEventListener('message', function (e) { if (e.source === document.getElementById('f').contentWindow) msgs.push(e.data); });</script></body></html>`;

const VK = { KeyI: 73, KeyC: 67, KeyA: 65, KeyG: 71, KeyE: 69, KeyP: 80, KeyX: 88, KeyW: 87, ArrowRight: 39, Delete: 46, Escape: 27 };
// modifiers: 1 = Alt, 8 = Shift.
async function key(page, code, modifiers = 0) {
  const k = code.startsWith('Key') ? (modifiers & 8 ? code.slice(3) : code.slice(3).toLowerCase()) : code;
  const base = { key: k, code, windowsVirtualKeyCode: VK[code], nativeVirtualKeyCode: VK[code], modifiers };
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

test('keys and embed mode: hotkeys before a page that stops keys, leave key, game keys, edit keys, layout scale', async (t) => {
  let launch;
  try { ({ launch } = await import(pathToFileURL(join(toolDir, 'lib', 'cdp.mjs')).href)); } catch { t.skip('no cdp'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'tux-live-keys-'));
  writeFileSync(join(dir, 'child.html'), CHILD);
  writeFileSync(join(dir, 'parent.html'), PARENT);
  // A build with one record: its <style id="tux-overrides"> comes after the bridge in <head>.
  const rec = { id: 'o-1', target: { id: 'fx.card' }, state: null, stateKey: null, css: { translate: '50px 0px' }, author: '', date: '2026-12-03T00:00:00Z', status: 'pending' };
  writeFileSync(join(dir, 'built.html'), CHILD.replace('"records":[]', '"records":[' + JSON.stringify(rec) + ']')
    .replace('<script id="tux-overlay">', '<style id="tux-overrides">#S .card{translate:50px 0px !important}</style><script id="tux-overlay">'));
  const srv = await startLiveServer({ root: dir, ports: [0], projectId: PID });
  let browser;
  try { browser = await launch({ width: 1920, height: 1080, port: 0 }); } catch (e) { await srv.close(); rmSync(dir, { recursive: true, force: true }); t.skip('no browser: ' + e.message); return; }
  try {
    const page = await browser.newPage({ width: 1920, height: 1080 });
    const ev = s => page.eval(s);
    await page.goto(srv.url + 'parent.html', { ready: 'window.msgs && msgs.some(function (m) { return m.tux === "entered"; })', timeout: 20000 });
    const f = 'document.getElementById("f").contentWindow';
    const fe = s => ev(`${f}.eval(${JSON.stringify(s)})`);
    await ev(`document.getElementById("f").focus(); ${f}.focus()`);
    const modes = () => fe('(function(){var s=__tuxOverlay.state();return [s.inspect,s.comments,s.ai,s.grid,s.edit];})()');
    assert.deepEqual(await modes(), [false, false, false, false, false]);

    // Hotkeys: each one toggles its mode on, then off; the page never sees them.
    const order = ['KeyI', 'KeyC', 'KeyA', 'KeyG', 'KeyE'];
    for (const [i, code] of order.entries()) {
      await key(page, code, 9);
      await until(async () => (await modes())[i] === true, { what: code + ' on' });
      await key(page, code, 9);
      await until(async () => (await modes())[i] === false, { what: code + ' off' });
    }
    await key(page, 'KeyP', 9);
    assert.deepEqual(await fe('gameKeys'), [], 'no hotkey reached the page');
    // A plain key reaches the page unchanged.
    await key(page, 'KeyW');
    await until(async () => (await fe('gameKeys')).includes('KeyW'), { what: 'game key' });

    // Alt+Shift+X: the bridge asks the parent to leave.
    await key(page, 'KeyX', 9);
    await until(() => ev('msgs.some(function (m) { return m.tux === "leave"; })'), { what: 'leave message' });
    assert.ok(!(await fe('gameKeys')).some(k => k.includes('KeyX')));

    // Screen tracking with `when`: the popup expression comes first in screenOrder.
    await fe('st.popup = true');
    const sp = await until(() => ev('msgs.filter(function (m) { return m.tux === "state" && m.screen === "scr.p"; }).pop()'), { what: 'popup screen' });
    assert.equal(sp.via, 'when');
    await fe('st.popup = false');
    await until(() => ev('(function(){var s=msgs.filter(function (m) { return m.tux === "state"; }).pop();return s.screen === "scr.a";})()'), { what: 'back to screen a' });

    // Embed: no launcher and no panel, also in Comments mode.
    const shadow = `${f}.document.querySelector('tux-overlay').shadowRoot`;
    await ev(`${f}.postMessage({ tux: 'mode', comments: true }, location.origin)`);
    await until(() => fe('__tuxOverlay.state().comments'));
    assert.equal(await ev(`${shadow}.querySelector('.launch').style.display`), 'none');
    assert.equal(await ev(`${shadow}.querySelector('.panel').style.display`), 'none');

    // Layout: the frame is drawn at 0.5; the overlay UI doubles.
    await ev(`document.getElementById('f').style.transform = 'scale(0.5)'; ${f}.postMessage({ tux: 'layout', scale: 0.5 }, location.origin)`);
    await until(async () => (await fe('__tuxOverlay.uiScale()')) === 2, { what: 'ui scale 2' });

    // Edit mode: select the card with a real click (in the scaled frame), then the edit keys.
    await ev(`${f}.postMessage({ tux: 'mode', comments: false, edit: true }, location.origin)`);
    await until(() => fe('__tuxOverlay.state().edit'));
    assert.equal(await ev(`${shadow}.querySelector('.panel').style.display`), 'none', 'no property box without a selection');
    const c = [(300 + 200) * 0.5, (300 + 100) * 0.5];
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c[0], y: c[1] });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: c[0], y: c[1], button: 'left', buttons: 1, clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c[0], y: c[1], button: 'left', buttons: 0, clickCount: 1 });
    await until(async () => (await fe('(__tuxOverlay.selected() || {}).id')) === 'fx.card', { what: 'card selected' });
    await until(() => ev(`${shadow}.querySelector('.panel').style.display === ''`), { what: 'property box shown' });
    const ui = await ev(`(function(){var r=${shadow};var hd=r.querySelector('.hd').getBoundingClientRect(),p=r.querySelector('.panel'),pr=p.getBoundingClientRect();
      return { handle: hd.width, panelCss: p.offsetWidth, panelPage: pr.width, launcher: r.querySelector('.launch').style.display, text: p.textContent.slice(0, 40) };})()`);
    assert.equal(ui.handle, 20, 'a 10 px handle is 20 page px at scale 0.5');
    assert.equal(ui.panelPage, ui.panelCss * 2, 'the property box is drawn at 1 / scale');
    assert.match(ui.text, /^Edit fx\.card/);
    await ev(`document.getElementById("f").focus(); ${f}.focus()`);
    const before = (await fe('gameKeys')).length;
    await key(page, 'ArrowRight');
    await until(() => srv.state.overrides.records.length === 1, { what: 'nudge record' });
    assert.equal(srv.state.overrides.records[0].css.translate, '1px 0px');
    await key(page, 'Delete');
    await until(() => srv.state.overrides.records.length === 0, { what: 'record removed by Delete' });
    await key(page, 'Escape');
    await until(async () => !(await fe('__tuxOverlay.selected()')), { what: 'deselected by Escape' });
    assert.equal((await fe('gameKeys')).length, before, 'no edit key reached the page');
    // Edit off: the same key reaches the page again.
    await ev(`${f}.postMessage({ tux: 'mode', edit: false }, location.origin)`);
    await until(async () => !(await fe('__tuxOverlay.state().edit')));
    await key(page, 'ArrowRight');
    await until(async () => (await fe('gameKeys')).includes('ArrowRight'), { what: 'arrow reaches the page' });

    // A record removed after load leaves no rule behind (one override style element only).
    srv.state.overrides = { version: 1, revision: 1, records: [rec] };
    await page.goto(srv.url + 'built.html', { ready: 'window.__tuxOverlay && __tuxOverlay.overrides().length === 1', timeout: 20000 });
    const card = 'getComputedStyle(document.querySelector("#S .card")).translate';
    assert.equal(await ev(card), '50px');
    assert.equal(await ev('document.querySelectorAll("style#tux-overrides").length'), 1);
    await ev('__tuxLive.overrides.set([], 2)');
    assert.equal(await ev(card), 'none');
  } finally {
    await browser.close(); await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
