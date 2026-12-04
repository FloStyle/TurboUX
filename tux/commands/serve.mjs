// tux serve: dev build in a temp folder, served over http with no cache, rebuilt
// when a project file changes. For manual tests; stop it with Ctrl+C.
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildHtml, mirrorAssets } from './build.mjs';
import { loadProject } from '../lib/project.mjs';

export const describe = 'Serve a dev build of a project over http (no cache, rebuilds on change)';
export const usage = `tux serve --project <dir> [--port N] [--no-overlay] [--harness] [--once]
  --once   build, start, print the URL, then stop (for scripts and tests)`;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.mp4': 'video/mp4', '.webm': 'video/webm' };

// Used only when the shared static server module (lib/static-server.mjs) is missing.
function fallbackServer({ root, port }) {
  const base = resolve(root);
  const server = createServer((req, res) => {
    const h = { 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400, h); return res.end(); }
    let file = normalize(join(base, p));
    if (!file.startsWith(base + sep) && file !== base) { res.writeHead(403, h); return res.end(); }
    try { if (statSync(file).isDirectory()) file = join(file, 'index.html'); } catch { /* 404 below */ }
    let st; try { st = statSync(file); } catch { res.writeHead(404, h); return res.end('not found'); }
    h['Content-Type'] = MIME[extname(file).toLowerCase()] || 'application/octet-stream';
    let start = 0, end = st.size - 1, code = 200;
    const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (r && st.size) {
      if (r[1] === '') start = Math.max(0, st.size - Number(r[2])); else { start = Number(r[1]); if (r[2]) end = Math.min(end, Number(r[2])); }
      code = 206; h['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    }
    h['Content-Length'] = st.size ? end - start + 1 : 0;
    res.writeHead(code, h);
    if (req.method === 'HEAD' || !st.size) return res.end();
    createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  });
  const sockets = new Set();
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  return new Promise((ok, ko) => {
    server.once('error', ko);
    server.listen(port, '127.0.0.1', () => ok({
      url: `http://127.0.0.1:${server.address().port}/`,
      close: () => new Promise(done => { for (const s of sockets) s.destroy(); server.close(() => done()); }),
    }));
  });
}

export async function startStatic(toolDir, opts) {
  const shared = join(toolDir, 'lib', 'static-server.mjs');
  if (existsSync(shared)) {
    const m = await import(pathToFileURL(shared).href);
    if (typeof m.startServer === 'function') return m.startServer(opts);
  }
  return fallbackServer(opts);
}

export async function run(args, ctx) {
  const f = args.flags;
  if (!f.project || f.project === true) return ctx.fail('missing --project <dir>');
  let project;
  try { project = loadProject(resolve(ctx.cwd, f.project)); } catch (e) { return ctx.fail(e.message); }
  const port = f.port && f.port !== true ? Number(f.port) : 0;
  const root = mkdtempSync(join(tmpdir(), 'tux-serve-'));
  const rebuild = () => {
    const { html } = buildHtml(project, { mode: 'dev', toolDir: ctx.toolDir, overlay: f.overlay !== false, harness: !!f.harness, warn: m => ctx.log(`  warning: ${m}`) });
    writeFileSync(join(root, 'index.html'), Buffer.from(html, 'latin1'));
    mirrorAssets(project, root);
  };
  rebuild();
  const srv = await startStatic(ctx.toolDir, { root, port });
  ctx.log(`serving ${project.id} at ${srv.url} (build folder ${root})`);
  const stop = async () => { await srv.close(); rmSync(root, { recursive: true, force: true }); };
  if (f.once) { await stop(); return 0; }

  let timer = null;
  const watcher = watch(project.dir, { recursive: true }, (ev, name) => {
    if (!name || /^(states\.json|\.git)/.test(name)) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { project = loadProject(project.dir); rebuild(); ctx.log(`rebuilt (${name})`); }
      catch (e) { ctx.log(`rebuild failed: ${e.message}`); }
    }, 150);
  });
  await new Promise(done => {
    const end = () => { process.off('SIGINT', end); process.off('SIGTERM', end); done(); };
    process.on('SIGINT', end); process.on('SIGTERM', end);
  });
  watcher.close();
  await stop();
  return 0;
}
