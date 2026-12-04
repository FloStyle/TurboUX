// Serve one built page from memory, with the asset folders of the project from disk.
// Commands that need a browser on a build (components, overrides verify, intake check) use it,
// so no build output is written into the project folder or next to it.
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { MIME, resolveUnder } from './static-server.mjs';

// pages: { '/index.html': Buffer|string(latin1) }. root: folder for every other path (null = none).
// allow: first path segments that may be read from root (null = any). Returns { url, port, close() }.
export async function servePages({ pages, root = null, allow = null, ports = [0], host = '127.0.0.1', blockExternal = false }) {
  const bufs = new Map(Object.entries(pages).map(([k, v]) => [k, Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'latin1')]));
  const handler = (req, res) => {
    const headers = { 'Cache-Control': 'no-store' };
    if (blockExternal) headers['Content-Security-Policy'] = "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'";
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, headers); return res.end(); }
    const path = new URL(req.url, 'http://x').pathname;
    const page = bufs.get(path === '/' ? '/index.html' : path);
    if (page) { res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': page.length }); return res.end(req.method === 'HEAD' ? undefined : page); }
    let seg;
    try { seg = decodeURIComponent(path).split('/')[1]; } catch { seg = ''; }
    const file = root && (!allow || allow.includes(seg)) ? resolveUnder(root, path) : null;
    let st = null;
    try { st = file && statSync(file); } catch { st = null; }
    if (!st || !st.isFile()) { res.writeHead(404, headers); return res.end('not found'); }
    const body = readFileSync(file);
    res.writeHead(200, { ...headers, 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  let last;
  for (const port of ports) {
    const server = createServer(handler);
    try {
      await new Promise((ok, ko) => { server.once('error', ko); server.listen(port, host, ok); });
      const p = server.address().port;
      return { url: `http://${host}:${p}/`, port: p, close: () => new Promise(r => { server.closeAllConnections && server.closeAllConnections(); server.close(() => r()); }) };
    } catch (e) { last = e; }
  }
  throw new Error(`no free http port in ${ports.join(',')}: ${last && last.message}`);
}

export const PASS_HTTP_PORTS = [8861, 8862, 8863, 8864, 8865, 8866, 8867, 8868, 8869];
export const PASS_CDP_PORTS = [9401, 9402, 9403, 9404, 9405, 9406, 9407, 9408, 9409];
