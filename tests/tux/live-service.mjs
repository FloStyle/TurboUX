// Test helper of the live tests: a static file server plus a tiny fake of the live service routes
// (live-contract.md 4.2) for feedback, provenance and overrides. Not the real server (agent B1):
// it checks the session key, the revisions (409) and validates override records with the same
// module as the real server. state.down = true makes every API call fail like a stopped server.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { resolveUnder, MIME } from '../../tux/lib/static-server.mjs';
import { applyWrite } from '../../tux/lib/overrides.mjs';

// components: the component registry (list of IDs or of components); an insert record of another
// component is refused (HTTP 400), as the real server does.
export async function startLiveServer({ root, ports, projectId, provenance = { version: 1, assets: [], elements: [] }, key = 'test-key', components = null }) {
  const state = {
    key, down: false, log: [], conflict: { provenance: 0, overrides: 0 },
    feedback: { version: 1, revision: 0, comments: [] },
    provenance: { ...JSON.parse(JSON.stringify(provenance)), revision: 0 },
    overrides: { version: 1, revision: 0, records: [] },
  };
  const json = (res, v, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(v)); };
  const base = `/api/live/${projectId}/`;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/api/session') return json(res, { key: state.key });
      if (url.pathname.startsWith(base)) {
        if (state.down) { res.destroy(); return; }
        if ((req.headers['x-turboux-key'] ?? req.headers['x-turboui-key']) !== state.key) return json(res, { error: 'Session authorization required' }, 401);
        const what = url.pathname.slice(base.length);
        if (!['feedback', 'provenance', 'overrides'].includes(what)) return json(res, { error: 'not found' }, 404);
        if (req.method === 'GET') { state.log.push({ method: 'GET', what }); return json(res, state[what]); }
        let raw = ''; for await (const c of req) raw += c;
        const body = JSON.parse(raw || '{}');
        state.log.push({ method: 'POST', what, body });
        if (what === 'feedback') {
          const list = state.feedback.comments;
          if (body.action === 'add') list.push({ ...body.comment, n: list.reduce((m, c) => Math.max(m, c.n), 0) + 1 });
          else {
            const c = list.find(x => x.uid === body.commentId);
            if (!c) return json(res, { error: 'unknown comment' }, 404);
            if (body.action === 'delete') list.splice(list.indexOf(c), 1); else c.status = body.action === 'resolve' ? 'done' : 'open';
          }
          state.feedback.revision++;
          return json(res, { ok: true, revision: state.feedback.revision });
        }
        if (state.conflict[what] > 0) { state.conflict[what]--; state[what].revision++; return json(res, { error: 'stale revision' }, 409); }
        if (body.expectedRevision !== state[what].revision) return json(res, { error: 'stale revision' }, 409);
        if (what === 'provenance') {
          const p = state.provenance, t = body.target || {};
          const list = t.match ? p.assets : p.elements, k = t.match ? 'match' : 'selector';
          let r = list.find(x => x[k] === (t.match || t.selector));
          if (!r) { r = { [k]: t.match || t.selector }; list.push(r); }
          Object.assign(r, { provenance: body.provenance, note: body.note, reviewer: body.reviewer });
          p.revision++;
          return json(res, { ok: true, revision: p.revision });
        }
        const w = applyWrite(state.overrides, body, components ? { components } : {});
        if (w.errors.length) return json(res, { error: w.errors.join('; ') }, 400);
        state.overrides = { ...w.doc, revision: state.overrides.revision + 1 };
        return json(res, { ok: true, revision: state.overrides.revision });
      }
      const file = resolveUnder(root, url.pathname);
      if (!file) { res.writeHead(403); return res.end(); }
      let f = file; const st = await stat(f).catch(() => null);
      if (st && st.isDirectory()) f = join(f, 'index.html');
      const data = await readFile(f).catch(() => null);
      if (!data) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': MIME[extname(f).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(data);
    } catch (e) { json(res, { error: String(e.message) }, 500); }
  });
  const sockets = new Set();
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  let port = null, last;
  for (const p of ports) {
    try { await new Promise((ok, ko) => { server.once('error', ko); server.listen(p, '127.0.0.1', ok); }); port = server.address().port; break; } catch (e) { last = e; }
  }
  if (!port) throw new Error(`no free port in ${ports}: ${last && last.message}`);
  return {
    state, port, url: `http://127.0.0.1:${port}/`,
    close: () => new Promise(done => { for (const s of sockets) s.destroy(); server.close(() => done()); }),
  };
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function until(fn, { timeout = 10000, step = 50, what = 'condition' } = {}) {
  const t0 = Date.now();
  for (;;) {
    let v; try { v = await fn(); } catch { v = undefined; }
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timeout (${timeout} ms): ${what}`);
    await sleep(step);
  }
}
// A mouse drag through CDP: press, moves in steps, release. Modifier bits: 1 = Alt, 8 = Shift.
// moveModifiers apply to the moves and the release only (Alt while moving = no snap).
export async function drag(page, from, to, { steps = 6, modifiers = 0, moveModifiers = modifiers } = {}) {
  const m = (type, x, y, extra = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, modifiers, ...extra });
  await m('mouseMoved', from[0], from[1]);
  await m('mousePressed', from[0], from[1], { button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= steps; i++) await m('mouseMoved', from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps, { button: 'left', buttons: 1, modifiers: moveModifiers });
  await m('mouseReleased', to[0], to[1], { button: 'left', buttons: 0, clickCount: 1 });
}
