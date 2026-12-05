// tux concept diff: a synthetic concept built from a contract (two elements shifted, one layer added,
// one layer dropped) gives the three lists; --propose writes proposed override records. No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { withContract } from './helpers/contract-fixture.mjs';
import { contractToScene } from '../../tux/lib/scene.mjs';
import { iou } from '../../tux/lib/concept.mjs';
import { validateRecord } from '../../tux/lib/overrides.mjs';

function makeConcept(fx, { keepIds = true } = {}) {
  const scene = contractToScene(fx.contract, { projectId: 'demo.menus', state: 'shop.main' });
  const frame = scene.nodes[0];
  const walk = (list, fn) => { for (const n of list) { fn(n); walk(n.children || [], fn); } };
  walk(frame.children, n => {
    if (n.id === 'shop.panel') n.box.x += 10;
    if (n.id === 'shop.tile[*]#1') { n.box.y += 8; n.box.width += 20; }
    if (!keepIds) n.id = 'layer-' + n.id.replace(/[^a-z0-9]/gi, '');
  });
  frame.children = frame.children.filter(n => !String(n.preset || '').startsWith('bar'));
  frame.children.push({ id: 'new-badge', type: 'card', name: 'New badge', box: { x: 1500, y: 40, width: 120, height: 40 }, children: [] });
  const dir = join(fx.proj, 'concepts', 'shop', 'c1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'layers.json'), JSON.stringify(scene));
  writeFileSync(join(dir, 'concept.json'), JSON.stringify({ version: 1, id: 'c1', screen: 'shop', state: 'shop.main', title: 'Shop v2', author: 'artist', date: '2026-12-04', image: 'image.png', layers: 'layers.json', provenance: 'authored', status: 'open' }));
}

test('iou', () => {
  assert.equal(iou([0, 0, 10, 10], [0, 0, 10, 10]), 1);
  assert.equal(iou([0, 0, 10, 10], [20, 0, 10, 10]), 0);
  assert.equal(Math.round(iou([0, 0, 10, 10], [5, 0, 10, 10]) * 1000), 333);
});

for (const keepIds of [true, false]) {
  test(`concept diff gives matched, layers with no element, elements with no layer (${keepIds ? 'by ID' : 'by overlap'})`, async () => {
    const fx = withContract();
    try {
      makeConcept(fx, { keepIds });
      // The contract is the element source here: no golden folder in the project.
      const r = await runCommand('concept', ['diff', '--project', fx.proj, '--screen', 'shop', '--concept', 'c1', '--golden', join(fx.root, 'none')]);
      assert.equal(r.code, 0, r.out);
      const d = r.result;
      assert.equal(d.matched.length, 3);
      assert.ok(d.matched.every(m => m.by === (keepIds ? 'id' : 'overlap')));
      const changed = d.matched.filter(m => m.changed).map(m => [m.element.nid, m.delta]);
      assert.deepEqual(changed.sort(), [['shop.panel', [10, 0, 0, 0]], ['shop.tile[*]#1', [0, 8, 20, 0]]]);
      assert.deepEqual(d.layersOnly.map(l => l.id), ['new-badge']);
      assert.deepEqual(d.elementsOnly.map(e => e.nid), ['shared.bar']);
    } finally { fx.done(); }
  });
}

test('concept diff --propose writes proposed records (repeated ID needs the golden path)', async () => {
  const fx = withContract();
  try {
    makeConcept(fx);
    writeFileSync(join(fx.proj, 'overrides.json'), JSON.stringify({ version: 1, revision: 4, records: [] }));
    const out = join(fx.root, 'diff.json');
    let r = await runCommand('concept', ['diff', '--project', fx.proj, '--screen', 'shop', '--concept', 'c1', '--golden', join(fx.root, 'none'), '--propose']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /not proposed shop\.tile\[\*\]#1/);
    r = await runCommand('concept', ['diff', '--project', fx.proj, '--screen', 'shop', '--concept', 'c1', '--golden', fx.golden, '--propose', '--json', out]);
    assert.equal(r.code, 0, r.out);
    const doc = JSON.parse(readFileSync(join(fx.proj, 'overrides.json'), 'utf8'));
    assert.equal(doc.revision, 6);
    assert.equal(doc.records.length, 2, 'the second run replaces the record of the first run (same id)');
    const panel = doc.records.find(x => x.target.id === 'shop.panel');
    assert.deepEqual(panel.css, { translate: '10px 0px' });
    assert.equal(panel.status, 'proposed');
    assert.deepEqual(panel.source, { concept: 'c1', layer: 'shop.panel' });
    assert.equal(panel.stateKey, 'home/shop');
    const tile = doc.records.find(x => x.target.id === 'shop.tile[*]');
    assert.equal(tile.target.path, '#S > div:nth-child(1)>div:nth-child(2)');
    assert.deepEqual(tile.css, { translate: '0px 8px', width: '120px' });
    // Apart from the status, each record passes the current validator (same id rule).
    for (const rec of doc.records) {
      const v = validateRecord({ ...rec, status: 'pending' });
      assert.ok(v.ok, v.errors.join('; '));
      assert.equal(v.record.id, rec.id);
    }
    assert.match(readFileSync(join(fx.proj, 'journal.jsonl'), 'utf8'), /overrides\.propose/);
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).proposed.sort(), doc.records.map(x => x.id).sort());
  } finally { fx.done(); }
});
