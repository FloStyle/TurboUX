// Static live routes: the dev build of a project (built in memory, rebuilt when a source file
// changes), its asset folders, golden pictures and the files that jobs write. No session key: this
// is the application content. Every file name is validated and resolved under a fixed folder.
import { createReadStream, promises as fs, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MIME } from '../tux/lib/static-server.mjs';
import { thumbDataUri } from '../tux/lib/flow-image.mjs';
import { loadProject } from '../tux/lib/project.mjs';
import { projectPaths } from './live-jobs.js';
import { LiveError, SAFE_NAME, ITEM_NAME } from './live-files.js';

const REPORTS = ['lint', 'flow', 'tracker', 'golden', 'sync'];
// Folders of uploaded, untrusted content: never served by the play route, whatever assetDirs says.
const UNTRUSTED_DIRS = ['intake', 'concepts'];
// An intake page runs in a sandbox with no origin: it cannot read the API, the session key or the
// storage of the application. The sandbox header also applies when the page is opened directly.
const SANDBOX = { 'Content-Security-Policy': 'sandbox allow-scripts', 'Referrer-Policy': 'no-referrer' };
const INTAKE_REPORTS = { 'report.json': 'application/json; charset=utf-8', 'report.md': 'text/plain; charset=utf-8', 'spec.md': 'text/plain; charset=utf-8' };
const CONCEPT_FILES = { 'image.png': 'image/png', 'image.jpg': 'image/jpeg', 'layers.json': 'application/json; charset=utf-8', 'diff.json': 'application/json; charset=utf-8' };
const THUMB_WIDTHS = [96, 192, 256, 320, 384, 480, 640, 960];
const base = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };

// Files whose change gives a new build. Asset folders are served from disk, so they do not count.
async function signature(project, toolDir) {
  const dir = project.dir, parts = [];
  const add = async f => { try { const s = await fs.stat(f); parts.push(f + ':' + s.size + ':' + s.mtimeMs); } catch { parts.push(f + ':-'); } };
  // Recursive: a finer split (tux split --granularity declaration) puts modules in sub-folders.
  const addDir = async (d, depth = 0) => {
    let names = []; try { names = (await fs.readdir(d)).sort(); } catch { /* absent */ }
    for (const n of names) {
      const f = path.join(d, n);
      let st = null; try { st = await fs.stat(f); } catch { /* gone */ }
      if (st && st.isDirectory()) { if (depth < 4) await addDir(f, depth + 1); } else await add(f);
    }
  };
  // The build puts the token registry and the component templates in the page config (Edit mode).
  for (const f of ['project.json', project.shell, project.states || 'states.json', 'flow.json', project.provenance || 'provenance.json', 'overrides.json', path.join(project.rules || 'rules', 'grid.json'), path.join('golden', 'index.json'), path.join('tokens', 'tokens.json'), path.join('components', 'components.json')]) await add(path.join(dir, f));
  for (const d of ['styles', 'modules', 'embedded', project.ids || 'ids', path.join('components', 'templates')]) await addDir(path.join(dir, d));
  await addDir(path.join(toolDir, 'tux', 'runtime'));
  await add(path.join(toolDir, 'tux', 'commands', 'build.mjs'));
  return parts.join('|');
}

function sendFile(req, res, file, type) {
  const st = statSync(file);
  const headers = { ...base, 'Content-Type': type || MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes' };
  let start = 0, end = st.size - 1, code = 200;
  // Range: the browser seeks a video with it.
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && st.size > 0) {
    if (range[1] === '') start = Math.max(0, st.size - Number(range[2]));
    else { start = Number(range[1]); if (range[2] !== '') end = Math.min(end, Number(range[2])); }
    if (start > end || start >= st.size) { res.writeHead(416, { ...headers, 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    code = 206; headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  headers['Content-Length'] = st.size === 0 ? 0 : end - start + 1;
  res.writeHead(code, headers);
  if (req.method === 'HEAD' || st.size === 0) return res.end();
  const s = createReadStream(file, { start, end });
  s.on('error', () => res.destroy());
  s.pipe(res);
}

// Resolve a relative URL path under root; refuse "..", absolute parts, and a symlink that leaves root.
async function fileUnder(root, rel) {
  const parts = rel.split('/');
  if (!rel || parts.some(p => !p || p === '.' || p === '..' || p.includes('\\') || p.includes(':') || p.includes('\0'))) return null;
  const rootReal = await fs.realpath(root).catch(() => null);
  if (!rootReal) return null;
  const target = path.resolve(rootReal, ...parts);
  if (!target.startsWith(rootReal + path.sep)) return null;
  const real = await fs.realpath(target).catch(() => null);
  if (!real || !real.startsWith(rootReal + path.sep)) return null;
  const st = await fs.stat(real);
  return st.isFile() ? real : null;
}

export function createStatic({ toolDir }) {
  const builds = new Map(); // project id -> { sig, buf, info }
  const buildModule = () => import(pathToFileURL(path.join(toolDir, 'tux', 'commands', 'build.mjs')).href + '?v=' + Date.now());
  let cachedModule = null, moduleSig = '';

  async function playPage(project) {
    const sig = await signature(project, toolDir);
    const hit = builds.get(project.id);
    if (hit && hit.sig === sig) return hit;
    // Reload build.mjs when it changed on disk: its owner works on it while the service runs.
    const mSig = statSync(path.join(toolDir, 'tux', 'commands', 'build.mjs')).mtimeMs + '';
    if (!cachedModule || mSig !== moduleSig) { cachedModule = await buildModule(); moduleSig = mSig; }
    const fresh = loadProject(project.dir);
    const warnings = [];
    // service and overrides: options of the live build; an older buildHtml ignores them.
    const built = cachedModule.buildHtml(fresh, { mode: 'dev', toolDir: path.join(toolDir, 'tux'), overlay: true, service: { base: `/api/live/${project.id}` }, warn: m => warnings.push(m) });
    const entry = { sig, buf: Buffer.from(built.html, 'latin1'), info: built.info, warnings, date: new Date().toISOString() };
    builds.set(project.id, entry);
    return entry;
  }

  // Returns true when the route was handled.
  async function handle(req, res, url, project) {
    const rest = url.pathname.slice(`/live/${project.id}`.length);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new LiveError('Method not allowed', 405);
    if (rest === '/play') { res.writeHead(301, { ...base, Location: `/live/${project.id}/play/${url.search}` }); res.end(); return true; }
    if (rest === '/play/' || rest === '/play/index.html') {
      const b = await playPage(project);
      // The application shows the page in a frame: same origin only.
      res.writeHead(200, { ...base, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': b.buf.length, 'Content-Security-Policy': "frame-ancestors 'self'", 'X-TurboUX-Build': b.date });
      res.end(req.method === 'HEAD' ? undefined : b.buf);
      return true;
    }
    if (rest.startsWith('/play/')) {
      let rel;
      try { rel = decodeURIComponent(rest.slice(6)); } catch { throw new LiveError('Bad path', 400); }
      const top = rel.split('/')[0];
      if (!project.assetDirs.includes(top) || UNTRUSTED_DIRS.includes(top)) throw new LiveError('Not found', 404);
      const file = await fileUnder(project.dir, rel);
      if (!file) throw new LiveError('Not found', 404);
      sendFile(req, res, file);
      return true;
    }
    const p = projectPaths(project.dir, project.id);
    let m = /^\/thumb\/([^/]+)\.png$/.exec(rest);
    if (m) {
      const state = decodeURIComponent(m[1]);
      if (!SAFE_NAME.test(state) || state.includes('..')) throw new LiveError('Not found', 404);
      const png = await fileUnder(p.golden, state + '.png');
      if (!png) throw new LiveError('Not found', 404);
      if (!url.searchParams.has('w')) { sendFile(req, res, png, 'image/png'); return true; }
      const w = Number(url.searchParams.get('w'));
      if (!THUMB_WIDTHS.includes(w)) throw new LiveError(`w must be one of ${THUMB_WIDTHS.join(', ')}`);
      const { designWidth = 1920, designHeight = 1080 } = project.stage || {};
      const h = Math.max(1, Math.round(w * designHeight / designWidth));
      // thumbDataUri keeps a disk cache keyed by the PNG content, so a picture is encoded once.
      const jpg = Buffer.from(thumbDataUri(png, { width: w, height: h, cacheDir: p.thumbs }).split(',')[1], 'base64');
      res.writeHead(200, { ...base, 'Content-Type': 'image/jpeg', 'Content-Length': jpg.length });
      res.end(req.method === 'HEAD' ? undefined : jpg);
      return true;
    }
    m = /^\/share\/([^/]+)$/.exec(rest);
    if (m) {
      const name = decodeURIComponent(m[1]);
      if (!SAFE_NAME.test(name) || !name.endsWith('.html')) throw new LiveError('Not found', 404);
      const file = await fileUnder(p.share, name);
      if (!file) throw new LiveError('Not found', 404);
      if (url.searchParams.has('download')) res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
      sendFile(req, res, file, 'text/html; charset=utf-8');
      return true;
    }
    // Intake page: only the uploaded page itself, only in the sandbox, nothing else of the project.
    m = /^\/intake\/([^/]+)\/(?:index\.html)?$/.exec(rest);
    if (m) {
      const name = decodeURIComponent(m[1]);
      if (!ITEM_NAME.test(name) || name.includes('..')) throw new LiveError('Not found', 404);
      const file = await fileUnder(path.join(project.dir, 'intake'), name + '/page.html');
      if (!file) throw new LiveError('Not found', 404);
      for (const [k, v] of Object.entries(SANDBOX)) res.setHeader(k, v);
      sendFile(req, res, file, 'text/html; charset=utf-8');
      return true;
    }
    m = /^\/report\/intake\/([^/]+)\/([^/]+)$/.exec(rest);
    if (m) {
      const name = decodeURIComponent(m[1]), f = decodeURIComponent(m[2]);
      if (!ITEM_NAME.test(name) || name.includes('..') || !INTAKE_REPORTS[f]) throw new LiveError('Not found', 404);
      const file = await fileUnder(path.join(project.dir, 'intake'), name + '/' + f);
      if (!file) throw new LiveError('Not found', 404);
      // Written by a tool from untrusted content: plain text or JSON, never a page.
      for (const [k, v] of Object.entries(SANDBOX)) res.setHeader(k, v);
      sendFile(req, res, file, INTAKE_REPORTS[f]);
      return true;
    }
    m = /^\/concept\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(rest);
    if (m) {
      const [screen, cid, f] = [m[1], m[2], m[3]].map(decodeURIComponent);
      if (!SAFE_NAME.test(screen) || screen.includes('..') || !ITEM_NAME.test(cid) || cid.includes('..') || !CONCEPT_FILES[f]) throw new LiveError('Not found', 404);
      const file = await fileUnder(path.join(project.dir, 'concepts'), `${screen}/${cid}/${f}`);
      if (!file) throw new LiveError('Not found', 404);
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      sendFile(req, res, file, CONCEPT_FILES[f]);
      return true;
    }
    // Component template: sanitized markup, shown as text, never run as a page.
    m = /^\/template\/([^/]+)\.html$/.exec(rest);
    if (m) {
      const cid = decodeURIComponent(m[1]);
      if (!SAFE_NAME.test(cid) || cid.includes('..')) throw new LiveError('Not found', 404);
      const file = await fileUnder(path.join(project.dir, 'components', 'templates'), cid + '.html');
      if (!file) throw new LiveError('Not found', 404);
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      sendFile(req, res, file, 'text/plain; charset=utf-8');
      return true;
    }
    // Kit and published page: files that the kit and publish-page jobs wrote from the project.
    m = /^\/(kit|page)\/([^/]+)$/.exec(rest);
    if (m) {
      const name = decodeURIComponent(m[2]);
      if (!SAFE_NAME.test(name) || name.includes('..') || !/\.html?$/i.test(name)) throw new LiveError('Not found', 404);
      const file = await fileUnder(m[1] === 'kit' ? p.kit : p.page, name);
      if (!file) throw new LiveError('Not found', 404);
      if (m[1] === 'page' || url.searchParams.has('download')) res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
      sendFile(req, res, file, 'text/html; charset=utf-8');
      return true;
    }
    m = /^\/report\/([a-z]+)\.html$/.exec(rest);
    if (m && REPORTS.includes(m[1])) {
      const file = await fileUnder(p.report, m[1] + '.html');
      if (!file) throw new LiveError('Not found', 404);
      sendFile(req, res, file, 'text/html; charset=utf-8');
      return true;
    }
    throw new LiveError('Not found', 404);
  }

  return { handle, playPage, thumbsExist: async project => { try { return new Set((await fs.readdir(projectPaths(project.dir, project.id).golden)).filter(n => n.endsWith('.png')).map(n => n.slice(0, -4))); } catch { return new Set(); } } };
}
