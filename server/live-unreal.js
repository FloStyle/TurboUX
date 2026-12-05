// Read-only Unreal adapter of the live service (live-contract.md 9.4). The index is the file that
// "tux unreal index" writes to PROJ/.turboux/unreal-index.json; the service never reads the game
// tree itself. The lookup rules belong to tux/lib/unreal.mjs (shared with the tracker and the
// provenance plan). This module only keeps the parsed index in memory until the file changes, so
// that a search or a bindings read does not parse a large index again.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readJson } from './live-files.js';
import { resolveBindings, searchIndex } from '../tux/lib/unreal.mjs';

export const indexFile = dir => path.join(dir, '.turboux', 'unreal-index.json');

export function createUnreal() {
  const cache = new Map(); // dir -> { mtime, size, index }

  // The parsed index, or null when the project has none.
  async function load(dir) {
    const file = indexFile(dir);
    let st;
    try { st = await fs.stat(file); } catch { cache.delete(dir); return null; }
    const hit = cache.get(dir);
    if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.index;
    const index = await readJson(file, null);
    cache.set(dir, { mtime: st.mtimeMs, size: st.size, index });
    return index;
  }

  // Bindings and tracker native names resolved against the index (found, missing, ambiguous,
  // no-index; "inner" for a widget name inside a Widget Blueprint).
  async function resolve(project, { bindings, tracker }) {
    return resolveBindings(project, { index: await load(project.dir), bindings, tracker });
  }

  // Name search: prefix matches first, then substring matches. kind: all, asset or class.
  async function search(dir, query, { kind = 'all', limit = 50 } = {}) {
    const index = await load(dir);
    if (!index) return { index: false, items: [] };
    const all = searchIndex(index, query, 500).filter(x => kind === 'all' || x.kind === kind);
    return { index: true, date: index.date || null, items: all.slice(0, Math.min(limit, 50)), more: all.length > limit };
  }

  return { load, resolve, search };
}
