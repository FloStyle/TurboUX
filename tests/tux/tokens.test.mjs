// tux tokens extract and the registry mode of token.no-raw-value (live-contract.md 9.1), no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { makeFixture } from './helpers/lint-fixture.mjs';
import { scanValues, parseColor, colorFamily, computedColor, normRadius, normFamily, nearPairs } from '../../tux/lib/tokens.mjs';

test('scanner: colors, sizes, radii, families; custom property definitions are marked', () => {
  const v = scanValues(':root{--a:#123456}\n.x{color:#FFF;background:rgba(0, 0, 0, 0.5);font-size:18px;border-radius:6px 6px 0 0;font-family:"Noto Sans",sans-serif}\nvar s = "font-size:1.2em;fontFamily: \'Druk\'";');
  const by = g => v.filter(x => x.group === g).map(x => x.value);
  assert.deepEqual(by('color'), ['#123456', '#fff', 'rgba(0,0,0,.5)']);
  assert.equal(v.find(x => x.value === '#123456').def, true);
  assert.deepEqual(by('fontSize'), ['18px', '1.2em']);
  assert.deepEqual(by('radius'), ['6px 6px 0 0']);
  assert.deepEqual(by('fontFamily'), ['Noto Sans, sans-serif', 'Druk']);
  assert.equal(v.find(x => x.value === '18px').line, 2);
});

test('color helpers and near pairs', () => {
  assert.deepEqual(parseColor('#fff'), [255, 255, 255, 1]);
  assert.deepEqual(parseColor('hsl(0, 100%, 50%)'), [255, 0, 0, 1]);
  assert.equal(computedColor('rgba(0,0,0,.5)'), 'rgba(0, 0, 0, 0.5)');
  assert.equal(colorFamily('#1e90ff'), 'blue');
  assert.equal(colorFamily('#808080'), 'gray');
  assert.equal(normRadius('50%'), '50%');
  assert.equal(normRadius('var(--r)'), null);
  assert.equal(normFamily("'Druk', serif'+x"), 'Druk');
  const near = nearPairs({ color: [{ name: 'a', value: '#101010' }, { name: 'b', value: '#121212' }, { name: 'c', value: '#ffffff' }], fontSize: [{ name: 's1', value: '14px' }, { name: 's2', value: '14.5px' }, { name: 's3', value: '1em' }], radius: [] });
  assert.deepEqual(near.map(p => `${p.group}:${p.a}-${p.b}:${p.distance}`), ['color:a-b:2', 'fontSize:s1-s2:0.5']);
});

test('extract keeps names by value; lint: second run passes, a new raw value is a new finding', async () => {
  const fx = makeFixture();
  try {
    fx.w(join(fx.proj, 'rules', 'tokens.json'), { folders: ['styles', 'modules'] });
    let r = await runCommand('tokens', ['extract', '--project', fx.proj, '--golden', fx.golden]);
    assert.equal(r.code, 0, r.out);
    const reg = JSON.parse(readFileSync(join(fx.proj, 'tokens', 'tokens.json'), 'utf8'));
    assert.equal(reg.revision, 1);
    const white = reg.groups.color.find(t => t.value === '#fff');
    assert.match(white.name, /^color\.white\.\d+$/);
    assert.equal(white.states, 2, 'computed rgb(255, 255, 255) is seen in both golden states');
    assert.equal(reg.groups.fontSize.find(t => t.value === '18px').name, 'size.18');
    // The owner renames a token; a second extract keeps the new name and the revision.
    white.name = 'color.text.main';
    writeFileSync(join(fx.proj, 'tokens', 'tokens.json'), JSON.stringify(reg));
    r = await runCommand('tokens', ['extract', '--project', fx.proj, '--golden', fx.golden]);
    const reg2 = JSON.parse(readFileSync(join(fx.proj, 'tokens', 'tokens.json'), 'utf8'));
    assert.equal(reg2.groups.color.find(t => t.value === '#fff').name, 'color.text.main');
    r = await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--only', 'token.no-raw-value', '--update-baseline', '--quiet']);
    assert.equal(r.code, 0, r.out);
    r = await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--only', 'token.no-raw-value']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /mode: token registry/);
    appendFileSync(join(fx.proj, 'styles', '01_a.css'), '.c{color:#0a0b0c}\n');
    r = await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--only', 'token.no-raw-value']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /color value #0a0b0c is not in the token registry/);
  } finally { fx.done(); }
});
