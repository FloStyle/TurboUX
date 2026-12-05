// tux provenance: coverage of the provenance records (live-contract.md 9.7).
// fill adds one "unknown" rule per folder and file type for the asset files that match no rule.
// It never sets another value: only the UI owner states game, authored or ai-* as a fact.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadProject } from '../lib/project.mjs';
import { listFiles, provenanceOf, buildAssetIndex } from '../lib/asset-index.mjs';
import { readJsonFile, writeRevisioned } from '../lib/project-write.mjs';

export const describe = 'Provenance coverage: list asset files with no rule, add "unknown" rules with a hint (fill)';
export const usage = `tux provenance fill --project <dir> [--dry-run]
tux provenance list --project <dir>        files with no rule, grouped
  Folders: the asset folders of project.json and embedded/ (rules/provenance.json "folders" replaces them).`;

const KIND = {
  png: 'picture', jpg: 'picture', jpeg: 'picture', gif: 'picture', webp: 'picture', avif: 'picture', svg: 'vector picture', ico: 'icon',
  ttf: 'font', otf: 'font', woff: 'font', woff2: 'font', mp4: 'video', webm: 'video', mp3: 'sound', wav: 'sound', js: 'script', mjs: 'script', json: 'data',
};

// Unmatched files grouped by folder and extension -> [{ match, files: [..], dir, ext }].
export function uncovered(projectDir, prov, folders) {
  const groups = new Map();
  for (const f of listFiles(projectDir, folders)) {
    if (provenanceOf(f, prov)) continue;
    const i = f.lastIndexOf('/');
    const dir = f.slice(0, i), name = f.slice(i + 1);
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
    const k = `${dir}|${ext}`;
    if (!groups.has(k)) groups.set(k, { dir, ext, files: [] });
    groups.get(k).files.push(f);
  }
  return [...groups.values()].map(g => ({ ...g, match: `${g.dir}/*${g.ext ? '.' + g.ext : ''}` }));
}

function hintFor(g, index) {
  const kind = KIND[g.ext] || 'file';
  let h = `Added by tux provenance fill: ${g.files.length} ${kind} file(s) in ${g.dir}/ with no rule.`;
  if (g.dir === 'embedded' || g.dir.startsWith('embedded/')) {
    // An embedded file was a data URI of the page: say which source files and keys hold it.
    const src = new Map(), names = new Set();
    const want = new Set(g.files);
    for (const rec of index.values()) if (rec.file && want.has(rec.file)) { for (const s of rec.sources) { if (!src.has(s)) src.set(s, new Set()); src.get(s).add(rec.file); } for (const n of rec.names) names.add(n); }
    if (src.size) h += ` Data URIs of the page sources (${[...src].map(([s, n]) => `${s}: ${n.size}`).join(', ')}).`;
    if (names.size) h += ` Source keys: ${[...names].slice(0, 12).join(', ')}${names.size > 12 ? ` and ${names.size - 12} more` : ''}.`;
  } else if (g.dir.split('/')[0] === 'vendor') h += ' Third-party code or data, not game art.';
  else if (kind === 'font') h += ' Font files: check the license and the game font asset.';
  return h + ' Source not stated: the UI owner sets the value.';
}

export async function run(args, ctx) {
  const sub = args._[0];
  const f = args.flags;
  if (typeof f.project !== 'string') { ctx.log(usage); return ctx.fail('--project <dir> is required'); }
  const project = loadProject(resolve(ctx.cwd, f.project));
  const rel = project.provenance || 'provenance.json';
  const prov = readJsonFile(join(project.dir, rel), null);
  if (!prov || !Array.isArray(prov.assets)) return ctx.fail(`${rel} has no "assets" list`);
  const cfg = readJsonFile(join(project.dir, project.rules || 'rules', 'provenance.json'), {}) || {};
  const folders = cfg.folders || [...(project.assetDirs || []), 'embedded'];
  const groups = uncovered(project.dir, prov, folders);
  const total = groups.reduce((n, g) => n + g.files.length, 0);
  if (sub === 'list') {
    for (const g of groups) ctx.log(`${g.match.padEnd(28)} ${g.files.length} file(s)`);
    ctx.log(`${total} file(s) with no rule in ${groups.length} group(s)`);
    ctx.result = { groups };
    return 0;
  }
  if (sub !== 'fill') { ctx.log(usage); return ctx.fail(sub ? `unknown subcommand "${sub}"` : 'missing subcommand'); }
  if (!groups.length) { ctx.log('every asset file matches a rule: nothing to add'); ctx.result = { added: [] }; return 0; }
  const index = groups.some(g => g.dir.startsWith('embedded')) ? buildAssetIndex(project.dir) : new Map();
  const added = groups.map(g => ({ match: g.match, provenance: 'unknown', hint: hintFor(g, index), standsFor: null }));
  for (const a of added) ctx.log(`add ${a.match.padEnd(28)} unknown  ${a.hint.slice(0, 150)}${a.hint.length > 150 ? '...' : ''}`);
  // A new rule goes last: rules are tried in order, so it can only catch files that no rule matched.
  const doc = { ...prov, assets: [...prov.assets, ...added] };
  if (!f['dry-run']) {
    const out = writeRevisioned(project.dir, rel, doc, { expectedRevision: Number.isInteger(prov.revision) ? prov.revision : 0, actor: 'tux provenance fill', op: 'provenance.fill', summary: `${added.length} unknown rule(s) for ${total} file(s): ${added.map(a => a.match).join(', ')}` });
    ctx.log(`${rel}: revision ${out.revision}, ${added.length} rule(s) added for ${total} file(s)`);
  } else ctx.log(`[dry run] ${added.length} rule(s) for ${total} file(s)`);
  ctx.result = { added, files: total };
  return existsSync(join(project.dir, rel)) ? 0 : 1;
}
