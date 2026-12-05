// provenance fill (9.7), lint decisions (9.6), overrides list and the A build of verify (9.3). No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { makeFixture } from './helpers/lint-fixture.mjs';
import { applyDecisions } from '../../tux/lib/lint-engine.mjs';
import { selectorNeedles, withRecords } from '../../tux/lib/override-source.mjs';
import { loadProject } from '../../tux/lib/project.mjs';

test('provenance fill: one unknown rule per folder and type, appended last, revision and journal', async () => {
  const fx = makeFixture();
  try {
    mkdirSync(join(fx.proj, 'img', 'game'), { recursive: true });
    mkdirSync(join(fx.proj, 'img', 'new'), { recursive: true });
    mkdirSync(join(fx.proj, 'embedded'), { recursive: true });
    for (const f of ['img/game/a.png', 'img/new/b.png', 'img/new/c.png', 'img/new/d.svg', 'embedded/0123456789ab.png']) writeFileSync(join(fx.proj, f), 'x');
    let r = await runCommand('provenance', ['list', '--project', fx.proj]);
    assert.match(r.out, /4 file\(s\) with no rule in 3 group\(s\)/);
    r = await runCommand('provenance', ['fill', '--project', fx.proj]);
    assert.equal(r.code, 0, r.out);
    const p = JSON.parse(readFileSync(join(fx.proj, 'provenance.json'), 'utf8'));
    assert.equal(p.revision, 1);
    assert.deepEqual(p.assets.slice(2).map(a => `${a.match}=${a.provenance}`), ['img/new/*.png=unknown', 'img/new/*.svg=unknown', 'embedded/*.png=unknown']);
    assert.equal(p.assets[0].provenance, 'game', 'existing rules are kept first');
    assert.ok(p.assets.slice(2).every(a => a.hint.startsWith('Added by tux provenance fill')));
    assert.match(readFileSync(join(fx.proj, 'journal.jsonl'), 'utf8'), /"op":"provenance.fill"/);
    r = await runCommand('lint', ['--project', fx.proj, '--only', 'asset.provenance', '--json', join(fx.root, 'f.json'), '--quiet']);
    const out = JSON.parse(readFileSync(join(fx.root, 'f.json'), 'utf8'));
    assert.equal(out.findings.filter(f => f.key.startsWith('asset.provenance|none|')).length, 0);
    r = await runCommand('provenance', ['fill', '--project', fx.proj]);
    assert.match(r.out, /nothing to add/);
  } finally { fx.done(); }
});

test('decisions: finding key wins over group key; an exception is not an error and never fails', async () => {
  const f = [{ rule: 'r', key: 'r|a', state: 's1', severity: 'error', status: 'new' }, { rule: 'r', key: 'r|b', state: 's2', severity: 'error', status: 'new' }, { rule: 'q', key: 'q|c', screen: 'shop', severity: 'warning', status: 'accepted' }];
  const res = applyDecisions(f, { decisions: { 'r|a': { decision: 'fix', reason: 'next sprint' }, 'r|shop': { decision: 'exception', reason: 'design' }, 'q|shop': { decision: 'wontfix' }, 'r|zzz': { decision: 'exception' } } }, new Map([['s1', 'shop'], ['s2', 'shop']]));
  assert.deepEqual(f.map(x => `${x.key}:${x.status}:${x.decision && x.decision.decision}:${x.decision && x.decision.key}`), ['r|a:new:fix:r|a', 'r|b:exception:exception:r|shop', 'q|c:accepted:wontfix:q|shop']);
  assert.equal(res.exceptions, 1);
  assert.deepEqual(res.unused, ['r|zzz']);
  const fx = makeFixture();
  try {
    fx.w(join(fx.proj, 'rules', 'tokens.json'), { folders: ['styles', 'modules'] });
    let r = await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--only', 'token.no-raw-value', '--strict', '--quiet']);
    assert.equal(r.code, 1, 'no baseline: the findings are new');
    const keys = JSON.parse(JSON.stringify((await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--only', 'token.no-raw-value', '--json', join(fx.root, 'a.json'), '--quiet'])) && JSON.parse(readFileSync(join(fx.root, 'a.json'), 'utf8')).findings.map(x => x.key)));
    fx.w(join(fx.proj, 'rules', 'decisions.json'), { version: 1, revision: 1, decisions: Object.fromEntries(keys.map(k => [k, { decision: 'exception', owner: 'ui owner', reason: 'mockup tooling', date: '2026-12-04' }])) });
    r = await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--only', 'token.no-raw-value', '--strict', '--json', join(fx.root, 'b.json')]);
    assert.equal(r.code, 0, r.out);
    const out = JSON.parse(readFileSync(join(fx.root, 'b.json'), 'utf8'));
    assert.ok(out.findings.every(x => x.status === 'exception' && x.decision.owner === 'ui owner'));
    assert.equal(out.ratchet.exceptions, keys.length);
    fx.w(join(fx.proj, 'rules', 'decisions.json'), { version: 1, decisions: { x: { decision: 'maybe' } } });
    await assert.rejects(runCommand('lint', ['--project', fx.proj, '--quiet']), /decision of "x" must be one of/);
  } finally { fx.done(); }
});

test('overrides list: selector and source hints; withRecords puts only the chosen records in the build', async () => {
  assert.deepEqual(selectorNeedles('.tile[data-tab="t:0"] > .badge'), { classes: ['tile', 'badge'], attrs: ['t:0'], ids: [] });
  const fx = makeFixture();
  try {
    fx.w(join(fx.proj, 'styles', '01_a.css'), '.a{color:#fff}\n.panel{left:76px;top:156px}\n');
    fx.w(join(fx.proj, 'modules', '01_a.js'), "var html = '<div class=\"panel\">Season pass</div>';\n");
    fx.w(join(fx.proj, 'overrides.json'), { version: 1, revision: 3, records: [{ target: { id: 'shop.panel' }, screen: 'shop', state: null, css: { translate: '0px 8px' }, status: 'pending', author: 'a' }, { target: { id: 'shared.bar' }, screen: null, state: null, css: { color: '#ff0000' }, status: 'requested' }] });
    const r = await runCommand('overrides', ['list', '--project', fx.proj, '--golden', fx.golden, '--md', join(fx.root, 'o.md')]);
    assert.equal(r.code, 0, r.out);
    const row = r.result.rows.find(x => x.target.id === 'shop.panel');
    assert.equal(row.selector, '#S .panel');
    assert.equal(row.change, 'translate: 0px 8px');
    const cls = row.hints.find(h => h.kind === 'class' && h.value === 'panel');
    assert.deepEqual(cls.hits.map(h => `${h.file}:${h.line}`), ['styles/01_a.css:2', 'modules/01_a.js:1']);
    assert.match(readFileSync(join(fx.root, 'o.md'), 'utf8'), /## o-[0-9a-f]{8}: `shop.panel`/);
    const proj = loadProject(fx.proj);
    const html = '<html><head><meta charset="utf-8"><script id="tux-config">window.__TUX__ = {"project":{"id":"x"},"overrides":{"version":1,"revision":0,"records":[]}};</script></head><body></body></html>';
    const a = withRecords(html, proj, [JSON.parse(readFileSync(join(fx.proj, 'overrides.json'), 'utf8')).records[0]]);
    assert.equal(a.records, 1);
    assert.match(a.html, /<style id="tux-overrides">@layer turboux-override\{\n#S \.panel\{translate:0px 8px !important\}\n\}<\/style>/);
    const cfg = JSON.parse(/window\.__TUX__ = (.*?);<\/script>/.exec(a.html)[1]);
    assert.equal(cfg.overrides.records.length, 1);
    assert.equal(cfg.project.id, 'x');
  } finally { fx.done(); }
});
