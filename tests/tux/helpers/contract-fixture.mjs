// A lint fixture project with one frozen contract (screen "shop", states shop.main and fr.shop.main).
// Shared by the scene and concept tests (no browser).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeFixture } from './lint-fixture.mjs';
import { buildContract } from '../../../tux/lib/contract.mjs';
import { loadIdMaps } from '../../../tux/lib/id-map.mjs';
import { openGolden } from '../../../tux/lib/geom-util.mjs';

export function withContract() {
  const fx = makeFixture();
  const golden = openGolden(fx.golden);
  const contract = buildContract({ screen: 'shop', maps: loadIdMaps(fx.proj), golden, stateIds: golden.ids, revision: 1, date: '2026-12-03T00:00:00Z' });
  const dir = join(fx.proj, 'screens', 'shop', 'rev-1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'contract.json'), JSON.stringify(contract));
  writeFileSync(join(fx.proj, 'screens', 'shop', 'latest.json'), JSON.stringify({ screen: 'shop', revision: 1 }));
  return { ...fx, contract };
}
