// asset.provenance: each asset file of the project, and each asset that a golden state
// shows, must match a record of provenance.json. No record = error, "unknown" = warning,
// "ai-placeholder" = info (listed so the owner sees what still stands in for real art).
// Limits: element records (selectors) need a live page, so they are listed, not checked.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { elementAssetRefs, resolveAssetRef, provenanceOf, listFiles } from '../lib/asset-index.mjs';
import { visibilityMap } from '../lib/geom-util.mjs';

export const id = 'asset.provenance';
export const describe = 'Each asset (folder file or asset shown in a state) has a provenance record';

const SEV = { 'ai-placeholder': 'info', unknown: 'warning' };

export function check(ctx) {
  const prov = ctx.provenance;
  if (!prov || !Array.isArray(prov.assets)) return ctx.notConfigured('no provenance.json with an "assets" list');
  const cfg = ctx.ruleData('provenance') || {};
  const folders = cfg.folders || [...(ctx.project.assetDirs || []), 'embedded'];
  const files = listFiles(ctx.projectDir, folders);
  const fileSet = new Set(files);
  const used = new Map(); // path -> { states: Set, kind }
  let unresolved = 0, inline = 0;
  if (ctx.golden) {
    for (const sid of ctx.golden.ids) {
      const g = ctx.golden.geom(sid);
      const vis = visibilityMap(g);
      for (const e of g.elements) {
        if (!vis.get(e)) continue;
        for (const ref of elementAssetRefs(e)) {
          const a = resolveAssetRef(ref, ctx.assetIndex);
          if (a.kind === 'unresolved') { unresolved++; continue; }
          if (a.kind === 'inline') { inline++; continue; }
          let u = used.get(a.path);
          if (!u) used.set(a.path, u = { states: new Set(), kind: a.kind, names: a.names || [] });
          u.states.add(sid);
        }
      }
    }
  } else ctx.note('no --golden: only the asset folders are checked');
  const findings = [];
  const counts = {};
  const all = new Set([...files, ...used.keys()]);
  for (const path of [...all].sort()) {
    const u = used.get(path);
    const where = u ? ` Shown in ${u.states.size} state(s), for example ${[...u.states][0]}.` : ' Not shown in a captured state.';
    const names = u && u.names.length ? ` Source key: ${u.names.slice(0, 3).join(', ')}.` : '';
    if (u && u.kind === 'file' && !fileSet.has(path) && !existsSync(join(ctx.projectDir, path))) {
      findings.push({ severity: 'error', file: path, key: `missing|${path}`, message: `${path} is used but is not a file of the project.${where}` });
      continue;
    }
    const rec = provenanceOf(path, prov);
    const p = rec ? rec.provenance : 'none';
    counts[p] = (counts[p] || 0) + 1;
    if (!rec) findings.push({ severity: 'error', file: path, key: `none|${path}`, message: `${path} has no provenance record.${where}${names}` });
    else if (SEV[p]) findings.push({ severity: SEV[p], file: path, key: `${p}|${path}`, message: `${path} is "${p}" (record ${rec.match}${rec.standsFor ? ', stands for ' + rec.standsFor : ''}).${where}` });
  }
  for (const e of prov.elements || []) {
    if (e.provenance === 'unknown' || e.provenance === 'ai-placeholder')
      findings.push({ severity: 'info', element: e.selector, key: `element|${e.selector}`, message: `element record ${e.selector} is "${e.provenance}": ${e.standsFor || ''} (listed, not checked: selectors need a live page)` });
  }
  ctx.stat('files', files.length);
  ctx.stat('usedAssets', used.size);
  ctx.stat('byProvenance', counts);
  if (unresolved) ctx.note(`${unresolved} hashed values in the geometry match no data URI of the sources (computed or composite values)`);
  if (inline) ctx.note(`${inline} uses of short inline data URIs (no file, not checked)`);
  return findings;
}
