// tux intake check (live-contract.md 9.9): pure checks with no browser, then one small browser run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeFixture } from './helpers/lint-fixture.mjs';
import { runCommand } from './helpers/run-command.mjs';
import { BROWSERS } from '../../tux/lib/cdp.mjs';
import { gridCheck, promptAxesFromHints, rawValues, fontReport, buildReport, reportMarkdown, specSkeleton, externalRefs, SPEC_SECTIONS } from '../../tux/lib/intake.mjs';

const hasBrowser = BROWSERS.some(b => existsSync(b));
const nav = { axes: [
  { id: 'LB/RB', role: 'tabs', glyphs: ['Gamepad_LeftShoulder', 'Gamepad_RightShoulder'], pairs: [['A', 'E']] },
  { id: 'LT/RT', role: 'tabs', glyphs: ['Gamepad_LeftTriggerAxis', 'Gamepad_RightTriggerAxis'], pairs: [['PageUp', 'PageDown']] },
] };
const registry = { version: 1, revision: 1, groups: { color: [{ name: 'c', value: '#fff' }], fontSize: [{ name: 's', value: '18px' }], radius: [{ name: 'r', value: '6px' }], fontFamily: [{ name: 'f', value: 'Demo, sans-serif' }] } };

test('grid check: on a line, near miss, off', () => {
  const grid = { v: [76, 164, 196], h: [52, 156], tolerance: 0.5 };
  const r = gridCheck([{ label: 'a', rect: [76, 156, 88, 100] }, { label: 'b', rect: [79, 52, 200, 104] }], grid, { nearMiss: 6 });
  assert.equal(r.edges, 8);
  assert.equal(r.on, 5);
  assert.equal(r.near, 1);
  assert.deepEqual(r.nearList[0], { block: 'b', edge: 'left', value: 79, line: 76, delta: 3 });
  assert.equal(gridCheck([], null).configured, false);
});

test('prompt axes: a pair by label, a pair by keys, and double navigation', () => {
  assert.deepEqual(promptAxesFromHints(['LB', 'Tabs', 'RB'], nav).map(a => a.axis), ['LB/RB']);
  assert.deepEqual(promptAxesFromHints(['LB'], nav), [], 'one side only is not an axis');
  const two = promptAxesFromHints(['L1', 'R1', 'PageUp', 'PageDown'], nav);
  assert.deepEqual(two.map(a => a.axis), ['LB/RB', 'LT/RT']);
  assert.match(two[1].by, /keys PageUp\/PageDown/);
  assert.equal(promptAxesFromHints(['img/glyphs/Gamepad_LeftTriggerAxis.png', 'Gamepad_RightTriggerAxis'], nav)[0].axis, 'LT/RT');
});

test('raw values, fonts, report, markdown and spec skeleton', () => {
  const html = '<style>.a{color:#fff;font-size:18px}.b{color:#ff0000;font-size:13px;border-radius:6px}</style><link href="https://fonts.example/x.css">';
  const computed = [{ color: 'rgb(255, 255, 255)', fontSize: '18px', family: 'Demo, sans-serif' }, { color: 'rgb(255, 0, 0)', fontSize: '13px', family: 'Other' }, { bg: 'rgb(1, 2, 3)', radius: '6px' }];
  const raw = rawValues({ html, computed, registry });
  assert.deepEqual(raw.source.color.map(v => v.value), ['#ff0000']);
  assert.deepEqual(raw.source.fontSize.map(v => v.value), ['13px']);
  assert.deepEqual(raw.computed.color.map(v => v.value).sort(), ['rgb(1, 2, 3)', 'rgb(255, 0, 0)']);
  assert.deepEqual(raw.computed.radius, []);
  const fonts = fontReport({ faces: [{ family: 'Other', status: 'error' }], used: ['Demo, sans-serif', '"Other", serif'], registry });
  assert.deepEqual(fonts.notInRegistry, ['Other']);
  assert.deepEqual(fonts.failed, ['Other']);
  assert.deepEqual(externalRefs(html + '<svg xmlns="http://www.w3.org/2000/svg">'), ['https://fonts.example/x.css']);
  const measure = { title: 'T', viewport: [1920, 1080], elements: 10, blocks: [{ label: 'div.p', rect: [79, 156, 100, 100] }], hints: ['LB', 'RB', 'LT', 'RT'], computed, fontsUsed: ['Demo', 'Other'], faces: [] };
  const r = buildReport({ name: 'n', source: 'page.html', html, measure, network: { requests: 2, blocked: ['https://fonts.example/x.css'], missing: ['/a.png'] }, errors: [], grid: { v: [76], h: [156], tolerance: 0.5, nearMiss: 6 }, nav, registry, date: '2026-12-04T00:00:00Z' });
  assert.equal(r.format, 'turboux-intake-report');
  assert.equal(r.navigation.tabAxes, 2);
  const rules = r.findings.map(f => f.rule);
  for (const k of ['nav.single-tabs', 'grid.block-on-grid', 'token.no-raw-value', 'fonts', 'offline']) assert.ok(rules.includes(k), k);
  const md = reportMarkdown(r);
  assert.match(md, /Rule conflict: more than one tab-style axis/);
  const spec = specSkeleton(r);
  for (const s of SPEC_SECTIONS) assert.match(spec, new RegExp(`^## ${s}$`, 'm'));
  assert.equal(spec + md, (spec + md).replace(/[^\x09\x0a\x0d\x20-\x7e]/g, ''), 'ASCII only');
});

test('intake check in a browser: no network, findings, files written', { skip: !hasBrowser, timeout: 120000 }, async () => {
  const fx = makeFixture();
  try {
    const p = fx.proj;
    fx.w(join(p, 'rules', 'grid.json'), { design: [1920, 1080], vertical: { margin: 76, columns: 15, columnWidth: 88, gutter: 32 }, horizontal: { lines: [0, 156, 1080] }, tolerance: 0.5, nearMiss: 6 });
    fx.w(join(p, 'rules', 'navigation.json'), nav);
    mkdirSync(join(p, 'tokens'), { recursive: true });
    fx.w(join(p, 'tokens', 'tokens.json'), registry);
    const dir = join(p, 'intake', 'oneshot');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'page.html'), `<!doctype html><html><head><meta charset="utf-8"><title>One shot</title>
<link rel="stylesheet" href="https://fonts.example.invalid/x.css"><style>body{margin:0;background:#000;color:#fff;font:18px sans-serif}
.p{position:absolute;left:79px;top:156px;width:500px;height:300px;background:#123456;border-radius:6px}</style></head>
<body><div class="p"><span>LB</span> Tabs <span>RB</span></div><div style="position:absolute;top:600px;left:76px">PageUp</div><div style="position:absolute;top:640px;left:76px">PageDown</div>
<img src="missing.png" style="position:absolute;top:0;left:0"></body></html>`);
    const r = await runCommand('intake', ['check', '--project', p, '--name', 'oneshot', '--http-port', '0', '--cdp-port', '0']);
    assert.equal(r.code, 0, r.out);
    const rep = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'));
    assert.equal(rep.network.blocked.length, 1, 'the external style sheet is blocked');
    assert.deepEqual(rep.network.missing, ['/missing.png']);
    assert.equal(rep.navigation.tabAxes, 2);
    assert.ok(rep.grid.near >= 1, 'the panel left edge is a near miss');
    assert.ok(rep.tokens.computed.color.some(v => v.value === 'rgb(18, 52, 86)'));
    for (const fname of ['report.md', 'spec.md', 'capture.png']) assert.ok(existsSync(join(dir, fname)), fname);
    writeFileSync(join(dir, 'spec.md'), 'kept');
    await runCommand('intake', ['check', '--project', p, '--name', 'oneshot', '--http-port', '0', '--cdp-port', '0']);
    assert.equal(readFileSync(join(dir, 'spec.md'), 'utf8'), 'kept', 'an existing spec.md is never overwritten');
  } finally { fx.done(); }
});
