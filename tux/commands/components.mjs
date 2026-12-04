// tux components: derive the component registry of a project (live-contract.md 9.2).
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadProject } from '../lib/project.mjs';
import { loadIdMaps } from '../lib/id-map.mjs';
import { openGolden, writeAsciiJson } from '../lib/geom-util.mjs';
import { parseList } from '../lib/args.mjs';
import { stateScreenMap, mappedComponents, anonymousClusters, buildRegistry, templateExpression, sanitizeHtml, loadComponents, COMPONENTS_FILE, safeId } from '../lib/components.mjs';
import { servePages, PASS_HTTP_PORTS, PASS_CDP_PORTS } from '../lib/page-server.mjs';
import { openSession } from '../lib/browser-pass.mjs';
import { assembleProject } from './build.mjs';

export const describe = 'Component registry: mapped components of the ID maps, repeated unmapped clusters, sanitized templates';
export const usage = `tux components extract --project <dir> [--golden <dir>] [--no-templates] [--min-repeat 3] [--http-port N] [--cdp-port N]
  Writes <project>/components/components.json and components/templates/<id>.html (sanitized outer HTML
  of one instance, captured in a headless browser on the exact build). --golden defaults to <project>/golden.
tux components list --project <dir> [--status mapped|candidate]`;

const ports = (v, def) => (v === undefined || v === true ? def : parseList(String(v)).map(Number));

export async function run(args, ctx) {
  const sub = args._[0];
  const f = args.flags;
  if (typeof f.project !== 'string') { ctx.log(usage); return ctx.fail('--project <dir> is required'); }
  const project = loadProject(resolve(ctx.cwd, f.project));
  if (sub === 'list') {
    const reg = loadComponents(project.dir);
    if (!reg) return ctx.fail(`no ${COMPONENTS_FILE}: run "tux components extract" first`);
    for (const c of reg.components) if (!f.status || c.status === f.status)
      ctx.log(`${c.status.padEnd(9)} ${c.id.padEnd(40)} ${Object.entries(c.instances).map(([s, n]) => `${s}:${n}`).join(' ')}${c.template ? '' : '  (no template)'}`);
    return 0;
  }
  if (sub !== 'extract') { ctx.log(usage); return ctx.fail(sub ? `unknown subcommand "${sub}"` : 'missing subcommand'); }
  const gdir = typeof f.golden === 'string' ? resolve(ctx.cwd, f.golden) : join(project.dir, 'golden');
  if (!existsSync(join(gdir, 'index.json'))) return ctx.fail(`no golden set in ${gdir}: give --golden <dir>`);
  const golden = openGolden(gdir);
  const maps = loadIdMaps(project.dir, project.ids || 'ids');
  const stateScreen = stateScreenMap(project.dir);
  const minRepeat = f['min-repeat'] !== undefined ? Number(f['min-repeat']) : 3;
  const mapped = mappedComponents(maps, golden, stateScreen);
  const clusters = anonymousClusters(golden, stateScreen, { minRepeat });

  // Template jobs grouped by state: one page load per state, few states in total.
  const jobs = [];
  for (const c of mapped) if (c.best) jobs.push({ id: safeId(c.name), selectors: c.selectors, state: c.best.state });
  const seen = new Map();
  for (const sigs of Object.values(clusters)) for (const [sig, v] of Object.entries(sigs)) {
    const prev = seen.get(sig);
    if (!prev || v.count > prev.count) seen.set(sig, { sig, v, count: v.count });
  }
  for (const { sig, v } of seen.values()) jobs.push({ id: 'anon.' + safeId(sig), selectors: [`${v.tag}${v.cls.split(/\s+/).filter(Boolean).map(c => '.' + c).join('')}`], state: v.state });
  const templates = {};
  const t0 = Date.now();
  let visited = 0;
  if (f.templates !== false && jobs.length) {
    const byState = new Map();
    // Prefer a state that already has jobs, so the pass loads fewer pages.
    const counts = new Map();
    for (const j of jobs) counts.set(j.state, (counts.get(j.state) || 0) + 1);
    for (const j of jobs) { if (!byState.has(j.state)) byState.set(j.state, []); byState.get(j.state).push(j); }
    const html = assembleProject(project);
    const server = await servePages({ pages: { '/index.html': html }, root: project.dir, allow: project.assetDirs, ports: ports(f['http-port'], PASS_HTTP_PORTS) });
    let session;
    try {
      session = await openSession({ projectDir: project.dir, url: server.url + 'index.html', cdpPorts: ports(f['cdp-port'], PASS_CDP_PORTS) });
      ctx.log(`browser pid ${session.browser.pid} on ${server.url}: ${byState.size} states for ${jobs.length} templates`);
      for (const [state, list] of [...byState].sort((a, b) => b[1].length - a[1].length)) {
        try {
          await session.enter(state);
          Object.assign(templates, await session.eval(templateExpression(list, session.cfg.stage), { timeout: 60000 }));
          visited++;
        } catch (e) { ctx.log(`  warning: state ${state}: ${e.message}`); }
      }
    } finally {
      if (session) await session.close();
      await server.close();
    }
  }
  const prev = loadComponents(project.dir);
  const components = buildRegistry({ mapped, clusters, templates, projectDir: project.dir, prev });
  const dir = join(project.dir, 'components');
  const tdir = join(dir, 'templates');
  mkdirSync(tdir, { recursive: true });
  const keep = new Set();
  let tbytes = 0;
  for (const c of components) {
    if (!c.template) continue;
    const t = templates[c.id];
    const text = sanitizeHtml(t.html) + '\n';
    tbytes += text.length;
    writeFileSync(join(dir, c.template), text.replace(/[\u0080-\uffff]/g, ch => `&#${ch.charCodeAt(0)};`));
    keep.add(c.template.split('/').pop());
  }
  // The templates folder is owned by this command: stale files go.
  if (f.templates !== false) { for (const n of readdirSync(tdir)) if (!keep.has(n)) rmSync(join(tdir, n)); }
  else for (const c of components) if (!c.template && prev) { const o = (prev.components || []).find(x => x.id === c.id); if (o && o.template && existsSync(join(dir, o.template))) { c.template = o.template; c.props = o.props || []; } }
  const body = { components };
  const changed = !prev || JSON.stringify(prev.components) !== JSON.stringify(components);
  const doc = { version: 1, revision: ((prev && prev.revision) || 0) + (changed ? 1 : 0), date: new Date().toISOString(), golden: gdir.split('\\').join('/').split('/').slice(-2).join('/'),
    note: 'Derived by tux components extract. mapped = a component name of the ID maps; candidate = a repeated unmapped cluster (possible one-off). Templates are sanitized outer HTML of one instance.', ...body };
  writeAsciiJson(join(project.dir, COMPONENTS_FILE), doc);
  const m = components.filter(c => c.status === 'mapped'), cand = components.filter(c => c.status === 'candidate');
  ctx.log(`components ${join(project.dir, COMPONENTS_FILE)}: revision ${doc.revision}`);
  ctx.log(`  mapped ${m.length} (${m.filter(c => c.template).length} with a template), candidates ${cand.length} (${cand.filter(c => c.template).length} with a template)`);
  ctx.log(`  templates ${keep.size} files, ${tbytes} bytes; browser pass ${visited} states, ${Date.now() - t0} ms`);
  ctx.result = { doc, templates: keep.size };
  return 0;
}
