// tux tokens: derive the token registry of a project from its sources (live-contract.md 9.1).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadProject } from '../lib/project.mjs';
import { openGolden, writeAsciiJson } from '../lib/geom-util.mjs';
import { globToRegExp } from '../lib/asset-index.mjs';
import { extractTokens, loadTokens, GROUPS, TOKENS_FILE } from '../lib/tokens.mjs';

export const describe = 'Token registry: extract the colors, font sizes, radii and font families of the sources';
export const usage = `tux tokens extract --project <dir> [--golden <dir>] [--dry-run]
  Writes <project>/tokens/tokens.json: { version, revision, groups: { color, fontSize, radius, fontFamily }, near }.
  A value keeps its name on the next run. A new value gets a generated name (color.<family>.<n>, size.<n>).
  Folders and excluded files come from <project>/rules/tokens.json (folders, exclude). --golden adds a state count.
tux tokens list --project <dir> [--group color]`;

export async function run(args, ctx) {
  const sub = args._[0];
  const f = args.flags;
  if (typeof f.project !== 'string') { ctx.log(usage); return ctx.fail('--project <dir> is required'); }
  const project = loadProject(resolve(ctx.cwd, f.project));
  if (sub === 'list') {
    const reg = loadTokens(project.dir);
    if (!reg) return ctx.fail(`no ${TOKENS_FILE}: run "tux tokens extract" first`);
    for (const g of GROUPS) {
      if (typeof f.group === 'string' && f.group !== g) continue;
      for (const t of reg.groups[g] || []) ctx.log(`${t.name.padEnd(28)} ${String(t.value).padEnd(34)} uses ${t.uses}, states ${t.states}`);
    }
    return 0;
  }
  if (sub !== 'extract') { ctx.log(usage); return ctx.fail(sub ? `unknown subcommand "${sub}"` : 'missing subcommand'); }
  let cfg = {};
  const cfgFile = join(project.dir, project.rules || 'rules', 'tokens.json');
  if (existsSync(cfgFile)) cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
  const golden = typeof f.golden === 'string' ? openGolden(resolve(ctx.cwd, f.golden)) : (existsSync(join(project.dir, 'golden', 'index.json')) ? openGolden(join(project.dir, 'golden')) : null);
  const prev = loadTokens(project.dir);
  const r = extractTokens({ projectDir: project.dir, folders: cfg.folders || ['styles', 'modules'], exclude: (cfg.exclude || []).map(globToRegExp), prev, golden });
  const changed = !prev || JSON.stringify(prev.groups) !== JSON.stringify(r.groups) || JSON.stringify(prev.near) !== JSON.stringify(r.near);
  const doc = {
    version: 1, revision: (prev && Number.isInteger(prev.revision) ? prev.revision : 0) + (changed ? 1 : 0),
    date: changed ? new Date().toISOString() : prev.date,
    note: 'Derived by tux tokens extract from the project sources. A name is stable for its value; rename a token here or in the panel. near = merge candidates (report only).',
    golden: golden ? golden.dir.split('\\').join('/').split('/').slice(-2).join('/') : null,
    groups: r.groups, near: r.near,
  };
  const file = join(project.dir, TOKENS_FILE);
  if (!f['dry-run'] && changed) { mkdirSync(dirname(file), { recursive: true }); writeAsciiJson(file, doc); }
  ctx.log(`tokens ${f['dry-run'] ? '[dry run] ' : ''}${file}${changed ? '' : ' (unchanged)'}: ${r.files} source files, revision ${doc.revision}`);
  for (const g of GROUPS) {
    const s = r.stats[g];
    ctx.log(`  ${g.padEnd(10)} ${String(s.values).padStart(4)} values (${s.kept} kept, ${s.added} new, ${s.dropped} dropped), uses ${r.groups[g].reduce((n, t) => n + t.uses, 0)}${golden ? `, ${r.groups[g].filter(t => t.states).length} seen in a state` : ''}`);
  }
  ctx.log(`  near pairs: ${r.near.length}${r.near.length ? ' (' + Object.entries(r.near.reduce((m, p) => ((m[p.group] = (m[p.group] || 0) + 1), m), {})).map(([k, v]) => `${k} ${v}`).join(', ') + ')' : ''}`);
  ctx.result = { file, doc, stats: r.stats };
  return 0;
}
