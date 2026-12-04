// Asset facts of a project: which file a geometry value points to, and its provenance record.
// The golden geometry writes long values (data URIs) as "hash:<fnv1a>:<length>"; this index
// rebuilds the data URIs of the project sources and hashes them the same way, so such a
// value can be traced back to an embedded file and to the source key that holds it.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { restoreEmbedded } from './legacy-html.mjs';

// Same hash and limit as runtime/harness.js (norm), so the values match the geometry.
export const HASH_MIN = 120;
export function fnv1a(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
export const hashValue = v => (v.length > HASH_MIN ? `hash:${fnv1a(v)}:${v.length}` : v);

const SRC_RE = /(?:data:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[a-z0-9=.+-]+)*,[^"'`)\s]+|tux-embedded:[0-9a-f]{12}\.[a-z0-9]+)/gi;
const NAME_BEFORE = /["']?([A-Za-z0-9_$-]+)["']?\s*:\s*["'`]$/;

// value (as in the geometry) -> { file: 'embedded/x.png' | null, names: [source keys], sources: [files] }
export function buildAssetIndex(projectDir, folders = ['modules', 'styles']) {
  const index = new Map();
  const embeddedDir = join(projectDir, 'embedded');
  const read = n => readFileSync(join(embeddedDir, n));
  for (const folder of folders) {
    const dir = join(projectDir, folder);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).sort()) {
      const text = readFileSync(join(dir, f), 'latin1');
      let m;
      SRC_RE.lastIndex = 0;
      while ((m = SRC_RE.exec(text))) {
        const raw = m[0];
        let uri, file = null;
        if (raw.startsWith('tux-embedded:')) {
          file = 'embedded/' + raw.slice('tux-embedded:'.length);
          try { uri = restoreEmbedded(raw, read); } catch { continue; }
        } else uri = raw;
        const nm = NAME_BEFORE.exec(text.slice(Math.max(0, m.index - 80), m.index));
        for (const v of [uri, `url("${uri}")`]) {
          const k = hashValue(v);
          let rec = index.get(k);
          if (!rec) index.set(k, rec = { file, names: new Set(), sources: new Set() });
          if (nm) rec.names.add(nm[1]);
          rec.sources.add(`${folder}/${f}`);
        }
      }
    }
  }
  return index;
}

// Asset references of one geometry element: src and each url() of backgroundImage.
export function elementAssetRefs(e) {
  const out = [];
  if (e.src) out.push(e.src);
  const bg = e.style && e.style.backgroundImage;
  if (bg && bg !== 'none') {
    if (bg.startsWith('hash:')) out.push(bg);
    else for (const m of bg.matchAll(/url\("?([^")]*)"?\)/g)) out.push(m[1]);
  }
  return out;
}

// -> { path, kind: 'file' | 'embedded' | 'inline' | 'unresolved' | 'external' }
export function resolveAssetRef(ref, index) {
  if (ref.startsWith('hash:')) {
    const rec = index && index.get(ref);
    if (!rec) return { path: ref, kind: 'unresolved' };
    return rec.file ? { path: rec.file, kind: 'embedded', names: [...rec.names] } : { path: 'inline:' + ([...rec.names][0] || ref), kind: 'inline', names: [...rec.names] };
  }
  if (ref.startsWith('data:')) return { path: 'inline:' + ref.slice(0, 40), kind: 'inline' };
  if (/^(blob:|https?:|about:)/.test(ref)) return { path: ref, kind: 'external' };
  let p = ref.split('#')[0].split('?')[0];
  try { p = decodeURIComponent(p); } catch { /* keep the raw value */ }
  return { path: p.replace(/^\.\//, ''), kind: 'file' };
}

// Glob: "**" = any characters, "*" = any characters except "/", "?" = one character.
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') { if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; } else re += '[^/]*'; }
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}

// The first matching record wins, so a specific rule must come before a folder rule.
export function provenanceOf(path, provenance) {
  const list = (provenance && provenance.assets) || [];
  for (const r of list) {
    if (!r._re) Object.defineProperty(r, '_re', { value: globToRegExp(r.match), enumerable: false });
    if (r._re.test(path)) return r;
  }
  return null;
}

export function listFiles(projectDir, folders) {
  const out = [];
  const walk = d => {
    for (const f of readdirSync(d).sort()) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p); else out.push(relative(projectDir, p).split('\\').join('/'));
    }
  };
  for (const folder of folders) { const d = join(projectDir, folder); if (existsSync(d)) walk(d); }
  return out;
}
