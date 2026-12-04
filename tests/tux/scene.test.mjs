// tux scene: contract -> turboui-scene v1 document. No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { withContract } from './helpers/contract-fixture.mjs';
import { contractToScene, validateScene, cssColorToHex, flattenScene } from '../../tux/lib/scene.mjs';

test('contractToScene: one frame, instance IDs, appearance, valid for importScene limits', () => {
  const fx = withContract();
  try {
    const s = contractToScene(fx.contract, { projectId: 'demo.menus' });
    assert.deepEqual(validateScene(s), []);
    assert.equal(s.format, 'turboui-scene'); assert.equal(s.baseRevision, 1); assert.equal(s.coordinateSpace, 'artboard');
    assert.equal(s.nodes.length, 1); assert.equal(s.nodes[0].type, 'frame');
    const flat = flattenScene(s);
    assert.deepEqual(flat.map(n => n.id).sort(), ['shared.bar', 'shop.panel', 'shop.tile[*]#0', 'shop.tile[*]#1']);
    const tile = flat.find(n => n.id === 'shop.tile[*]#1');
    assert.deepEqual(tile.box, { x: 300, y: 200, width: 100, height: 60 });
    assert.equal(tile.appearance.ink, '#ffffff');
    assert.equal(s.source.state, 'shop.main');
    assert.throws(() => contractToScene(fx.contract, { projectId: 'x', state: 'nope' }), /not in the contract/);
  } finally { fx.done(); }
});

test('validateScene refuses what importScene refuses', () => {
  assert.match(validateScene({ format: 'x' })[0], /format/);
  const dup = { format: 'turboui-scene', version: 1, nodes: [{ id: 'f', type: 'frame', children: [{ id: 'a' }, { id: 'a' }] }] };
  assert.ok(validateScene(dup).some(e => /duplicate/.test(e)));
  const many = { format: 'turboui-scene', version: 1, nodes: [{ id: 'f', type: 'frame', children: Array.from({ length: 81 }, (_, i) => ({ id: 'n' + i })) }] };
  assert.ok(validateScene(many).length);
  assert.equal(cssColorToHex('rgba(0, 0, 0, 0)'), null);
  assert.equal(cssColorToHex('rgb(16, 32, 255)'), '#1020ff');
});

test('more than 80 children at one level are split into derived groups', () => {
  const states = [{ id: 's', title: '', stateKey: null }];
  const elements = [{ id: 'x.item[*]', component: 'tile', states: { s: Array.from({ length: 170 }, (_, i) => ({ rect: [i, 0, 1, 1], text: '', style: {}, visible: true })) } }];
  const s = contractToScene({ screen: 'x', revision: 2, states, elements }, { projectId: 'p' });
  assert.deepEqual(validateScene(s), []);
  assert.equal(flattenScene(s).filter(n => n.id.startsWith('x.item')).length, 170);
  assert.ok(s.losses.some(l => /derived groups/.test(l)));
});

test('tux scene command writes the document', async () => {
  const fx = withContract();
  try {
    const out = join(fx.root, 'scene.json');
    const r = await runCommand('scene', ['--project', fx.proj, '--screen', 'shop', '--state', 'fr.shop.main', '--out', out]);
    assert.equal(r.code, 0, r.out);
    const s = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(s.source.state, 'fr.shop.main');
    assert.equal(r.result.nodes, 4);
  } finally { fx.done(); }
});
