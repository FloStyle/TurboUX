// tux split: turn a single-file HTML page into a project folder (kind legacy-html).
// Re-runnable: on a newer page it rewrites only the files it owns and reports
// which styles / modules changed. It never touches files of other owners
// (states, ids, provenance, rules) and keeps hand edits in project.json.
// Three-way rule per owned file (base = the sha256 recorded by the last split in project.json):
// only the page changed -> take the page; only the project changed -> keep the project file;
// both changed -> conflict: stop and write nothing, unless --ours or --theirs names the file.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { assemble, sha256hex, splitHtml, splitHtmlByDeclaration } from '../lib/legacy-html.mjs';
import { compileGroups } from '../lib/chunks.mjs';
import { defaultManifest, validateManifest } from '../lib/project.mjs';

export const describe = 'Split a single-file HTML page into a project folder (re-runnable, reports changes)';
export const usage = `tux split [--from <page.html>] --project <dir> [--id <id>] [--title <text>] [--stage <selector>] [--no-assets] [--dry-run]
    [--granularity file|declaration] [--groups <split.groups.json>] [--ours f,f|all] [--theirs f,f|all] [--set-source-path]
  --from          the page; default: project.json source.path
  --no-assets     do not copy the asset folders (assetDirs) next to the page
  --dry-run       check and report, write nothing
  --granularity   file (default: one file per inline block) or declaration (each script cut at its
                  top-level statements, grouped by <project>/split.groups.json; see lib/chunks.mjs).
                  Default: the granularity of the last split.
  --ours, --theirs  resolve conflicts (file changed in the project AND in the page since the last split):
                  keep the project file, or take the page. A file is named by its path, its file name or "all".
  --set-source-path  write the absolute --from path into project.json source.path`;

// Folders that split owns completely: it may delete files in them.
const OWNED_DIRS = ['styles', 'modules', 'embedded'];
// OS junk that must not travel into a project.
const JUNK = /^(thumbs\.db|desktop\.ini|\.ds_store)$|\.(tmp|bak)$/i;

function listFiles(dir, base = dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p, base));
    else if (e.isFile() && !JUNK.test(e.name)) out.push(relative(base, p).split('\\').join('/'));
  }
  return out.sort();
}

// Write only when the bytes differ, so an unchanged file keeps its date.
function writeIfChanged(file, buf, dry) {
  if (existsSync(file) && readFileSync(file).equals(buf)) return false;
  if (!dry) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, buf); }
  return true;
}

// Compare the new parts with the files on disk. Match by name first, then by
// content hash (a renamed banner), then by number prefix (renamed and edited).
export function diffParts(prev, next) {
  // prev, next: Map(file -> sha)
  const res = { unchanged: [], changed: [], added: [], removed: [], renamed: [] };
  const prevLeft = new Map(prev);
  const nextLeft = [];
  for (const [f, h] of next) {
    if (prevLeft.has(f)) { (prevLeft.get(f) === h ? res.unchanged : res.changed).push(f); prevLeft.delete(f); }
    else nextLeft.push([f, h]);
  }
  const later = [];
  for (const [f, h] of nextLeft) {
    const same = [...prevLeft].find(([, ph]) => ph === h);
    if (same) { res.renamed.push({ from: same[0], to: f, changed: false }); prevLeft.delete(same[0]); }
    else later.push([f, h]);
  }
  const key = f => f.replace(/^(\w+\/\d+)_.*\.(\w+)$/, '$1.$2');
  for (const [f] of later) {
    const same = [...prevLeft.keys()].find(pf => key(pf) === key(f));
    if (same) { res.renamed.push({ from: same, to: f, changed: true }); prevLeft.delete(same); }
    else res.added.push(f);
  }
  res.removed.push(...prevLeft.keys());
  return res;
}

// "all", a path, a file name, or a file name without extension.
export function namedIn(list, file) {
  if (!list.length) return false;
  const base = file.split('/').pop();
  return list.some(x => x === 'all' || x === file || x === base || x === base.replace(/\.[^.]*$/, ''));
}
const listFlag = v => (typeof v === 'string' ? v.split(',').map(x => x.trim()).filter(Boolean) : v === true ? ['all'] : []);

// Three-way decision for one owned file. base: sha of the last split (or undefined), disk: sha
// on disk (or null), page: sha of the new page part. -> 'write' | 'keep' | 'same' | 'conflict'.
export function decide(base, disk, page) {
  if (disk === null) return 'write';
  if (disk === page) return 'same';
  if (base === undefined || disk === base) return 'write';
  if (page === base) return 'keep';
  return 'conflict';
}

export async function run(args, ctx) {
  const f = args.flags;
  if (!f.project || f.project === true) return ctx.fail('missing --project <dir>');
  const proj = resolve(ctx.cwd, f.project);
  const manifestFile = join(proj, 'project.json');
  const isNew = !existsSync(manifestFile);
  let manifest = isNew ? null : JSON.parse(readFileSync(manifestFile, 'utf8'));
  let from = typeof f.from === 'string' ? f.from : null;
  if (!from && manifest && manifest.source && typeof manifest.source.path === 'string' && manifest.source.path) from = manifest.source.path;
  if (!from) return ctx.fail('missing --from <page.html> (and project.json has no source.path)');
  const src = resolve(ctx.cwd, from);
  const dry = !!f['dry-run'];
  if (!existsSync(src)) return ctx.fail(`source not found: ${src}`);
  const lastSplit = (manifest && manifest.split) || {};
  const granularity = typeof f.granularity === 'string' ? f.granularity : lastSplit.granularity || 'file';
  if (!['file', 'declaration'].includes(granularity)) return ctx.fail(`--granularity must be file or declaration, not "${granularity}"`);
  const ours = listFlag(f.ours), theirs = listFlag(f.theirs);

  const buf = readFileSync(src);
  const html = buf.toString('latin1');
  const srcSha = sha256hex(buf);
  let split, groupsFile = null;
  try {
    if (granularity === 'declaration') {
      groupsFile = typeof f.groups === 'string' ? resolve(ctx.cwd, f.groups) : join(proj, 'split.groups.json');
      if (!existsSync(groupsFile)) return ctx.fail(`--granularity declaration needs ${groupsFile}`);
      split = splitHtmlByDeclaration(html, compileGroups(JSON.parse(readFileSync(groupsFile, 'utf8'))));
    } else split = splitHtml(html);
  } catch (e) { return ctx.fail(e.message); }
  const { shell, parts, embedded } = split;

  // Prove the round trip in memory before a single byte is written.
  const partMap = new Map(parts.map(p => [p.file, p.content]));
  const back = assemble(shell, file => partMap.get(file), name => embedded.get(name));
  if (back !== html) return ctx.fail('internal error: split + assemble does not give the source bytes back; nothing written');

  // Previous state of the owned files, for the change report.
  const prev = new Map();
  for (const d of ['styles', 'modules']) for (const rel of listFiles(join(proj, d))) prev.set(`${d}/${rel}`, sha256hex(readFileSync(join(proj, d, rel))));
  const next = new Map(parts.map(p => [p.file, sha256hex(Buffer.from(p.content, 'latin1'))]));
  const diff = diffParts(prev, next);

  // Manifest: keep what a person set, refresh what split knows.
  if (isNew) {
    const id = f.id && f.id !== true ? f.id : basename(proj).replace(/\.[^.]*$/, '');
    manifest = defaultManifest({ id, title: f.title && f.title !== true ? f.title : id, stage: f.stage && f.stage !== true ? f.stage : undefined });
  }
  const shellName = manifest.shell || 'shell.html';
  const shellSha = sha256hex(Buffer.from(shell, 'latin1'));

  // Three-way check of each owned text file against the sha of the last split.
  const base = new Map((lastSplit.parts || []).map(p => [p.file, p.sha256]));
  if (lastSplit.shell) base.set(shellName, lastSplit.shell);
  const diskSha = rel => (existsSync(join(proj, rel)) ? sha256hex(readFileSync(join(proj, rel))) : null);
  const plan = new Map();   // file -> write | keep | same
  const conflicts = [];
  const resolveConflict = (file, why) => {
    if (namedIn(ours, file)) return 'keep';
    if (namedIn(theirs, file)) return 'write';
    conflicts.push({ file, why });
    return 'conflict';
  };
  for (const [file, sha] of [...next, [shellName, shellSha]]) {
    let d = decide(base.get(file), diskSha(file), sha);
    if (d === 'conflict') d = resolveConflict(file, 'changed in the project and in the page since the last split');
    plan.set(file, d);
  }
  // A file that the page no longer has, but that the project changed since the last split.
  const keepSet = new Set([...parts.map(p => p.file), ...[...embedded.keys()].map(n => `embedded/${n}`)]);
  const staleKeep = new Set();
  for (const d of ['styles', 'modules']) for (const rel of listFiles(join(proj, d))) {
    const k = `${d}/${rel}`;
    if (keepSet.has(k) || !base.has(k)) continue;
    if (diskSha(k) !== base.get(k)) { const r = resolveConflict(k, 'removed from the page, changed in the project'); if (r !== 'write') staleKeep.add(k); }
  }
  if (conflicts.length) {
    ctx.log(`split ${src}: ${conflicts.length} conflict(s), nothing written`);
    for (const c of conflicts) ctx.log(`  conflict  ${c.file}  (${c.why})`);
    ctx.log('  Resolve with --ours <file,...|all> (keep the project file) or --theirs <file,...|all> (take the page).');
    ctx.result = { conflicts, sha256: srcSha };
    return 1;
  }

  manifest.source = { ...(manifest.source || {}), file: basename(src), sha256: srcSha, splitAt: new Date().toISOString() };
  if (f['set-source-path']) manifest.source.path = src.split('\\').join('/');
  // The recorded sha is the PAGE version of each file: the base of the next three-way check.
  manifest.split = {
    granularity,
    ...(groupsFile ? { groups: relative(proj, groupsFile).split('\\').join('/') } : {}),
    shell: shellSha,
    parts: parts.map(p => ({ file: p.file, bytes: Buffer.byteLength(p.content, 'latin1'), sha256: next.get(p.file) })),
    embedded: [...embedded.keys()].sort(),
  };
  validateManifest(manifest);

  if (!dry) mkdirSync(proj, { recursive: true });
  let written = 0;
  const kept = [...plan].filter(([, d]) => d === 'keep').map(([file]) => file);
  for (const p of parts) if (plan.get(p.file) === 'write' && writeIfChanged(join(proj, p.file), Buffer.from(p.content, 'latin1'), dry)) written++;
  if (plan.get(shellName) === 'write' && writeIfChanged(join(proj, shellName), Buffer.from(shell, 'latin1'), dry)) written++;
  for (const [name, bytes] of embedded) if (writeIfChanged(join(proj, 'embedded', name), bytes, dry)) written++;

  // Delete stale files only inside the folders split owns.
  let deleted = 0;
  for (const d of OWNED_DIRS) for (const rel of listFiles(join(proj, d))) {
    const k = `${d}/${rel}`;
    if (!keepSet.has(k) && !staleKeep.has(k)) { if (!dry) rmSync(join(proj, d, rel)); deleted++; }
  }

  // Asset folders: mirror the folders next to the page.
  const assets = { added: 0, changed: 0, removed: 0, files: 0, bytes: 0 };
  if (f.assets !== false) {
    const srcDir = dirname(src);
    for (const d of manifest.assetDirs) {
      const from = join(srcDir, d), to = join(proj, d);
      if (!existsSync(from)) continue;
      const want = listFiles(from);
      const have = new Set(listFiles(to));
      for (const rel of want) {
        const a = join(from, rel), b = join(to, rel);
        assets.files++; assets.bytes += statSync(a).size;
        if (!have.has(rel)) { assets.added++; if (!dry) { mkdirSync(dirname(b), { recursive: true }); copyFileSync(a, b); } }
        else if (!readFileSync(a).equals(readFileSync(b))) { assets.changed++; if (!dry) copyFileSync(a, b); }
        have.delete(rel);
      }
      for (const rel of have) { assets.removed++; if (!dry) rmSync(join(to, rel)); }
    }
  }
  if (!dry) writeIfChanged(manifestFile, Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'), false);

  ctx.log(`${dry ? '[dry run] ' : ''}split ${src}`);
  ctx.log(`  source sha256 ${srcSha} (${buf.length} bytes)`);
  ctx.log(`  project ${proj}${isNew ? ' (new)' : ''}`);
  ctx.log(`  granularity ${granularity}; parts: ${parts.length} (${parts.filter(p => p.kind === 'style').length} styles, ${parts.filter(p => p.kind === 'script').length} module files), embedded: ${embedded.size}`);
  if (prev.size) {
    ctx.log(`  changes: ${diff.changed.length} changed, ${diff.added.length} added, ${diff.removed.length} removed, ${diff.renamed.length} renamed, ${diff.unchanged.length} unchanged`);
    for (const x of diff.changed) ctx.log(`    changed  ${x}`);
    for (const x of diff.added) ctx.log(`    added    ${x}`);
    for (const x of diff.removed) ctx.log(`    removed  ${x}`);
    for (const x of diff.renamed) ctx.log(`    renamed  ${x.from} -> ${x.to}${x.changed ? ' (content changed)' : ''}`);
  }
  ctx.log(`  files written: ${written}, stale files deleted: ${deleted}`);
  for (const k of kept) ctx.log(`    kept     ${k} (project change kept${namedIn(ours, k) ? ', --ours' : ''})`);
  for (const k of staleKeep) ctx.log(`    kept     ${k} (removed from the page, kept by --ours)`);
  if (f.assets !== false) ctx.log(`  assets: ${assets.files} files, ${assets.bytes} bytes (${assets.added} added, ${assets.changed} changed, ${assets.removed} removed)`);
  ctx.result = { sha256: srcSha, diff, written, deleted, assets, kept: [...kept, ...staleKeep], granularity };
  return 0;
}
