// Minimal headless Edge driver for the build checks (private to the split/build tests).
// It does not depend on lib/cdp.mjs on purpose: the two were written in parallel.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

const BROWSERS = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function launch({ port = 9528, width = 1920, height = 1080 } = {}) {
  const exe = BROWSERS.find(existsSync);
  if (!exe) throw new Error('no Edge or Chrome found');
  const profile = mkdtempSync(join(tmpdir(), 'tux-a2-edge-'));
  const proc = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 100; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (targets.some(t => t.type === 'page')) break; } catch { /* not up yet */ }
    await sleep(100);
  }
  const page = targets && targets.find(t => t.type === 'page');
  if (!page) { proc.kill(); throw new Error('browser did not start'); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, ko) => { ws.onopen = ok; ws.onerror = ko; });
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.ko(new Error(m.error.message)) : p.ok(m.result); }
    else if (m.method) for (const l of listeners) l(m);
  };
  const send = (method, params = {}) => new Promise((ok, ko) => { const i = ++id; pending.set(i, { ok, ko }); ws.send(JSON.stringify({ id: i, method, params })); });
  const log = { errors: [], requests: [], failed: [], console: [] };
  listeners.push(m => {
    if (m.method === 'Runtime.exceptionThrown') log.errors.push('exception: ' + (m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description || m.params.exceptionDetails.text));
    else if (m.method === 'Runtime.consoleAPICalled') {
      const text = m.params.args.map(a => a.value !== undefined ? String(a.value) : a.description || '').join(' ');
      log.console.push(`${m.params.type}: ${text}`);
      if (m.params.type === 'error') log.errors.push('console.error: ' + text);
    }
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') log.errors.push(`log: ${m.params.entry.text} ${m.params.entry.url || ''}`);
    else if (m.method === 'Network.requestWillBeSent') log.requests.push(m.params.request.url.slice(0, 200));
    else if (m.method === 'Network.loadingFailed') log.failed.push(`${m.params.errorText} ${m.params.type} ${m.params.requestId}`);
  });
  await send('Runtime.enable'); await send('Log.enable'); await send('Network.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text);
    return r.result.value;
  };
  return {
    pid: proc.pid, log, send, evaluate,
    async goto(url, ready, timeout = 20000) {
      await send('Page.navigate', { url });
      const t0 = Date.now();
      for (;;) {
        try { if (await evaluate(ready)) return; } catch { /* page not ready */ }
        if (Date.now() - t0 > timeout) throw new Error(`not ready after ${timeout} ms: ${ready}`);
        await sleep(100);
      }
    },
    async screenshot(clip) {
      const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
      return Buffer.from(r.data, 'base64');
    },
    async close() {
      try { await send('Browser.close'); } catch { /* already gone */ }
      ws.close();
      await sleep(500);
      try { process.kill(proc.pid); } catch { /* exited */ }
      await sleep(300);
      try { rmSync(profile, { recursive: true, force: true }); } catch { /* locked files: leave them in temp */ }
    },
  };
}

// Decode an 8-bit RGB / RGBA PNG (the format of DevTools screenshots).
export function decodePng(buf) {
  let p = 8, w = 0, h = 0, ct = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9]; }
    else if (type === 'IDAT') idat.push(d);
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(w * h * bpp);
  const stride = w * bpp;
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= bpp ? out[y * stride + x - bpp] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = x >= bpp && y ? out[(y - 1) * stride + x - bpp] : 0;
      let pr = 0;
      if (f === 1) pr = a; else if (f === 2) pr = b; else if (f === 3) pr = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[y * stride + x] = (v + pr) & 255;
    }
  }
  return { w, h, bpp, data: out };
}

// Count of distinct colors (coarse) in a PNG: 1 means a blank area.
export function colorCount(png) {
  const { data, bpp } = decodePng(png);
  const s = new Set();
  for (let i = 0; i < data.length; i += bpp * 7) s.add((data[i] >> 3) << 10 | (data[i + 1] >> 3) << 5 | data[i + 2] >> 3);
  return s.size;
}
