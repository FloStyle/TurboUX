// tux/lib/overrides.mjs: record validation, writes, CSS text; and the browser copy in
// runtime/live-bridge.js gives the same CSS text and record IDs (no browser: node:vm).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { validateRecord, validateOverrides, applyWrite, cssText, selectorFor, recordId, splitSelectorList, emptyOverrides, sanitizeTemplate, configComponents, configTokens, isActive, wrapLayer } from '../../tux/lib/overrides.mjs';
import { forbiddenNames } from './helpers/markers.mjs';

const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tux');
const IDMAPS = [
  { screen: 'shop', when: "st.screen === 'shop'", elements: [{ id: 'shop.title', selector: '.title, .sub > b' }, { id: 'shop.tile[*]', selector: '.tile' }] },
  { screen: '_shared', when: 'true', elements: [{ id: 'shared.bar', selector: '#S .bar' }] },
];
const rec = (o) => ({ target: { id: 'shop.title' }, screen: 'shop', state: null, css: { translate: '10px 4px' }, note: '', author: 'ann', date: '2026-12-03T10:00:00.000Z', status: 'pending', ...o });

test('validateRecord: normal record, id from target and scope, camelCase names', () => {
  const v = validateRecord(rec({ css: { translate: '10px 4px', backgroundColor: '#123', fontSize: '22px', opacity: '0.5' } }));
  assert.ok(v.ok, v.errors.join('; '));
  assert.equal(v.record.id, recordId({ id: 'shop.title' }, null));
  assert.deepEqual(v.record.css, { translate: '10px 4px', 'background-color': '#123', 'font-size': '22px', opacity: '0.5' });
  assert.notEqual(recordId({ id: 'shop.title' }, null), recordId({ id: 'shop.title' }, 'shop.main'), 'state scope is part of the id');
  assert.equal(recordId({ id: 'a[*]', index: 2, path: '#S > p' }), recordId({ id: 'a[*]', index: 2, path: '#S > q' }), 'the path of an indexed item does not change its id');
});

test('validateRecord: refuses unsafe or unknown values', () => {
  const bad = [
    [{ css: { background: 'url(x.png)' } }, /not an allowed property/],
    [{ css: { color: 'red;}body{x:y' } }, /forbidden/],
    [{ css: { color: 'expression(alert(1))' } }, /forbidden/],
    [{ css: { color: 'red !important' } }, /forbidden/],
    [{ css: { 'font-size': '12em' } }, /wrong form/],
    [{ css: { display: 'block' } }, /wrong form/],
    [{ css: { translate: '10px' }, target: { path: '#S > a{}' } }, /safe CSS path/],
    [{ target: { id: 'shop.tile[*]' } }, /needs target.path/],
    [{ css: {} }, /needs css or text/],
    [{ text: 'x'.repeat(2001), css: {} }, /text must be/],
    [{ state: 'shop.main' }, /needs stateKey/],
    [{ id: 'o-00000000' }, /id must be/],
    [{ status: 'done' }, /status must be/],
    [{ op: 'move' }, /op must be/],
    [{ tokens: { width: 'x' } }, /not a token property/],
    [{ offToken: 'yes' }, /offToken/],
  ];
  for (const [o, re] of bad) {
    const v = validateRecord(rec(o));
    assert.equal(v.ok, false, JSON.stringify(o));
    assert.match(v.errors.join('; '), re);
  }
  assert.ok(validateRecord(rec({ css: { display: 'none', visibility: 'hidden', 'border-radius': '4px 8px', width: '50%', height: 'auto' } })).ok);
  assert.ok(validateRecord(rec({ css: { color: 'rgb(10 20 30 / 50%)' } })).ok);
});

test('applyWrite: upsert replaces by id, remove, revision +1, invalid write changes nothing', () => {
  let doc = emptyOverrides();
  const a = validateRecord(rec()).record;
  let r = applyWrite(doc, { upsert: [rec()] });
  assert.deepEqual(r.errors, []); assert.equal(r.doc.revision, 1); assert.equal(r.doc.records.length, 1);
  r = applyWrite(r.doc, { upsert: [rec({ css: { translate: '1px 1px' } })] });
  assert.equal(r.doc.records.length, 1, 'same target and scope: one record'); assert.equal(r.doc.records[0].css.translate, '1px 1px'); assert.equal(r.doc.revision, 2);
  const bad = applyWrite(r.doc, { upsert: [rec({ css: { color: 'url(' } })] });
  assert.equal(bad.changed, 0); assert.equal(bad.doc.revision, 2); assert.ok(bad.errors.length);
  r = applyWrite(r.doc, { remove: [a.id] });
  assert.equal(r.doc.records.length, 0); assert.equal(r.doc.revision, 3);
  const v = validateOverrides({ version: 1, revision: 4, records: [rec(), rec(), { nope: 1 }] });
  assert.equal(v.doc.records.length, 1); assert.equal(v.errors.length, 2);
});

test('selectorFor and cssText: map selector under the stage, path for an item, state-key prefix', () => {
  const opts = { idMaps: IDMAPS, stage: '#S' };
  assert.deepEqual(splitSelectorList('.a, .b:is(.c, .d) > [x="1,2"]'), ['.a', '.b:is(.c, .d) > [x="1,2"]']);
  assert.equal(selectorFor(rec(), opts), '#S .title, #S .sub > b');
  assert.equal(selectorFor(rec({ target: { id: 'shared.bar' } }), opts), '#S .bar');
  assert.equal(selectorFor(rec({ target: { id: 'shop.tile[*]', index: 2, path: '#S > div.tile:nth-of-type(2)' } }), opts), '#S > div.tile:nth-of-type(2)');
  assert.equal(selectorFor(rec({ target: { path: '#S > p' }, state: 'shop.main', stateKey: 'home/shop' }), opts), 'html[data-tux-key="home/shop"] #S > p');
  const css = cssText([rec(), rec({ target: { path: '#S > p' }, css: {}, text: 'only text' }), rec({ target: { id: 'nope' }, css: { opacity: '0' } })], opts);
  assert.equal(css, '#S .title, #S .sub > b{translate:10px 4px !important}', 'text-only and unknown targets give no rule');
});

// The bridge in a tiny fake window: it must stay inert (top level, no tux-state) and its CSS copy
// must give the same text as the module.
function loadBridge(tux) {
  const attrs = {};
  const w = {
    __TUX__: tux, location: { search: '', hash: '', origin: 'http://127.0.0.1:1', href: 'http://127.0.0.1:1/' },
    setTimeout: () => { throw new Error('timer used'); }, setInterval: () => { throw new Error('timer used'); },
    // The only listener allowed at top level: the key listener (window, capture) of the hotkeys.
    keyListeners: [],
    addEventListener: (type, fn, capture) => { if (!/^key(down|up|press)$/.test(type) || capture !== true) throw new Error('listener added: ' + type); w.keyListeners.push({ type, fn }); },
    URLSearchParams, Math, String, Array, Object, RegExp, JSON, Promise, Map, Set,
    document: { readyState: 'loading', addEventListener: () => {}, querySelector: () => null, getElementById: () => null,
      createElement: () => ({}), head: { appendChild: (el) => { w.styleEl = el; } },
      documentElement: { hasAttribute: k => k in attrs, removeAttribute: k => { delete attrs[k]; }, setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: k => attrs[k] } },
  };
  w.window = w; w.parent = w;
  w.setTimeout.bind = () => w.setTimeout; w.setInterval.bind = () => w.setInterval;
  vm.createContext(w);
  vm.runInContext(readFileSync(join(toolDir, 'runtime', 'live-bridge.js'), 'utf8'), w);
  return w;
}

test('live-bridge.js: inert at top level, same CSS text and record ids as overrides.mjs', () => {
  const src = readFileSync(join(toolDir, 'runtime', 'live-bridge.js'), 'utf8');
  assert.ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(src), 'non-ASCII character');
  assert.doesNotMatch(src, forbiddenNames());
  assert.doesNotMatch(src, /#S\b/, 'no stage selector of a fixture');
  const records = [rec(), rec({ target: { id: 'shop.tile[*]', index: 3, path: '#S > div.tile:nth-of-type(3)' }, state: 's1', stateKey: 'a/"b"', css: { width: '10px', 'font-weight': '700' } }), rec({ target: { path: '#S > i' }, css: { display: 'none' } }),
    rec({ target: { path: '#S > p' }, css: { opacity: '0' }, status: 'proposed' }), rec({ target: { path: '#S > q' }, css: { position: 'relative', left: '3px', top: '-2px' }, status: 'requested' }),
    { op: 'insert', id: 'i-abc123', component: 'badge', target: { path: '#S' }, index: 2, css: { translate: '5px 6px' }, text: { label: 'x' }, status: 'pending' }]
    .map(r => validateRecord(r).record);
  assert.ok(records.every(Boolean));
  const w = loadBridge({ project: { id: 't', stage: { selector: '#S' }, runtime: {} }, ids: IDMAPS, overrides: { revision: 1, records } });
  const L = w.__tuxLive;
  assert.equal(L.overrides.css(), cssText(records, { idMaps: IDMAPS, stage: '#S' }));
  assert.equal(w.styleEl.id, 'tux-overrides');
  assert.equal(w.styleEl.textContent, wrapLayer(L.overrides.css()), 'the style element holds the text in the override layer');
  for (const r of records) if (r.op !== 'insert') assert.equal(L.recordId(r.target, r.state), r.id);
  assert.equal(L.overrides.validValue('color', '#fff'), true);
  assert.equal(L.overrides.validValue('color', 'red;x'), false);
  assert.equal(L.overrides.validValue('translate', '-3.5px 12px'), true);
  assert.equal(L.overrides.validValue('opacity', '2'), false);
  // A plain key passes untouched; a hotkey with no overlay and no parent is stopped and does nothing else.
  assert.deepEqual(w.keyListeners.map(l => l.type), ['keydown', 'keyup', 'keypress']);
  const ev = (o) => { const e = { type: 'keydown', altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, code: 'KeyW', key: 'w', stopped: 0, ...o }; e.preventDefault = () => { e.stopped++; }; e.stopImmediatePropagation = () => { e.stopped++; }; w.keyListeners[0].fn(e); return e.stopped; };
  assert.equal(ev({}), 0, 'a game key reaches the page');
  assert.equal(ev({ altKey: true, shiftKey: true, code: 'KeyE' }), 2, 'an overlay hotkey is taken from the page');
  assert.equal(ev({ altKey: true, shiftKey: true, code: 'KeyX' }), 0, 'the leave key is not taken in a top-level page');
});

test('insert records: component check, id form, text props, no HTML; status; CSS of inserts and of active records only', () => {
  const ins = (o) => ({ op: 'insert', component: 'badge', target: { path: '#S' }, index: 1, css: { translate: '10px 0px' }, text: { label: 'Hi' }, author: 'ann', status: 'pending', ...o });
  const v = validateRecord(ins(), { components: ['badge'] });
  assert.ok(v.ok, v.errors.join('; ')); assert.match(v.record.id, /^i-[0-9a-z]{6,40}$/); assert.deepEqual(v.record.text, { label: 'Hi' });
  assert.ok(validateRecord(ins({ css: {}, text: undefined })).ok, 'an insert alone is a change');
  assert.match(validateRecord(ins(), { components: { components: [{ id: 'other' }] } }).errors.join(), /not in the component registry/);
  assert.match(validateRecord(ins({ html: '<b>x</b>' })).errors.join(), /cannot carry HTML/);
  assert.match(validateRecord(ins({ id: 'o-12345678' })).errors.join(), /id of an insert/);
  assert.match(validateRecord(ins({ id: 'i-ab"x' })).errors.join(), /id of an insert/);
  assert.match(validateRecord(ins({ text: 'flat' })).errors.join(), /text of an insert/);
  assert.match(validateRecord(ins({ component: 'a b' })).errors.join(), /component must be/);
  assert.equal(validateRecord(ins({ id: 'i-keep123' })).record.id, 'i-keep123');
  for (const s of ['pending', 'requested', 'rejected', 'proposed']) assert.ok(validateRecord(rec({ status: s, reason: 'r' })).ok, s);
  assert.deepEqual(['pending', 'requested', 'rejected', 'proposed', 'applied'].map(s => isActive({ status: s })), [true, true, false, false, false]);
  const p = validateRecord(rec({ status: 'proposed', source: { concept: 'c1' }, tokens: { color: 'color.a' }, offToken: true, css: { color: '#fff' } })).record;
  assert.deepEqual([p.source, p.tokens, p.offToken], [{ concept: 'c1' }, { color: 'color.a' }, true]);
  // Two inserts under one parent: two records (the ID is not made from the target).
  const d = applyWrite(emptyOverrides(), { upsert: [ins({ id: 'i-aaaaaa1' }), ins({ id: 'i-aaaaaa2' })] }, { components: ['badge'] });
  assert.equal(d.doc.records.length, 2);
  assert.equal(applyWrite(d.doc, { upsert: [ins({ id: 'i-aaaaaa3', component: 'nope' })] }, { components: ['badge'] }).errors.length, 1);
  const opts = { idMaps: IDMAPS, stage: '#S' };
  const css = cssText([rec(), ins({ id: 'i-aaaaaa1' }), rec({ target: { path: '#S > p' }, status: 'rejected' }), ins({ id: 'i-aaaaaa2', status: 'proposed' })], opts);
  assert.equal(css, '#S .title:not([data-tux-inserted]):not([data-tux-inserted] *), #S .sub > b:not([data-tux-inserted]):not([data-tux-inserted] *){translate:10px 4px !important}\n#S [data-tux-inserted="i-aaaaaa1"]{translate:10px 0px !important}');
  assert.equal(cssText([rec({ status: 'proposed' })], opts), '', 'a proposed record changes nothing');
});

test('sanitizeTemplate and the config registries', () => {
  const dirty = '<div class="c" onclick="x()" ONMOUSEOVER=\'y\' id="a"><script>alert(1)</script><a href="jav&#x61;script:alert(1)">l</a><a href="/ok">ok</a>' +
    '<img src="javascript:alert(1)"><iframe src="x"></iframe><object data="x"></object><embed src="x"><link rel="stylesheet" href="x"><meta http-equiv="refresh" content="0"><svg><a xlink:href="javascript:1">s</a></svg>' +
    '<span style="background:url(javascript:alert(1))">t</span><p>onclick=text stays</p></div>';
  const s = sanitizeTemplate(dirty);
  assert.doesNotMatch(s, /<script|<iframe|<object|<embed|<link|<meta|onclick=["']|onmouseover|javascript|jav&#x61;/i);
  assert.match(s, /<a href="\/ok">ok<\/a>/); assert.match(s, /<p>onclick=text stays<\/p>/); assert.match(s, /^<div class="c" id="a">/);
  const reg = { components: [{ id: 'badge', title: 'Badge', template: 'templates/badge.html', props: [{ name: 'label', kind: 'text' }, { name: 'bad name', kind: 'text' }] }, { id: 'none', template: null }, { id: 'gone', template: 'templates/gone.html' }] };
  const warn = [];
  const out = configComponents(reg, f => f === 'templates/badge.html' ? '<div onclick="x"><b>B</b><script>1</script></div>' : null, m => warn.push(m));
  assert.deepEqual(out, [{ id: 'badge', title: 'Badge', pattern: null, status: 'mapped', template: '<div><b>B</b></div>', props: [{ name: 'label', kind: 'text' }] }]);
  assert.match(warn.join(), /gone/);
  const tk = configTokens({ groups: { color: [{ name: 'c.1', value: '#fff', uses: 2 }, { name: 'c.2', value: 'url(x)', uses: 9 }, { name: 'c.3', value: 'rgb(1, 2, 3)', uses: 5 }], fontSize: [{ name: 's.1', value: '12px' }, { name: 's.bad', value: '1em' }], radius: [], fontFamily: [{ name: 'f.1', value: '"Roboto", sans-serif' }] } });
  assert.deepEqual(tk, { color: [{ name: 'c.3', value: 'rgb(1, 2, 3)' }, { name: 'c.1', value: '#fff' }], fontSize: [{ name: 's.1', value: '12px' }], radius: [], fontFamily: [{ name: 'f.1', value: '"Roboto", sans-serif' }] });
  assert.equal(configTokens({}), null);
});
