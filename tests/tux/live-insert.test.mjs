// Live runtime, gap-closing wave (live-contract.md 9 and 10.1) on a small synthetic page: insert of a
// component (sanitized clone, stable across re-renders, move, retext, delete), tokens in the Edit
// property box, proposed records as ghosts, the concept picture, the user name, the tree message,
// the pulse (no poll when embedded), and the service read at load as the truth for the records.
// Skipped when no Edge or Chrome is installed. Ports: any free port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startLiveServer, until, sleep, drag } from './live-service.mjs';
import { recordId } from '../../tux/lib/overrides.mjs';

const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tux');
const BRIDGE = readFileSync(join(toolDir, 'runtime', 'live-bridge.js'), 'utf8');
const OVERLAY = readFileSync(join(toolDir, 'runtime', 'overlay.js'), 'utf8');
const PID = 'fx.live';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

// The template is NOT sanitized here: the page must clean it again (defence in depth).
const COMPONENTS = [{ id: 'fx.badge', title: 'Badge', props: [{ name: 'label', kind: 'text' }],
  template: '<div class="badge" id="dup" onclick="window.__pwned=1"><span class="bt" data-tux-prop="label">New</span><script>window.__pwned=2</script><img class="ic" src="javascript:window.__pwned=3"><iframe src="about:blank"></iframe></div>' }];
const TOKENS = { color: [{ name: 'color.brand.1', value: '#ff0000' }, { name: 'color.card.1', value: '#345' }, { name: 'color.ink.1', value: '#ffffff' }],
  fontSize: [{ name: 'size.1', value: '20px' }, { name: 'size.2', value: '32px' }], radius: [{ name: 'radius.1', value: '8px' }], fontFamily: [] };
const CONFIG = {
  project: { id: PID, title: 'Live fixture', stage: { selector: '#S', designWidth: 1920, designHeight: 1080, chrome: { hide: ['.side'], css: '.wrap{padding:0}' } },
    runtime: { ready: "typeof render === 'function' && !!document.querySelector('#S .card')", stateKey: 'st.screen' } },
  ids: [{ screen: 'a', when: 'true', elements: [{ id: 'fx.card', selector: '.card', component: 'card' }, { id: 'fx.title', selector: '.title' }, { id: 'fx.tile[*]', selector: '.tile' }] }],
  provenance: { version: 1, assets: [], elements: [] },
  grid: { v: [0, 100, 500, 1920], h: [0, 100, 1080], step: 10 },
  states: [{ id: 's.a', title: 'A', screen: 'scr.a', setup: ["go('a')"] }],
  stateDefaults: { before: [], settleMs: 0 },
  screens: [{ id: 'scr.a', title: 'A', default: 's.a', states: ['s.a'], keys: ['a'] }],
  overrides: { version: 1, revision: 0, records: [] },
  components: COMPONENTS, tokens: TOKENS,
  service: { base: `/api/live/${PID}` },
  build: { mode: 'test' },
};
const json = v => JSON.stringify(v).replace(/</g, '\\u003c');
function pageHtml(config) {
  return `<!doctype html><html><head><meta charset="utf-8">
<script id="tux-config">window.__TUX__ = ${json(config)};</script>
<script id="tux-live">${BRIDGE}</script>
<script id="tux-overlay">${OVERLAY}</script>
<style>body{margin:0;background:#111}.wrap{display:flex;padding:10px}.stage{width:960px;height:540px;overflow:hidden;flex:none}
#S{position:relative;width:1920px;height:1080px;transform:scale(.5);transform-origin:0 0;background:#222}
.card{position:absolute;left:100px;top:100px;width:300px;height:200px;background:#345}
.title{position:absolute;left:20px;top:20px;font-size:20px;color:#fff}.tile{position:absolute;top:600px;width:120px;height:120px;background:#567}
.badge{width:100px;height:40px;background:#a33;color:#fff;font-size:20px}.side{width:200px;height:300px;background:#333}</style></head>
<body><div class="wrap"><div class="stage"><div id="S"></div></div><div class="side">side tools</div></div>
<script>
let st = { screen: 'a' };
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
  const dir = mkdtempSync(join(tmpdir(), 'tux-live-ins-'));
  writeFileSync(join(dir, 'child.html'), pageHtml(CONFIG));
  writeFileSync(join(dir, 'parent.html'), PARENT('child.html?tux-embed=1&tux-state=s.a'));
  mkdirSync(join(dir, 'live', PID, 'concept'), { recursive: true });
  writeFileSync(join(dir, 'live', PID, 'concept', 'a.png'), Buffer.from(PNG, 'base64'));
  const srv = await startLiveServer({ root: dir, ports: [0], projectId: PID, provenance: CONFIG.provenance, components: COMPONENTS.map(c => c.id) });
  let browser;
  try { browser = await launch({ width: 1280, height: 800, port: 0 }); } catch (e) { await srv.close(); rmSync(dir, { recursive: true, force: true }); t.skip('no browser: ' + e.message); return null; }
  const page = await browser.newPage({ width: 1280, height: 800 });
  return { dir, srv, browser, page, done: async () => { await browser.close(); await srv.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const SR = 'document.querySelector("tux-overlay").shadowRoot';

test('insert: sanitized clone, stable across re-renders, move, retext, tokens, tree, delete; ghost; concept', async (t) => {
  const env = await setup(t); if (!env) return;
  const { page, srv } = env;
  try {
    const ev = s => page.eval(s);
    const url = srv.url + 'child.html?tux-state=s.a';
    await page.goto(url, { ready: 'window.__tuxLive && __tuxLive.entered()' });
    const rect = sel => ev(`(function(){var s=document.querySelector('#S').getBoundingClientRect(),e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;var r=e.getBoundingClientRect(),k=s.width/1920;return [r.left-s.left,r.top-s.top,r.width,r.height].map(function(v){return Math.round(v/k*100)/100;});})()`);
    const screenPoint = d => ev(`(function(){var s=document.querySelector('#S').getBoundingClientRect(),k=s.width/1920;return [s.left+${d[0]}*k, s.top+${d[1]}*k];})()`);
    const rec0 = () => srv.state.overrides.records[0];

    // User name from the application, then Edit mode and an insert at a point (design pixels).
    await ev('__tuxOverlay.live({ tux: "user", name: "ann" }); __tuxOverlay.setMode("edit", true)');
    assert.equal(await ev('__tuxOverlay.author()'), 'ann');
    await ev('__tuxOverlay.live({ tux: "insert", component: "fx.badge", at: [700, 400] })');
    await until(() => srv.state.overrides.records.length === 1, { what: 'insert record on the server' });
    const r = rec0();
    assert.equal(r.op, 'insert'); assert.equal(r.component, 'fx.badge'); assert.match(r.id, /^i-[0-9a-z]+$/);
    assert.deepEqual(r.target, { path: '#S' }); assert.equal(r.state, 's.a'); assert.equal(r.stateKey, 'a');
    assert.equal(r.author, 'ann'); assert.equal(r.status, 'pending'); assert.equal(r.css.translate, '700px 400px');
    assert.equal(r.html, undefined, 'no HTML in the record');
    const ins = `#S [data-tux-inserted="${r.id}"]`;
    assert.deepEqual(await rect(ins), [700, 400, 100, 40]);
    // The clone is clean: no on* attribute, no script, no iframe, no javascript: URL, no id.
    assert.deepEqual(await ev(`(function(){var n=document.querySelector(${JSON.stringify(ins)});return [n.hasAttribute('onclick'), n.querySelectorAll('script,iframe').length, n.querySelector('img').hasAttribute('src'), n.hasAttribute('id'), n.querySelector('.bt').textContent, !!window.__pwned];})()`),
      [false, 0, false, false, 'New', false]);
    assert.deepEqual(await ev('__tuxOverlay.selected() && [__tuxOverlay.selected().id, __tuxOverlay.selected().inserted, __tuxOverlay.selected().idSource]'), [r.id, r.id, 'insert']);

    // The page renders again (innerHTML): the insert is there once, and nothing loops.
    await ev('render()');
    await until(async () => (await ev(`document.querySelectorAll('[data-tux-inserted]').length`)) === 1 && JSON.stringify(await rect(ins)) === '[700,400,100,40]', { what: 'insert after re-render' });
    const mutations = await ev(`new Promise(function (ok) { var n = [], o = new MutationObserver(function (l) { l.forEach(function (m) { n.push(m.type + ':' + (m.attributeName || '') + ':' + (m.target.className || m.target.nodeName)); }); }); o.observe(document.querySelector('#S'), { childList: true, subtree: true, characterData: true, attributes: true }); setTimeout(function () { o.disconnect(); ok(n); }, 400); })`);
    assert.deepEqual(mutations, [], 'no write loop');
    await ev('render(); render(); render()');
    await sleep(150);
    assert.equal(await ev(`document.querySelectorAll('[data-tux-inserted]').length`), 1, 'no duplicate');

    // Move with a real drag (Alt = no snap): the insert record gets the new translate.
    await drag(page, await screenPoint([750, 420]), await screenPoint([800, 430]), { moveModifiers: 1 });
    await until(() => rec0() && rec0().css.translate === '750px 410px', { what: 'moved insert' });
    assert.equal(srv.state.overrides.records.length, 1, 'still one record'); assert.equal(rec0().id, r.id);
    assert.deepEqual(await rect(ins), [750, 410, 100, 40]);

    // Retext (text prop), then a re-render: the text stays.
    await ev('__tuxOverlay.change({ text: "Hot" })');
    await until(() => rec0().text && rec0().text.label === 'Hot', { what: 'text prop' });
    await ev('render()');
    await until(() => ev(`document.querySelector(${JSON.stringify(ins + ' .bt')}) && document.querySelector(${JSON.stringify(ins + ' .bt')}).textContent === 'Hot'`), { what: 'text after re-render' });

    // Tokens: a swatch sets the background (token name), a free color sets offToken, a size from the list.
    await until(() => ev(`!!${SR}.querySelector('[data-tk="bg"][title^="color.brand.1"]')`), { what: 'swatches' });
    await ev(`${SR}.querySelector('[data-tk="bg"][title^="color.brand.1"]').click()`);
    await until(() => rec0().css['background-color'] === '#ff0000', { what: 'token pick' });
    assert.deepEqual(rec0().tokens, { 'background-color': 'color.brand.1' }); assert.equal(rec0().offToken, undefined);
    await ev(`(function(){var i=${SR}.querySelector('input[data-e="color"]');i.value='#123456';i.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await until(() => rec0().css.color === '#123456', { what: 'free value' });
    assert.equal(rec0().offToken, true);
    await until(() => ev(`!!${SR}.querySelector('select[data-e="fsT"]')`), { what: 'size list' });
    await ev(`(function(){var s=${SR}.querySelector('select[data-e="fsT"]');s.value='32px';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await until(() => rec0().css['font-size'] === '32px', { what: 'size token' });
    assert.deepEqual(rec0().tokens, { 'background-color': 'color.brand.1', 'font-size': 'size.2' });
    assert.equal(await ev(`getComputedStyle(document.querySelector(${JSON.stringify(ins)})).backgroundColor`), 'rgb(255, 0, 0)');
    assert.equal(await ev('__tuxOverlay.selected().tokens.background'), 'color.brand.1');
    // A "set" record on the card skips the clone (same classes are possible): the CSS rule excludes inserts.
    assert.match(await ev('document.getElementById("tux-overrides").textContent'), /\[data-tux-inserted="i-/);

    // Tree: mapped elements in document order with depth, plus the insert.
    const tree = await ev('__tuxOverlay.tree()');
    assert.deepEqual(tree.map(n => [n.id, n.index, n.depth, n.inserted]), [['fx.card', null, 0, null], ['fx.title', null, 1, null], ['fx.tile[*]', 1, 0, null], ['fx.tile[*]', 2, 0, null], [r.id, null, 0, r.id]]);
    assert.equal(tree[4].component, 'fx.badge'); assert.deepEqual(tree[0].rect, [100, 100, 300, 200]);

    // Delete removes the record and the node.
    await ev('__tuxOverlay.select(' + JSON.stringify(r.id) + ')');
    await page.press('Delete');
    await until(() => srv.state.overrides.records.length === 0, { what: 'insert removed' });
    await until(async () => (await ev(`document.querySelectorAll('[data-tux-inserted]').length`)) === 0, { what: 'node removed' });
    // A point inside a mapped container with children (the card): the insert goes under it.
    const id2 = await ev('__tuxOverlay.insert("fx.badge", [150, 150])');
    await until(() => srv.state.overrides.records.length === 1, { what: 'insert in the card' });
    assert.deepEqual(rec0().target, { id: 'fx.card' }); assert.equal(rec0().state, null, 'a unique mapped parent: all states');
    assert.equal(await ev(`document.querySelector('.card > [data-tux-inserted="${id2}"]') !== null`), true);
    await ev('__tuxOverlay.removeOverride()');
    await until(() => srv.state.overrides.records.length === 0, { what: 'second insert removed' });

    // A proposed record: a ghost, not applied; Accept makes it pending and applied.
    const prop = { id: recordId({ id: 'fx.card' }, null), target: { id: 'fx.card' }, screen: 'scr.a', state: null, stateKey: null, css: { translate: '300px 0px' }, note: 'from concept', author: 'tool', date: '2026-12-04T00:00:00Z', status: 'proposed', source: { concept: 'c1' } };
    srv.state.overrides = { version: 1, revision: srv.state.overrides.revision + 1, records: [prop] };
    await ev('__tuxOverlay.live({ tux: "reload", what: "overrides" })');
    await until(() => ev(`!!${SR}.querySelector('.box.ghost')`), { what: 'ghost drawn' });
    assert.deepEqual(await rect('.card'), [100, 100, 300, 200], 'a proposed record is not applied');
    const ghost = await ev(`(function(){var g=${SR}.querySelector('.box.ghost').getBoundingClientRect(),c=document.querySelector('.card').getBoundingClientRect();return [Math.round(g.left-c.left), Math.round(g.width-c.width)];})()`);
    assert.deepEqual(ghost, [150, 0], 'ghost at the proposed place (300 design px at scale 0.5)');
    await ev(`${SR}.querySelector('.gact button[data-g="accept"]').click()`);
    await until(() => rec0() && rec0().status === 'pending', { what: 'accepted' });
    assert.deepEqual(rec0().source, { concept: 'c1' });
    await until(async () => (await rect('.card'))[0] === 400, { what: 'applied after accept' });
    await until(async () => (await ev(`${SR}.querySelectorAll('.box.ghost').length`)) === 0, { what: 'no ghost after accept' });
    await ev('__tuxOverlay.select("fx.card"); __tuxOverlay.removeOverride()');
    await until(() => srv.state.overrides.records.length === 0, { what: 'cleanup' });

    // Concept picture: only same-origin under /live/; drawn over the stage, never in it; null removes it.
    await ev('__tuxOverlay.setMode("edit", false); __tuxOverlay.live({ tux: "concept", url: "http://example.com/a.png", opacity: 0.5 })');
    assert.equal(await ev('__tuxOverlay.concept()'), null, 'other origin refused');
    await ev(`__tuxOverlay.live({ tux: "concept", url: "/live/${PID}/../../x.png", opacity: 0.5 })`);
    assert.equal(await ev('__tuxOverlay.concept()'), null, 'outside /live/ refused');
    await ev(`__tuxOverlay.live({ tux: "concept", url: "/live/${PID}/concept/a.png", opacity: 0.4, blend: "difference" })`);
    await until(() => ev('(function(){var h=document.querySelector("tux-concept");return h && h.shadowRoot.querySelector("img").naturalWidth === 1;})()'), { what: 'concept picture loaded' });
    const c = await ev(`(function(){var h=document.querySelector("tux-concept"),s=document.querySelector("#S"),a=h.getBoundingClientRect(),b=s.getBoundingClientRect(),cs=getComputedStyle(h);return { inStage: s.contains(h), box: [a.left-b.left,a.top-b.top,a.width-b.width,a.height-b.height].map(Math.round), opacity: cs.opacity, blend: cs.mixBlendMode, pe: cs.pointerEvents };})()`);
    assert.deepEqual(c, { inStage: false, box: [0, 0, 0, 0], opacity: '0.4', blend: 'difference', pe: 'none' });
    assert.equal(await ev('document.querySelector("#S").querySelectorAll("tux-concept,tux-overlay,img").length'), 0, 'nothing in the stage');
    await ev('__tuxOverlay.live({ tux: "concept", url: null })');
    assert.equal(await ev('!!document.querySelector("tux-concept") || !!__tuxOverlay.concept()'), false);
    assert.deepEqual(page.errors.filter(e => e.type !== 'log'), []);
  } finally { await env.done(); }
});

test('embedded: user message, insert at the center, tree watch, selected tokens, concept answer, pulse with no poll', async (t) => {
  const env = await setup(t); if (!env) return;
  const { page, srv } = env;
  try {
    const ev = s => page.eval(s);
    await page.goto(srv.url + 'parent.html', { ready: 'window.msgs && msgs.some(function (m) { return m.tux === "entered"; })' });
    const f = 'document.getElementById("f").contentWindow';
    const postF = m => ev(`${f}.postMessage(${JSON.stringify(m)}, location.origin)`);
    const last = (type, extra = 'true') => ev(`msgs.filter(function (m) { return m.tux === ${JSON.stringify(type)} && (${extra}); }).pop()`);
    await postF({ tux: 'user', name: 'bob' });
    await postF({ tux: 'mode', edit: true, comments: true });
    await postF({ tux: 'tree', watch: true });
    const t1 = await until(() => last('tree'), { what: 'tree answer' });
    assert.deepEqual(t1.nodes.map(n => n.id), ['fx.card', 'fx.title', 'fx.tile[*]', 'fx.tile[*]']);
    assert.equal(t1.screen, 'scr.a');

    await postF({ tux: 'insert', component: 'fx.badge', at: null });
    const done = await until(() => last('inserted'), { what: 'inserted message' });
    assert.equal(done.ok, true);
    await until(() => srv.state.overrides.records.length === 1, { what: 'record' });
    assert.equal(srv.state.overrides.records[0].author, 'bob', 'author from the user message');
    const center = await ev(`(function(){var d=${f}.document,s=d.querySelector('#S').getBoundingClientRect(),n=d.querySelector('[data-tux-inserted]').getBoundingClientRect(),k=s.width/1920;return [Math.round((n.left+n.width/2-s.left)/k), Math.round((n.top+n.height/2-s.top)/k)];})()`);
    assert.deepEqual(center, [960, 540], 'at the center of the stage');
    // The tree changed (an insert): the watch posts it again.
    const t2 = await until(() => last('tree', 'm.nodes.some(function (n) { return n.inserted; })'), { what: 'tree after insert' });
    assert.equal(t2.nodes.at(-1).inserted, done.id);
    // An unknown component: refused, nothing written.
    await postF({ tux: 'insert', component: 'nope', at: [10, 10] });
    const bad = await until(() => last('inserted', 'm.component === "nope"'), { what: 'refused insert' });
    assert.equal(bad.ok, false); assert.equal(srv.state.overrides.records.length, 1);
    // The server refuses an insert of a component outside the registry (validation of overrides.mjs).
    assert.equal(await ev(`${f}.fetch('/api/live/${PID}/overrides', { method: 'POST', headers: { 'X-TurboUI-Key': 'test-key', 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: ${srv.state.overrides.revision}, upsert: [{ op: 'insert', component: 'evil', target: { path: '#S' }, css: {}, status: 'pending' }] }) }).then(function (r) { return r.status; })`), 400);

    // "selected" carries the token name of each style value.
    await postF({ tux: 'select', id: 'fx.card' });
    const sel = await until(() => last('selected', 'm.element && m.element.id === "fx.card"'), { what: 'selected' });
    assert.equal(sel.element.tokens.background, 'color.card.1');
    assert.equal(sel.element.tokens.color, null, 'black text: no token');

    await postF({ tux: 'concept', url: `/live/${PID}/concept/a.png`, opacity: 0.5, blend: 'normal' });
    const ca = await until(() => last('concept'), { what: 'concept answer' });
    assert.deepEqual([ca.ok, ca.blend, ca.opacity], [true, 'normal', 0.5]);

    // Pulse: embedded, the page does not poll; a reload message reads once.
    const gets = what => srv.state.log.filter(l => l.method === 'GET' && l.what === what).length;
    const g0 = { f: gets('feedback'), o: gets('overrides') };
    await sleep(5600);
    assert.deepEqual({ f: gets('feedback'), o: gets('overrides') }, g0, 'no poll in embed mode');
    await postF({ tux: 'reload', what: 'feedback' });
    await until(() => gets('feedback') === g0.f + 1, { what: 'read on reload' });
    assert.deepEqual(page.errors.filter(e => e.type !== 'log'), []);
  } finally { await env.done(); }
});

test('embedded: Inspect, Comment and Edit each take a real click; the page never sees it (integration pass)', async (t) => {
  const env = await setup(t); if (!env) return;
  const { page, srv } = env;
  try {
    const ev = s => page.eval(s);
    await page.goto(srv.url + 'parent.html', { ready: 'window.msgs && msgs.some(function (m) { return m.tux === "entered"; })' });
    const f = 'document.getElementById("f").contentWindow';
    const postF = m => ev(`${f}.postMessage(${JSON.stringify(m)}, location.origin)`);
    // A page click handler, registered after the overlay, as a game page does: it must not run.
    await ev(`${f}.__clicks = 0; ${f}.document.addEventListener('click', function () { ${f}.__clicks++; })`);
    // The point of the card in the parent page (the frame is at 0,0; the stage is scaled by 0.5).
    const at = await ev(`(function(){var r=${f}.document.querySelector('.card').getBoundingClientRect();return [r.left+r.width/2, r.top+r.height/2];})()`);
    const click = async () => {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0], y: at[1] });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at[0], y: at[1], button: 'left', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at[0], y: at[1], button: 'left', clickCount: 1 });
    };
    // With all modes off, the click reaches the page.
    await click(); await sleep(150);
    assert.equal(await ev(`${f}.__clicks`), 1, 'modes off: the page has the click');
    for (const mode of ['inspect', 'comments', 'edit']) {
      await postF({ tux: 'mode', inspect: false, comments: false, ai: false, grid: false, edit: false, panel: false, [mode]: true });
      await sleep(100);
      await ev('msgs.length = 0');
      await click();
      // Edit keeps the selection of the same element (no new message): the page state says it.
      const sel = await until(() => ev(`msgs.filter(function (m) { return m.tux === "selected" && m.element; }).map(function (m) { return m.element; }).pop() || (${JSON.stringify(mode)} === 'edit' && ${f}.__tuxOverlay.selected())`), { what: 'selected in ' + mode });
      assert.match(sel.id, /^fx\.(card|title)$/, mode);
      assert.equal(await ev(`${f}.__clicks`), 1, mode + ': the page did not see the click');
    }
    // A top-level page keeps the old rule: Comment alone shows the markers and leaves the clicks to the page.
    assert.deepEqual(page.errors.filter(e => e.type !== 'log'), []);
  } finally { await env.done(); }
});

test('service read at load is the truth (10.1): a server record applies on a build without it; a removed one goes away', async (t) => {
  const env = await setup(t); if (!env) return;
  const { page, srv, dir } = env;
  try {
    const ev = s => page.eval(s);
    const rec = { id: recordId({ id: 'fx.card' }, null), target: { id: 'fx.card' }, screen: 'scr.a', state: null, stateKey: null, css: { opacity: '0.5' }, note: '', author: 'ann', date: '2026-12-04T00:00:00Z', status: 'pending' };
    // 1. Build with no record, the server has one: applied after a plain load.
    srv.state.overrides = { version: 1, revision: 1, records: [rec] };
    await page.goto(srv.url + 'child.html', { ready: 'window.__tuxOverlay' });
    await until(() => ev('getComputedStyle(document.querySelector(".card")).opacity === "0.5"'), { what: 'server record applied' });
    // 2. Build WITH the record (a cached page), the server removed it: gone after a plain load.
    writeFileSync(join(dir, 'cached.html'), pageHtml({ ...CONFIG, overrides: { version: 1, revision: 1, records: [rec] } }));
    srv.state.overrides = { version: 1, revision: 2, records: [] };
    await page.goto(srv.url + 'cached.html', { ready: 'window.__tuxOverlay' });
    await until(() => ev('getComputedStyle(document.querySelector(".card")).opacity === "1"'), { what: 'stale record removed' });
    assert.equal(await ev('document.getElementById("tux-overrides").textContent'), '');
    assert.ok(srv.state.log.some(l => l.method === 'GET' && l.what === 'provenance'), 'provenance read at load');
    // 3. Without a service the config is the source: the record stays.
    writeFileSync(join(dir, 'single.html'), pageHtml({ ...CONFIG, service: undefined, overrides: { version: 1, revision: 1, records: [rec] } }));
    await page.goto(srv.url + 'single.html', { ready: 'window.__tuxOverlay' });
    await sleep(300);
    assert.equal(await ev('getComputedStyle(document.querySelector(".card")).opacity'), '0.5');
  } finally { await env.done(); }
});
