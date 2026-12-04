// Dispatcher, argument parsing, golden config and the golden command without a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseSize, parseList } from '../../tux/lib/args.mjs';
import { resolveConfig, normalizeStates, selectStates } from '../../tux/lib/golden-config.mjs';
import { testProjects } from './helpers/projects.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const TUX = resolve(here, '../../tux/bin/tux.mjs');
const tux = (...a) => execFileSync(process.execPath, [TUX, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

test('parseArgs: positionals, values, booleans, --no-x, --a=b, --', () => {
  const r = parseArgs(['golden', 'capture', '--out', 'x', '--headed', '--no-fit', '--stage=#S', '--only', 'a,b', '--', '--raw']);
  assert.deepEqual(r._, ['golden', 'capture', '--raw']);
  assert.deepEqual(r.flags, { out: 'x', headed: true, fit: false, stage: '#S', only: 'a,b' });
  assert.deepEqual(parseSize('1920x1080'), [1920, 1080]);
  assert.equal(parseSize('big'), null);
  assert.deepEqual(parseList(' a, b ,,c'), ['a', 'b', 'c']);
  assert.deepEqual(parseList(true), []);
});

test('tux help lists the commands found in commands/', () => {
  const out = tux('help');
  assert.match(out, /golden\s+Golden set/);
  assert.match(out, /help\s+List the commands/);
  assert.match(tux('help', 'golden'), /tux golden capture/);
});

test('tux with an unknown command exits 2', () => {
  assert.throws(() => tux('no-such-command'), e => e.status === 2);
});

test('config: project.json values, then flags win', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tux-proj-'));
  try {
    writeFileSync(join(dir, 'project.json'), JSON.stringify({ id: 'p', stage: { selector: '#S', designWidth: 1280, designHeight: 720 }, runtime: { ready: 'ok', stateKey: 'k', clock: '2026-01-01T00:00:00Z' } }));
    const c = resolveConfig({ project: dir });
    assert.equal(c.stage, '#S');
    assert.deepEqual(c.design, [1280, 720]);
    assert.equal(c.ready, 'ok');
    assert.equal(c.statesFile, join(dir, 'states.json'));
    const f = resolveConfig({ project: dir, stage: '#X', design: '1920x1080', clock: '2026-12-01T12:00:00Z', 'state-key': 'z' });
    assert.equal(f.stage, '#X');
    assert.deepEqual(f.design, [1920, 1080]);
    assert.equal(f.stateKey, 'z');
    assert.throws(() => resolveConfig({ clock: 'never' }), /bad clock/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('states: defaults, before, validation, selection', () => {
  const s = normalizeStates({ defaults: { settleMs: 100, before: ['a()'] }, states: [
    { id: 'x.one', setup: 'go()' }, { id: 'x.two', setup: ['b()', { advance: 10 }], before: [], pixel: false, mask: ['.t'] }, { id: 'y', setup: [] }] });
  assert.equal(s.states[0].settleMs, 100);
  assert.deepEqual(s.states[0].setup, ['go()']);
  assert.deepEqual(s.states[0].before, ['a()']);
  assert.deepEqual(s.states[1].before, []);
  assert.equal(s.states[1].pixel, false);
  assert.deepEqual(selectStates(s.states, ['x.*']).map(x => x.id), ['x.one', 'x.two']);
  assert.throws(() => selectStates(s.states, ['nope']), /unknown state/);
  assert.throws(() => normalizeStates({ states: [{ id: 'a' }, { id: 'a' }] }), /duplicate/);
  assert.throws(() => normalizeStates({ states: [{ id: 'bad id' }] }), /bad id/);
  assert.throws(() => normalizeStates({ states: [{ id: 'a', setup: [{ nope: 1 }] }] }), /bad setup step/);
});

test('tux golden list and compare run without a browser', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tux-cli-'));
  try {
    writeFileSync(join(dir, 'states.json'), JSON.stringify({ states: [{ id: 'a', title: 'A state' }, { id: 'b', pixel: false }] }));
    const out = tux('golden', 'list', '--states', join(dir, 'states.json'));
    assert.match(out, /a\s+A state/);
    assert.match(out, /\[geometry only\]/);
    // Two empty golden folders: nothing to compare, PASS.
    const A = join(dir, 'A'), B = join(dir, 'B');
    for (const d of [A, B]) { execFileSync(process.execPath, ['-e', `require('fs').mkdirSync(${JSON.stringify(d)})`]); }
    assert.match(tux('golden', 'compare', A, B), /PASS/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The states of the demo project are valid and cover each screen; a private project (TURBOUX_PRIVATE_PROJECT)
// keeps the coverage thresholds of a full game mockup.
for (const { label, dir } of testProjects()) test(`states.json of a project (${label}) is valid and broad enough`, () => {
  const s = normalizeStates(JSON.parse(readFileSync(join(dir, 'states.json'), 'utf8')));
  const tagged = tag => s.states.filter(x => (x.tags || []).includes(tag)).length;
  const min = label === 'demo' ? { states: 10, start: 4, fr: 3 } : { states: 60, start: 12, fr: 6 };
  assert.ok(s.states.length >= min.states, `${s.states.length} states`);
  assert.ok(tagged('start-point') >= min.start, `${tagged('start-point')} start points`);
  assert.ok(tagged('fr') >= min.fr, `${tagged('fr')} French states`);
  assert.ok(s.states.every(x => typeof x.expect === 'string' || label !== 'demo'), 'each demo state has an expect condition');
  const flow = JSON.parse(readFileSync(join(dir, 'flow.json'), 'utf8'));
  const listed = new Set(flow.screens.flatMap(x => x.states || []));
  assert.deepEqual(s.states.map(x => x.id).filter(id => !listed.has(id)), [], 'each state belongs to a flow screen');
});
