// Live runtime on a small synthetic page (no game data): the live bridge (state entry, screen
// tracking, messages, embed mode, origin check) and overlay 2.0 with a fake service (comments,
// provenance, Edit mode with override records). Skipped when no Edge or Chrome is installed.
// Ports: any free port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startLiveServer, until, sleep, drag } from './live-service.mjs';

const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tux');
const BRIDGE = readFileSync(join(toolDir, 'runtime', 'live-bridge.js'), 'utf8');
const OVERLAY = readFileSync(join(toolDir, 'runtime', 'overlay.js'), 'utf8');
const PID = 'fx.live';

const CONFIG = {
  project: { id: PID, title: 'Live fixture', stage: { selector: '#S', designWidth: 1920, designHeight: 1080, chrome: { hide: ['.side'], css: '.wrap{padding:0}' } },
    runtime: { ready: "typeof render === 'function' && !!document.querySelector('#S .card')", stateKey: 'st.screen' } },
  ids: [{ screen: 'a', when: 'true', elements: [{ id: 'fx.card', selector: '.card', component: 'card' }, { id: 'fx.title', selector: '.title' }, { id: 'fx.tile[*]', selector: '.tile' }] }],
  provenance: { version: 1, assets: [], elements: [{ selector: '.tile', provenance: 'unknown', standsFor: 'tile art' }] },
  grid: { v: [0, 100, 500, 1920], h: [0, 100, 1080], step: 10 },
  states: [{ id: 's.a', title: 'A', screen: 'scr.a', setup: ["go('a')"] }, { id: 's.b', title: 'B', screen: 'scr.b', setup: ["go('b')", { advance: 20 }] }, { id: 's.c', title: 'C', screen: 'scr.c', setup: ["go('c')"], expect: "st.screen === 'c'" }],
  stateDefaults: { before: ['st.boot = 1'], settleMs: 30 },
  screens: [{ id: 'scr.a', title: 'A', default: 's.a', states: ['s.a'], keys: ['a'] }, { id: 'scr.b', title: 'B', default: 's.b', states: ['s.b'], keys: ['b'] }, { id: 'scr.c', title: 'C', default: 's.c', states: ['s.c'], keys: ['c'] }],
  overrides: { version: 1, revision: 0, records: [] },
  service: { base: `/api/live/${PID}` },
  build: { mode: 'test' },
};

// The page: a stage scaled to 0.5 with a transform, rebuilt with innerHTML on each render, and a
// side panel outside the stage (the "chrome" of embed mode).
function pageHtml(config) {
  return `<!doctype html><html><head><meta charset="utf-8">
<script id="tux-config">window.__TUX__ = ${JSON.stringify(config)};</script>
<script id="tux-live">${BRIDGE}</script>
<script id="tux-overlay">${OVERLAY}</script>
<style>body{margin:0;background:#111}.wrap{display:flex;padding:10px}.stage{width:960px;height:540px;overflow:hidden;flex:none}
#S{position:relative;width:1920px;height:1080px;transform:scale(.5);transform-origin:0 0;background:#222}
.card{position:absolute;left:100px;top:100px;width:300px;height:200px;background:#345}
.title{position:absolute;left:20px;top:20px;font-size:20px;color:#fff}.tile{position:absolute;top:600px;width:120px;height:120px;background:#567}
.side{width:200px;height:300px;background:#333}</style></head>
<body><div class="wrap"><div class="stage"><div id="S"></div></div><div class="side">side tools</div></div>
<script>
let st = { screen: 'a', boot: 0 };
function render() {
  document.getElementById('S').innerHTML = '<div class="card"><span class="title">Title ' + st.screen + '</span></div>' +
    '<div class="tile" style="left:600px"></div><div class="tile" style="left:900px"></div>';
}
function go(s) { st.screen = s; render(); }
render();
</script></body></html>`;
}
const PARENT = (src) => `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}iframe{border:0;display:block}</style></head><body>
<iframe id="f" src="${src}" width="960" height="540"></iframe>
<script>window.msgs = []; addEventListener('message', function (e) { if (e.source === document.getElementById('f').contentWindow) msgs.push(e.data); });</script></body></html>`;

async function setup(t) {
  let launch;
  try { ({ launch } = await import(pathToFileURL(join(toolDir, 'lib', 'cdp.mjs')).href)); } catch { t.skip('lib/cdp.mjs not available'); return null; }
  const dir = mkdtempSync(join(tmpdir(), 'tux-live-fx-'));
  writeFileSync(join(dir, 'child.html'), pageHtml(CONFIG));
  writeFileSync(join(dir, 'parent.html'), PARENT('child.html?tux-embed=1&tux-state=s.b'));
  const srv = await startLiveServer({ root: dir, ports: [0], projectId: PID, provenance: CONFIG.provenance });
  let browser;
  try { browser = await launch({ width: 1280, height: 800, port: 0 }); } catch (e) { await srv.close(); rmSync(dir, { recursive: true, force: true }); t.skip('no browser: ' + e.message); return null; }
  const page = await browser.newPage({ width: 1280, height: 800 });
  return { dir, srv, browser, page, done: async () => { await browser.close(); await srv.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('live bridge in an iframe: state entry, state messages, embed, origin check, mode and select', async (t) => {
  const env = await setup(t); if (!env) return;
  const { page, srv } = env;
  try {
    const ev = s => page.eval(s);
    // Top level without parameters: inert (no embed style, no entry, no key attribute).
    await page.goto(srv.url + 'child.html', { ready: 'window.__tuxLive && window.__tuxOverlay' });
    assert.equal(await ev('!!document.getElementById("tux-embed") || !!document.getElementById("tux-overrides") || document.documentElement.hasAttribute("data-tux-key")'), false);
    assert.equal(await ev('__tuxLive.framed'), false);

    await page.goto(srv.url + 'parent.html', { ready: 'window.msgs && msgs.some(function (m) { return m.tux === "entered"; })' });
    const f = 'document.getElementById("f").contentWindow';
    let msgs = await ev('msgs');
    const ready = msgs.find(m => m.tux === 'ready');
    assert.equal(ready.project, PID); assert.equal(ready.entering, 's.b'); assert.equal(ready.embed, true);
    const entered = msgs.find(m => m.tux === 'entered');
    assert.deepEqual([entered.state, entered.ok, entered.key], ['s.b', true, 'b']);
    assert.equal(await ev(`${f}.eval("st.boot")`), 1, 'defaults.before ran');
    const s1 = await until(() => ev('msgs.filter(function (m) { return m.tux === "state"; }).pop()'), { what: 'state message' });
    assert.deepEqual([s1.key, s1.screen, s1.state], ['b', 'scr.b', 's.b']);
    // Embed: the side tools are hidden, the launcher too.
    assert.equal(await ev(`${f}.getComputedStyle(${f}.document.querySelector('.side')).display`), 'none');
    assert.equal(await ev(`${f}.document.querySelector('tux-overlay').shadowRoot.querySelector('.launch').style.display`), 'none');

    // Navigation inside the page: a state message with the screen of the new key.
    await ev(`${f}.go('c')`);
    const s2 = await until(() => ev('msgs.filter(function (m) { return m.tux === "state" && m.key === "c"; }).pop()'), { what: 'state c' });
    assert.deepEqual([s2.screen, s2.state], ['scr.c', 's.c']);
    // Unknown key: longest prefix on a "/" boundary, else null.
    assert.deepEqual(await ev(`${f}.__tuxLive.screenFor('c/sub')`), { screen: 'scr.c', candidates: ['scr.c'] });
    assert.deepEqual(await ev(`${f}.__tuxLive.screenFor('cx')`), { screen: null, candidates: [] });

    // A message that does not come from the parent is ignored (here: the page posts to itself;
    // the source of a message is the window of the script that calls postMessage).
    await ev(`${f}.__marker = 1; ${f}.eval("postMessage({ tux: 'enter', state: 's.a' }, '*')")`);
    await sleep(300);
    assert.equal(await ev(`${f}.__marker`), 1, 'no reload');

    // Mode and select from the parent.
    await ev(`${f}.postMessage({ tux: 'mode', edit: true, grid: true }, location.origin)`);
    await until(() => ev(`${f}.__tuxOverlay.state().edit`), { what: 'edit mode' });
    assert.ok(await ev(`${f}.document.querySelector('tux-overlay').shadowRoot.querySelectorAll('.gl').length`) >= 7, 'grid lines drawn in the overlay');
    assert.equal(await ev(`${f}.document.querySelector('#S').querySelectorAll('tux-overlay,.gl,.hd').length`), 0, 'nothing inside the stage');
    await ev(`${f}.postMessage({ tux: 'select', id: 'fx.card' }, location.origin)`);
    const sel = await until(() => ev('msgs.filter(function (m) { return m.tux === "selected"; }).pop()'), { what: 'selected' });
    assert.equal(sel.element.id, 'fx.card'); assert.deepEqual(sel.element.rect, [100, 100, 300, 200]); assert.equal(sel.element.component, 'card');
    // An Edit change posts "changed".
    await ev(`${f}.__tuxOverlay.change({ css: { opacity: '0.5' } })`);
    await until(() => ev('msgs.some(function (m) { return m.tux === "changed" && m.what === "overrides"; })'), { what: 'changed message' });
    assert.equal(srv.state.overrides.records.length, 1);
    await ev(`${f}.__tuxOverlay.removeOverride()`);
    await until(() => srv.state.overrides.records.length === 0, { what: 'record removed' });

    // Enter from the parent: the page reloads in the state.
    await ev(`msgs.length = 0; ${f}.postMessage({ tux: 'enter', state: 's.a' }, location.origin)`);
    const e2 = await until(() => ev('msgs.filter(function (m) { return m.tux === "entered"; }).pop()'), { what: 'entered s.a' });
    assert.deepEqual([e2.state, e2.ok, e2.key], ['s.a', true, 'a']);
    assert.equal(await ev(`${f}.__marker`), undefined, 'reloaded');
    await ev(`msgs.length = 0; ${f}.postMessage({ tux: 'enter', state: 'nope' }, location.origin)`);
    const e3 = await until(() => ev('msgs.filter(function (m) { return m.tux === "entered"; }).pop()'), { what: 'entered nope' });
    assert.deepEqual([e3.ok, e3.error], [false, 'unknown state']);
    assert.deepEqual(page.errors.filter(e => e.type !== 'log'), []);
  } finally { await env.done(); }
});

test('overlay 2.0 with a service: Edit move with snap, reload, text patch, remove; comments; provenance', async (t) => {
  const env = await setup(t); if (!env) return;
  const { page, srv } = env;
  try {
    const ev = s => page.eval(s);
    const url = srv.url + 'child.html?tux-state=s.a';
    await page.goto(url, { ready: 'window.__tuxLive && __tuxLive.entered()' });
    await ev('localStorage.setItem("tux:' + PID + ':author", JSON.stringify("ann"))');
    await page.goto(url, { ready: 'window.__tuxLive && __tuxLive.entered()' });
    const rect = sel => ev(`(function(){var s=document.querySelector('#S').getBoundingClientRect(),r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(),k=s.width/1920;return [r.left-s.left,r.top-s.top,r.width,r.height].map(function(v){return Math.round(v/k*100)/100;});})()`);
    const screenPoint = (design) => ev(`(function(){var s=document.querySelector('#S').getBoundingClientRect(),k=s.width/1920;return [s.left+${design[0]}*k, s.top+${design[1]}*k];})()`);
    assert.deepEqual(await rect('.card'), [100, 100, 300, 200]);

    // Edit mode by hotkey; a drag moves the card: left edge 497 snaps to the grid line 500.
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'E', code: 'KeyE', windowsVirtualKeyCode: 69, modifiers: 1 | 8 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'E', code: 'KeyE', windowsVirtualKeyCode: 69, modifiers: 1 | 8 });
    assert.equal(await ev('__tuxOverlay.state().edit'), true);
    const from = await screenPoint([250, 150]), to = await screenPoint([250 + 397, 150]);
    await drag(page, from, to);
    await until(() => srv.state.overrides.records.length === 1, { what: 'override written' });
    const r1 = srv.state.overrides.records[0];
    assert.deepEqual(r1.target, { id: 'fx.card' });
    assert.equal(r1.css.translate, '400px 0px');
    assert.equal(r1.state, null, 'a unique element ID: all states');
    assert.equal(r1.author, 'ann'); assert.equal(r1.status, 'pending');
    assert.deepEqual(await rect('.card'), [500, 100, 300, 200]);
    // Arrow key nudge: 1 design pixel, Shift = one grid step (10).
    await page.press('ArrowDown');
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, modifiers: 8 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, modifiers: 8 });
    await until(async () => (await rect('.card'))[0] === 510, { what: 'nudge' });
    assert.deepEqual(await rect('.card'), [510, 101, 300, 200]);
    // Undo twice: back to the drag result. Redo once.
    await ev('__tuxOverlay.undo(); __tuxOverlay.undo(); __tuxOverlay.redo()');
    await until(() => srv.state.overrides.records[0] && srv.state.overrides.records[0].css.translate === '400px 1px', { what: 'undo/redo on the server' });
    // Resize with the east handle: +50 design pixels.
    const hd = await ev(`(function(){var h=document.querySelector('tux-overlay').shadowRoot.querySelector('.hd[data-h="e"]').getBoundingClientRect();return [h.left+h.width/2,h.top+h.height/2];})()`);
    await drag(page, hd, [hd[0] + 25, hd[1]]);
    await until(() => srv.state.overrides.records[0].css.width === '350px', { what: 'resize' });
    assert.deepEqual(await rect('.card'), [500, 101, 350, 200]);

    // Reload: the override comes back from the service.
    await page.goto(url, { ready: 'window.__tuxLive && __tuxLive.entered() && document.getElementById("tux-overrides")' });
    await until(async () => (await rect('.card'))[0] === 500, { what: 'override after reload' });
    assert.deepEqual(await rect('.card'), [500, 101, 350, 200]);

    // Text patch: survives a re-render of the page and does not loop on its own writes.
    await ev('__tuxOverlay.setMode("edit", true); __tuxOverlay.select("fx.title"); __tuxOverlay.change({ text: "Hello" })');
    await until(() => ev('document.querySelector(".title").textContent === "Hello"'), { what: 'text patch' });
    await ev('render()');
    await until(() => ev('document.querySelector(".title").textContent === "Hello"'), { what: 'text after re-render' });
    const mutations = await ev('new Promise(function (ok) { var n = 0, o = new MutationObserver(function (l) { n += l.length; }); o.observe(document.querySelector("#S"), { childList: true, subtree: true, characterData: true }); setTimeout(function () { o.disconnect(); ok(n); }, 400); })');
    assert.equal(mutations, 0, 'no write loop');
    // Remove both records: the original text and geometry come back.
    await ev('__tuxOverlay.removeOverride(); __tuxOverlay.select("fx.card"); __tuxOverlay.removeOverride()');
    await until(() => srv.state.overrides.records.length === 0, { what: 'records removed' });
    await until(async () => (await rect('.card'))[0] === 100, { what: 'geometry back' });
    assert.deepEqual(await rect('.card'), [100, 100, 300, 200]);
    assert.equal(await ev('document.querySelector(".title").textContent'), 'Title a');
    assert.equal(await ev('document.getElementById("tux-overrides").textContent'), '');

    // Comments through the service; the server goes away; nothing is lost.
    const sr = 'document.querySelector("tux-overlay").shadowRoot';
    const addComment = async (text) => {
      await ev(`__tuxOverlay.setMode("comments", true); __tuxOverlay.pin("#S .card")`);
      await until(() => ev(`!!${sr}.querySelector('textarea[data-f="text"]')`), { what: 'comment field' });
      await ev(`(function(){var t=${sr}.querySelector('textarea[data-f="text"]');t.value=${JSON.stringify(text)};${sr}.querySelector('[data-a="add"]').click();})()`);
    };
    await addComment('First note');
    await until(() => srv.state.feedback.comments.length === 1, { what: 'comment on the server' });
    assert.equal(srv.state.feedback.comments[0].elementId, 'fx.card');
    assert.equal(srv.state.feedback.comments[0].author, 'ann');
    srv.state.down = true;
    await addComment('Second note');
    await until(() => ev(`/does not answer/.test(__tuxOverlay.pending().error)`), { what: 'error state' });
    assert.equal(await ev('__tuxOverlay.pending().comments'), 1);
    const errLine = await until(() => ev(`${sr}.querySelector('.err') && ${sr}.querySelector('.err').textContent`), { what: 'error line' });
    assert.match(errLine, /1 comment\(s\) kept in this browser/);
    srv.state.down = false;
    await ev('__tuxOverlay.live({ tux: "reload", what: "feedback" })');
    await until(() => srv.state.feedback.comments.length === 2, { what: 'pending comment sent' });
    await until(() => ev('__tuxOverlay.pending().comments === 0 && __tuxOverlay.comments().length === 2 && !__tuxOverlay.pending().error'), { what: 'clean state' });

    // Provenance: a stale revision (409) makes the overlay read again; the second save passes.
    srv.state.conflict.provenance = 1;
    await ev('__tuxOverlay.setMode("comments", false); __tuxOverlay.setMode("ai", true); __tuxOverlay.pin("#S .tile")');
    await until(() => ev(`!!${sr}.querySelector('[data-a="prov-save"]')`), { what: 'provenance form' });
    const save = `(function(){${sr}.querySelector('select[data-f="prov"]').value='ai-placeholder';${sr}.querySelector('input[data-f="provnote"]').value='mock art';${sr}.querySelector('[data-a="prov-save"]').click();})()`;
    const gets0 = srv.state.log.filter(l => l.what === 'provenance' && l.method === 'GET').length;
    await ev(save);
    await until(() => srv.state.log.filter(l => l.what === 'provenance' && l.method === 'GET').length > gets0, { what: 'read again after 409' });
    await sleep(200);
    await ev(save);
    await until(() => srv.state.provenance.elements[0].provenance === 'ai-placeholder', { what: 'provenance saved' });
    assert.equal(srv.state.provenance.elements[0].note, 'mock art');
    assert.equal(srv.state.provenance.elements[0].reviewer, 'ann');
    assert.deepEqual(page.errors.filter(e => e.type !== 'log'), []);
  } finally { await env.done(); }
});

test('overlay without a service: records in local storage and in the export file', async (t) => {
  const env = await setup(t); if (!env) return;
  const { page, srv, dir } = env;
  try {
    const cfg = { ...CONFIG, service: undefined };
    writeFileSync(join(dir, 'local.html'), pageHtml(cfg));
    await page.goto(srv.url + 'local.html', { ready: 'window.__tuxOverlay && window.__tuxLive' });
    await page.eval('__tuxOverlay.setMode("edit", true); __tuxOverlay.select("fx.card"); __tuxOverlay.change({ css: { "background-color": "#ff0000" }, note: "red" })');
    await page.goto(srv.url + 'local.html', { ready: 'window.__tuxOverlay && window.__tuxLive' });
    await until(() => page.eval('getComputedStyle(document.querySelector(".card")).backgroundColor === "rgb(255, 0, 0)"'), { what: 'local record applied after reload' });
    const doc = await page.eval('__tuxOverlay.exportFeedback()');
    assert.equal(doc.overrides.length, 1); assert.equal(doc.overrides[0].note, 'red');
    assert.equal(srv.state.log.length, 0, 'no service call');
  } finally { await env.done(); }
});
