// Regenerates the expected files of the turboux-capture tests with the JavaScript reference.
// Plain Node, run by hand from the repository root (cargo never runs it):
//   node crates/turboux-capture/tests/make-expected.mjs
// Writes tests/expected/:
//   demo-template-jobs.json  the template jobs of the demo project (data part of components extract)
//   demo-templates.json      the templates that the reference browser pass captures for these jobs
//   intake/<case>/report.json, report.md, spec.md   reference intake reports of the fixture pages
// Normalized: dates and absolute paths (they cannot be equal between two runs).
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, cpSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProject } from '../../../tux/lib/project.mjs';
import { loadIdMaps } from '../../../tux/lib/id-map.mjs';
import { openGolden } from '../../../tux/lib/geom-util.mjs';
import { stateScreenMap, mappedComponents, anonymousClusters, safeId, templateExpression } from '../../../tux/lib/components.mjs';
import { servePages } from '../../../tux/lib/page-server.mjs';
import { openSession } from '../../../tux/lib/browser-pass.mjs';
import { assembleProject } from '../../../tux/commands/build.mjs';
import { runCommand } from '../../../tests/tux/helpers/run-command.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..', '..');
const out = join(here, 'expected');
mkdirSync(out, { recursive: true });
const asciiJson = v => JSON.stringify(v, null, 1).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n';

// ---- template jobs and templates of the demo (the job list of tux/commands/components.mjs)
{
  const project = loadProject(join(root, 'examples', 'live-demo'));
  const golden = openGolden(join(project.dir, 'golden'));
  const maps = loadIdMaps(project.dir, project.ids || 'ids');
  const stateScreen = stateScreenMap(project.dir);
  const mapped = mappedComponents(maps, golden, stateScreen);
  const clusters = anonymousClusters(golden, stateScreen, { minRepeat: 3 });
  const jobs = [];
  for (const c of mapped) if (c.best) jobs.push({ id: safeId(c.name), selectors: c.selectors, state: c.best.state });
  const seen = new Map();
  for (const sigs of Object.values(clusters)) for (const [sig, v] of Object.entries(sigs)) {
    const prev = seen.get(sig);
    if (!prev || v.count > prev.count) seen.set(sig, { sig, v, count: v.count });
  }
  for (const { sig, v } of seen.values()) jobs.push({ id: 'anon.' + safeId(sig), selectors: [`${v.tag}${v.cls.split(/\s+/).filter(Boolean).map(c => '.' + c).join('')}`], state: v.state });
  writeFileSync(join(out, 'demo-template-jobs.json'), asciiJson(jobs));
  const byState = new Map();
  for (const j of jobs) { if (!byState.has(j.state)) byState.set(j.state, []); byState.get(j.state).push(j); }
  const html = assembleProject(project);
  const server = await servePages({ pages: { '/index.html': html }, root: project.dir, allow: project.assetDirs, ports: [0] });
  const templates = {};
  const session = await openSession({ projectDir: project.dir, url: server.url + 'index.html', cdpPorts: [0] });
  try {
    for (const [state, list] of [...byState].sort((a, b) => b[1].length - a[1].length)) {
      await session.enter(state);
      Object.assign(templates, await session.eval(templateExpression(list, session.cfg.stage), { timeout: 60000 }));
    }
  } finally { await session.close(); await server.close(); }
  const sorted = Object.fromEntries(Object.keys(templates).sort().map(k => [k, templates[k]]));
  writeFileSync(join(out, 'demo-templates.json'), asciiJson(sorted));
  console.log(`templates: ${jobs.length} jobs, ${Object.keys(templates).length} templates`);
}

// ---- intake reports of the fixture pages (tests/intake/<case>/page.html), on a copy of the demo
{
  const cases = join(here, 'intake');
  for (const name of readdirSync(cases)) {
    const tmp = mkdtempSync(join(tmpdir(), 'turboux-intake-'));
    try {
      const proj = join(tmp, 'p');
      cpSync(join(root, 'examples', 'live-demo'), proj, { recursive: true });
      const fx = join(cases, name);
      for (const f of readdirSync(fx)) {
        if (f === 'page.html') continue;
        const target = f === 'tokens.json' ? join(proj, 'tokens', f) : join(proj, 'rules', f);
        mkdirSync(dirname(target), { recursive: true });
        cpSync(join(fx, f), target);
      }
      mkdirSync(join(proj, 'intake', name), { recursive: true });
      cpSync(join(fx, 'page.html'), join(proj, 'intake', name, 'page.html'));
      const r = await runCommand('intake', ['check', '--project', proj, '--name', name, '--http-port', '0', '--cdp-port', '0']);
      if (r.code !== 0) throw new Error(r.out);
      const dst = join(out, 'intake', name);
      mkdirSync(dst, { recursive: true });
      const norm = s => s.split(proj.split('\\').join('/')).join('<PROJECT>').split(proj).join('<PROJECT>')
        .replace(/"date": "[^"]*"/, '"date": "<DATE>"').replace(/^Date [^ ]+\. /m, 'Date <DATE>. ').replace(/ on \d{4}-[^ ]+\. Source/, ' on <DATE>. Source')
        .replace('written by tux intake check', 'written by turboux intake check');
      for (const f of ['report.json', 'report.md', 'spec.md']) writeFileSync(join(dst, f), norm(readFileSync(join(proj, 'intake', name, f), 'utf8')));
      console.log(`intake ${name}: ok`);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
}

// ---- withRecords of overrides verify on a small page B, demo project, one record
{
  const { withRecords } = await import('../../../tux/lib/override-source.mjs');
  const project = loadProject(join(root, 'examples', 'live-demo'));
  const recs = JSON.parse(readFileSync(join(here, 'verify-records.json'), 'utf8'));
  const b = '<!doctype html><html><head><script id="tux-config">window.__TUX__ = {"project":{"id":"live-demo"},"x":"<\/script>"};</script></head><body></body></html>';
  writeFileSync(join(out, 'verify-page-b.html'), b);
  writeFileSync(join(out, 'verify-page-a.html'), withRecords(b, project, recs).html);
  console.log('withRecords: ok');
}
