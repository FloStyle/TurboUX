// tux tracker: selector match on geometry, provenance use, merge, and the command, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { selectAll, parseSelector, globToRegExp, elementAssets, compileProvenance, measureScreens, buildTracker, latestRevision, commentScreen } from '../../tux/lib/tracker-data.mjs';

const el = (path, tag, cls = '', extra = {}) => ({ path, tag, cls, rect: [0, 0, 10, 10], text: '', style: { backgroundImage: 'none' }, ...extra });
const GEOM = [
  el('div:nth-child(1)', 'div', 'panel'),
  el('div:nth-child(1)>div:nth-child(1)', 'div', 'aura big'),
  el('div:nth-child(1)>span:nth-child(2)', 'span', 'lbl'),
  el('div:nth-child(1)>span:nth-child(2)>svg:nth-child(1)', 'svg', 'lk'),
  el('div:nth-child(2)', 'img', 'pg', { src: 'img/mm/icon_cal.svg' }),
  el('div:nth-child(3)', 'div', 'bg', { style: { backgroundImage: 'url("img/store/a.jpg"), linear-gradient(red, blue)' } }),
  el('div:nth-child(4)', 'img', '', { src: 'hash:abcd:900' }),
  el('div:nth-child(5)', 'img', '', { src: 'img/other/x.png' }),
];

test('selectAll: classes, tags, descendant and child, stage root, unsupported selectors', () => {
  const ids = q => selectAll(q, GEOM, { stage: '#S' });
  assert.deepEqual(ids('.aura').hits.map(e => e.path), ['div:nth-child(1)>div:nth-child(1)']);
  assert.equal(ids('.panel svg').hits.length, 1);
  assert.equal(ids('.panel > svg').hits.length, 0);
  assert.equal(ids('.panel > .lbl > svg.lk').hits.length, 1);
  assert.equal(ids('#S > .panel').hits.length, 1);
  assert.equal(ids('#S > .lbl').hits.length, 0);
  assert.equal(ids('svg.lk, img.pg').hits.length, 2);
  assert.equal(ids('.a[data-x="1"]').supported, false);
  assert.equal(ids('.r + .s').supported, false);
  assert.equal(ids('div:has(> .x)').supported, false);
  assert.equal(parseSelector('.a, .b').length, 2);
});

test('globToRegExp and elementAssets', () => {
  assert.ok(globToRegExp('img/mm/*.svg').test('img/mm/a.svg'));
  assert.ok(!globToRegExp('img/mm/*.svg').test('img/mm/sub/a.svg'));
  assert.ok(globToRegExp('img/mm/**').test('img/mm/sub/a.png'));
  assert.ok(globToRegExp('img/mm/cur_*.png').test('img/mm/cur_hard.png'));
  assert.deepEqual(elementAssets(GEOM[5]), { paths: ['img/store/a.jpg'], inline: [] });
  assert.deepEqual(elementAssets(GEOM[6]).inline, ['hash:abcd:900']);
});

const PROV = {
  version: 1,
  assets: [
    { match: 'img/mm/*.svg', provenance: 'unknown', hint: 'generated', standsFor: 'icons' },
    { match: 'img/mm/never_*.png', provenance: 'ai-placeholder', hint: 'agent', standsFor: 'never shown' },
    { match: 'img/store/**', provenance: 'game', hint: 'export', standsFor: 'store art' },
  ],
  elements: [
    { selector: '.aura', provenance: 'unknown', hint: 'css', standsFor: 'aura fx' },
    { selector: 'img.pg', provenance: 'game', hint: 'glyph', standsFor: 'glyphs' },
    { selector: '.x[data-a]', provenance: 'unknown', hint: 'attr', standsFor: 'unresolvable' },
  ],
};

function fixtureInput() {
  const flow = { version: 1, groups: [{ id: 'g', title: 'G' }], screens: [{ id: 's1', title: 'One', group: 'g', pattern: 'list', default: 'st.1' }, { id: 's2', title: 'Two', group: 'g', pattern: 'popup' }], edges: [] };
  const screenStates = new Map([['s1', ['st.1']], ['s2', ['st.2']]]);
  const geoms = new Map([['st.1', GEOM], ['st.2', [el('div:nth-child(1)', 'div', 'plain')]]]);
  const idMaps = [{ screen: 's1', elements: [{ id: 's1.panel', selector: '.panel' }, { id: 's1.gone', selector: '.gone' }, { id: 's1.attr', selector: '.x[data-a]' }] }];
  const measures = measureScreens({ screenStates, geoms, rules: compileProvenance(PROV), idMaps, stage: '#S' });
  return { flow, screenStates, geoms, idMaps, measures };
}

test('measureScreens: element rules win over asset rules, IDs found, missing, unresolved', () => {
  const { measures } = fixtureInput();
  const m = measures.get('s1');
  const used = k => (m.prov.get(k) || {}).elements || 0;
  assert.equal(used('element:.aura'), 1);
  assert.equal(used('element:img.pg'), 1, 'img.pg is claimed by the element rule');
  assert.equal(used('asset:img/mm/*.svg'), 0, 'so the asset rule does not count it again');
  assert.equal(used('asset:img/store/**'), 1);
  assert.equal(m.prov.get('element:.x[data-a]').unresolved, true);
  assert.deepEqual([...m.unclassified], ['img/other/x.png']);
  assert.equal(m.inline, 1);
  assert.deepEqual(Object.fromEntries(m.idHits), { 's1.panel': true, 's1.gone': false, 's1.attr': null });
});

test('buildTracker merges status, contracts, lint, comments and lists the rules to review', () => {
  const { flow, screenStates, idMaps, measures } = fixtureInput();
  const status = { version: 1, screens: { s1: { evidence: 'E1', game: 'in-progress', native: ['W_One'], issues: [{ id: 'i1', text: 'bad', state: 'reported', source: 'doc' }] }, ghost: { evidence: 'E0' } } };
  const lint = { findings: [
    { rule: 'r1', severity: 'error', screen: 's1', key: 'k1', status: 'accepted' },
    { rule: 'r2', severity: 'warning', state: 'st.2', key: 'k2' },
    { rule: 'r3', severity: 'info', key: 'k3' }] };
  const comments = [{ elementId: 's1.panel', stateKey: 'x', status: 'open', text: 'hi' }, { elementId: 'auto.thing', stateKey: 'home/two', status: 'done', text: 'ok' }];
  const t = buildTracker({ flow, states: [{ id: 'st.1' }, { id: 'st.2' }], screenStates, status, idMaps, provenance: PROV, measures,
    contracts: new Map([['s1', { revision: 2, date: '2026-12-03' }]]), lint, comments, stateKeys: new Map([['st.2', 'home/two']]) });
  const s1 = t.screens.find(s => s.id === 's1'), s2 = t.screens.find(s => s.id === 's2');
  assert.equal(s1.evidence, 'E1'); assert.equal(s1.game, 'in-progress'); assert.equal(s1.issues.length, 1);
  assert.deepEqual(s1.ids, { defined: 3, found: 1, missing: 1, unresolved: 1, missingIds: ['s1.gone'] });
  assert.equal(s1.contract.revision, 2); assert.equal(s2.contract, null);
  assert.equal(s1.lint.error, 1); assert.equal(s1.lint.fresh, 0); assert.equal(s2.lint.warning, 1); assert.equal(s2.lint.fresh, 1);
  assert.equal(t.totals.lint.project.info, 1);
  assert.equal(s1.comments.open, 1);
  assert.equal(t.comments.find(c => c.elementId === 'auto.thing').screen, 's2', 'state key resolves the screen');
  assert.equal(s1.provenance.unknown, 1); assert.equal(s1.provenance.game, 2);
  assert.equal(s2.evidence, null);
  assert.match(t.warnings.join('\n'), /status.json: screen "ghost"/);
  assert.match(t.warnings.join('\n'), /screen "s2" has no evidence level/);
  const rv = Object.fromEntries(t.review.map(r => [r.match, r]));
  assert.deepEqual(Object.keys(rv).sort(), ['.aura', '.x[data-a]', 'img/mm/*.svg', 'img/mm/never_*.png']);
  assert.deepEqual(rv['.aura'].screens, ['s1']); assert.equal(rv['.aura'].resolved, true);
  assert.equal(rv['.x[data-a]'].resolved, false);
  assert.equal(rv['img/mm/never_*.png'].resolved, null);
  assert.equal(t.totals.evidence.E1, 1);
});

test('latestRevision and commentScreen read the shapes they may meet', () => {
  assert.equal(latestRevision({ revision: 3 }), 3);
  assert.equal(latestRevision({ rev: 'rev-4' }), 4);
  assert.equal(latestRevision(5), 5);
  assert.equal(latestRevision(null), null);
  const idScreen = new Map([['a.row[*].slot[*]', 'scr']]);
  assert.equal(commentScreen({ elementId: 'a.row[2].slot[0]' }, { idScreen, keyScreens: new Map() }), 'scr');
  assert.equal(commentScreen({ elementId: 'x', stateKey: 'k' }, { idScreen, keyScreens: new Map([['k', new Set(['p', 'q'])]]) }), null);
});

test('tux tracker runs without golden, lint, contracts or feedback, and writes page and JSON', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tux-tracker-'));
  try {
    const proj = join(root, 'proj');
    mkdirSync(join(proj, 'tracker'), { recursive: true });
    writeFileSync(join(proj, 'project.json'), JSON.stringify({ id: 'demo', title: 'Demo' }));
    writeFileSync(join(proj, 'states.json'), JSON.stringify({ version: 1, states: [{ id: 'st.1' }] }));
    writeFileSync(join(proj, 'flow.json'), JSON.stringify({ version: 1, groups: [{ id: 'g', title: 'G' }], screens: [{ id: 's1', title: 'One', group: 'g', pattern: 'list', states: ['st.1'] }], edges: [] }));
    writeFileSync(join(proj, 'tracker', 'status.json'), JSON.stringify({ version: 1, screens: { s1: { evidence: 'E0', game: 'none-known' } } }));
    const out = join(root, 'out', 'tracker.html');
    const r = await runCommand('tracker', ['--project', proj, '--out', out]);
    assert.equal(r.code, 0, r.out);
    const html = readFileSync(out, 'utf8');
    assert.match(html, /no lint run/);
    assert.match(html, /What is in the game\?/);
    assert.doesNotMatch(html, /(src|href)="https?:/);
    assert.ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(html), 'ASCII only');
    const j = JSON.parse(readFileSync(join(root, 'out', 'tracker.json'), 'utf8'));
    assert.equal(j.format, 'turboux-tracker');
    assert.equal(j.totals.screens, 1);
    assert.equal(j.screens[0].contract, null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
