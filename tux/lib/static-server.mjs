// Tiny static http server with no cache. Pages that break on file:// need http,
// and a reload must always show the files on disk, so every answer says no-store.
// Range requests are supported because browsers seek media with them.
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';

export const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogg': 'video/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.map': 'application/json',
};

// Map a URL path to a file under root. Returns null when the path leaves root.
export function resolveUnder(root, urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath.split('?')[0].split('#')[0]); } catch { return null; }
  if (p.includes('\0')) return null;
  const abs = normalize(join(root, p));
  const r = resolve(root);
  if (abs !== r && !abs.startsWith(r.endsWith(sep) ? r : r + sep)) return null;
  return abs;
}

// Start the server. port 0 = any free port. Returns { url, port, close() }.
export function startServer({ root, port = 0, host = '127.0.0.1', index = 'index.html' } = {}) {
  const base = resolve(root);
  const server = createServer((req, res) => {
    const headers = { 'Cache-Control': 'no-store, must-revalidate', 'Pragma': 'no-cache', 'Expires': '0', 'Accept-Ranges': 'bytes' };
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, headers); return res.end(); }
    let file = resolveUnder(base, new URL(req.url, 'http://x').pathname);
    if (!file) { res.writeHead(403, headers); return res.end('forbidden'); }
    let st;
    try {
      st = statSync(file);
      if (st.isDirectory()) { file = join(file, index); st = statSync(file); }
    } catch { res.writeHead(404, { ...headers, 'Content-Type': 'text/plain' }); return res.end('not found'); }
    headers['Content-Type'] = MIME[extname(file).toLowerCase()] || 'application/octet-stream';
    let start = 0, end = st.size - 1, code = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && st.size > 0) {
      if (range[1] === '') { start = Math.max(0, st.size - Number(range[2])); }
      else { start = Number(range[1]); if (range[2] !== '') end = Math.min(end, Number(range[2])); }
      if (start > end || start >= st.size) {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${st.size}` });
        return res.end();
      }
      code = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    }
    headers['Content-Length'] = st.size === 0 ? 0 : end - start + 1;
    res.writeHead(code, headers);
    if (req.method === 'HEAD' || st.size === 0) return res.end();
    const s = createReadStream(file, { start, end });
    s.on('error', () => res.destroy());
    s.pipe(res);
  });
  // Sockets kept alive by the browser would block close(); track them.
  const sockets = new Set();
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  return new Promise((ok, ko) => {
    server.once('error', ko);
    server.listen(port, host, () => {
      const p = server.address().port;
      ok({
        url: `http://${host}:${p}/`,
        port: p,
        close: () => new Promise(done => { for (const s of sockets) s.destroy(); server.close(() => done()); }),
      });
    });
  });
}
