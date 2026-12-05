// tux intake check: read facts from an outside one-shot page (live-contract.md 9.9). The page is
// UNTRUSTED: it is served alone, with a CSP that blocks every other origin, in a headless browser
// with its own profile, and it is never served inside the application origin.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadProject } from '../lib/project.mjs';
import { loadTokens } from '../lib/tokens.mjs';
import { parseList } from '../lib/args.mjs';
import { servePages } from '../lib/page-server.mjs';
import { launchOn } from '../lib/browser-pass.mjs';
import { asciiJson } from '../lib/geom-util.mjs';
import { measureExpression, buildReport, reportMarkdown, specSkeleton } from '../lib/intake.mjs';
import { normalizeGrid } from './build.mjs';

export const describe = 'Intake check of an outside one-shot HTML page: grid, double navigation, raw values against the tokens, fonts';
export const usage = `tux intake check --project <dir> --name <name> [--file <page.html>] [--http-port N[,N]] [--cdp-port N[,N]] [--settle 800]
  Reads <project>/intake/<name>/page.html (or --file), opens it alone in a headless browser with no network
  (a CSP allows only the page itself), captures the design size (default 1920 x 1080) and writes
  <project>/intake/<name>/report.json, report.md, capture.png and spec.md (skeleton, only when absent).`;

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const readJson = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const ports = (v, def) => (v === undefined || v === true ? def : parseList(String(v)).map(Number));

export async function run(args, ctx) {
  const sub = args._[0];
  const f = args.flags;
  if (sub !== 'check') { ctx.log(usage); return ctx.fail(sub ? `unknown subcommand "${sub}"` : 'missing subcommand'); }
  if (typeof f.project !== 'string') return ctx.fail('--project <dir> is required');
  if (typeof f.name !== 'string' || !NAME_RE.test(f.name)) return ctx.fail('--name <name> is required (letters, digits, . _ -)');
  const project = loadProject(resolve(ctx.cwd, f.project));
  const dir = join(project.dir, 'intake', f.name);
  const file = typeof f.file === 'string' ? resolve(ctx.cwd, f.file) : join(dir, 'page.html');
  if (!existsSync(file)) return ctx.fail(`page not found: ${file}`);
  const html = readFileSync(file, 'latin1');
  const rulesDir = join(project.dir, project.rules || 'rules');
  const gridRaw = readJson(join(rulesDir, 'grid.json'));
  const grid = normalizeGrid(gridRaw);
  if (grid && gridRaw && Number.isFinite(gridRaw.nearMiss)) grid.nearMiss = gridRaw.nearMiss;
  const nav = readJson(join(rulesDir, 'navigation.json'));
  const registry = loadTokens(project.dir);
  const W = project.stage.designWidth || 1920, H = project.stage.designHeight || 1080;
  const settle = f.settle !== undefined ? Number(f.settle) : 800;

  const server = await servePages({ pages: { '/index.html': html }, root: null, ports: ports(f['http-port'], [8866, 8867, 8868, 8869]), blockExternal: true });
  let browser = null;
  const network = { requests: 0, blocked: [] };
  let measure, png, errors;
  try {
    browser = await launchOn(ports(f['cdp-port'], [9406, 9407, 9408, 9409]), { width: W, height: H });
    ctx.log(`browser pid ${browser.pid}, page ${server.url}index.html (${file})`);
    const page = await browser.newPage({ width: W, height: H });
    const own = new URL(server.url).origin;
    page.on((m, p) => {
      if (m !== 'Network.requestWillBeSent' || !p.request) return;
      const u = p.request.url;
      if (/^(data|blob|about):/i.test(u)) return;
      network.requests++;
      if (!u.startsWith(own)) network.blocked.push(u.slice(0, 200));
    });
    await page.setViewport(W, H);
    await page.goto(server.url + 'index.html', { ready: "document.readyState === 'complete'", timeout: 20000 }).catch(e => page.errors.push({ type: 'load', text: e.message }));
    await page.waitForNetworkIdle({ timeout: 8000 }).catch(() => {});
    await new Promise(r => setTimeout(r, settle));
    png = await page.screenshot({ clip: { x: 0, y: 0, width: W, height: H, scale: 1 } });
    measure = await page.eval(measureExpression(), { timeout: 60000 });
    // A blocked request is reported by the CSP as a console error: list it once, as a blocked request.
    // A missing relative file (404) is a fact of the page, not a script error: list it apart.
    // The browser asks for /favicon.ico by itself: never a fact of the page.
    const rest = page.errors.filter(e => !/Content Security Policy/i.test(e.text || '') && !/\/favicon\.ico$/.test(e.url || ''));
    network.missing = rest.filter(e => e.source === 'network' && /status of 404/.test(e.text || '')).map(e => String(e.url || '').replace(own, '').slice(0, 200));
    errors = rest.filter(e => !(e.source === 'network' && /status of 404/.test(e.text || '')));
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
  const report = buildReport({ name: f.name, source: file.split('\\').join('/'), html, measure, network, errors, grid, nav, registry });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'capture.png'), png);
  writeFileSync(join(dir, 'report.json'), asciiJson(report, 1) + '\n');
  writeFileSync(join(dir, 'report.md'), reportMarkdown(report));
  const specFile = join(dir, 'spec.md');
  const wroteSpec = !existsSync(specFile);
  if (wroteSpec) writeFileSync(specFile, specSkeleton(report));
  const g = report.grid;
  ctx.log(`intake ${f.name}: ${dir}`);
  ctx.log(`  page "${measure.title}", ${measure.elements} elements, ${measure.blockCount} blocks`);
  ctx.log(`  grid: ${g.configured ? `${g.edges} edges, ${g.on} on a line, ${g.near} near miss, ${g.off} off` : 'not configured'}`);
  ctx.log(`  navigation: ${report.navigation.axes.map(a => a.axis).join(', ') || 'no tab axis'}${report.navigation.tabAxes > 1 ? ' (DOUBLE NAVIGATION)' : ''}`);
  ctx.log(`  raw values: ${Object.entries(report.tokens.computed).map(([k, v]) => `${k} ${v.length}`).join(', ')} distinct computed off-token; page text ${Object.values(report.tokens.source).reduce((n, l) => n + l.length, 0)}`);
  ctx.log(`  fonts: used ${report.fonts.used.join(', ') || '-'}; not in registry ${report.fonts.notInRegistry.join(', ') || '-'}; failed ${[...new Set(report.fonts.failed)].join(', ') || '-'}`);
  ctx.log(`  network: ${network.requests} requests, ${network.blocked.length} blocked, ${network.missing.length} missing files; page errors ${errors.length}; spec.md ${wroteSpec ? 'written' : 'kept (exists)'}`);
  ctx.result = { dir, report };
  return 0;
}
