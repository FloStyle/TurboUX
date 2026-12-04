// Names that the generic tool source must never contain: the generic marker of tools/private_markers.py, the
// private names of the ignored tools/private-markers.local.json (absent in a public checkout), and the page
// functions of the demo project (a runtime that calls them would be written for one page).
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export function privateMarkers() {
  const list = ['current-game'];
  try { list.push(...JSON.parse(readFileSync(join(root, 'tools', 'private-markers.local.json'), 'utf8')).filter(x => typeof x === 'string' && x)); } catch { /* public checkout */ }
  return list;
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A match of the returned pattern names the private marker or the page function that the text holds.
export function forbiddenNames() {
  return new RegExp([...privateMarkers().map(escape), '\\bsetLanguage\\(', '\\bopenPopup\\(', '\\bsetTab\\('].join('|'));
}
