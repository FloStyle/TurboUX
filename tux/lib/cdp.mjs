// Browser driver over the Chrome DevTools Protocol (CDP), with the global
// WebSocket of Node 24 and no dependency. SPEC section 7.
//
// One browser process per launch(), with its own temporary profile. The caller
// keeps the returned object and calls close(): close() stops only the process
// tree that launch() started (by PID), never a process by image name, because
// the user's own browser uses the same executable.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];

// Flags. Why each one:
// - --use-angle=swiftshader + --enable-unsafe-swiftshader: software WebGL, so
//   three.js canvases have ink in headless mode and give the same pixels on
//   each run (a real GPU driver can change pixels between runs and machines).
//   --disable-gpu is NOT used: it can turn WebGL off.
// - --disable-gpu-rasterization: page content is rastered by the CPU. With GPU
//   (SwiftShader) raster, gradients, blurs and scaled images came out in one of
//   two versions (+-1 per channel) from run to run; CPU raster gave equal bytes.
// - --force-device-scale-factor=1, --font-render-hinting=none,
//   --disable-lcd-text: text pixels do not depend on the display settings.
// - background throttling flags: a hidden headless tab must not slow its timers.
// - --mute-audio, --autoplay-policy: media can start with no sound and no prompt.
export const DEFAULT_FLAGS = [
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--disable-sync', '--disable-background-networking', '--disable-component-update',
  '--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,msEdgeSidebarV2,msImplicitSignin,EdgeCollections',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-rasterization',
  '--force-device-scale-factor=1', '--font-render-hinting=none', '--disable-lcd-text',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows', '--disable-hang-monitor',
  '--mute-audio', '--autoplay-policy=no-user-gesture-required',
  '--hide-crash-restore-bubble', '--password-store=basic',
];

export function findBrowser(explicit) {
  if (explicit) { if (!existsSync(explicit)) throw new Error(`browser not found: ${explicit}`); return explicit; }
  const b = BROWSERS.find(p => existsSync(p));
  if (!b) throw new Error('no browser found (Edge or Chrome)');
  return b;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// One WebSocket to the browser endpoint. Pages talk through flat sessions
// (Target.attachToTarget flatten), so one socket serves every page.
class Connection {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map(); // sessionId|'' -> Set(fn(method, params))
    this.closed = false;
    ws.addEventListener('message', ev => this._onMessage(ev.data));
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const { ko } of this.pending.values()) ko(new Error('CDP connection closed'));
      this.pending.clear();
    });
  }
  _onMessage(data) {
    const msg = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.ko(new Error(`${p.method}: ${msg.error.message}${msg.error.data ? ' (' + msg.error.data + ')' : ''}`));
      else p.ok(msg.result);
      return;
    }
    const set = this.listeners.get(msg.sessionId || '');
    if (set) for (const fn of [...set]) { try { fn(msg.method, msg.params); } catch { /* a listener must not break the socket */ } }
  }
  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error('CDP connection closed'));
    const id = this.nextId++;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((ok, ko) => {
      this.pending.set(id, { ok, ko, method });
      this.ws.send(JSON.stringify(msg));
    });
  }
  on(sessionId, fn) {
    const k = sessionId || '';
    if (!this.listeners.has(k)) this.listeners.set(k, new Set());
    this.listeners.get(k).add(fn);
    return () => this.listeners.get(k).delete(fn);
  }
}

// Key name -> CDP key event fields, for page.press(). Enough for menu navigation.
const KEYS = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' }, Escape: { code: 'Escape', keyCode: 27 },
  Backspace: { code: 'Backspace', keyCode: 8 }, Tab: { code: 'Tab', keyCode: 9 },
  ' ': { code: 'Space', keyCode: 32, text: ' ' }, Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 }, ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 }, ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  PageUp: { code: 'PageUp', keyCode: 33 }, PageDown: { code: 'PageDown', keyCode: 34 },
  Delete: { code: 'Delete', keyCode: 46 }, Control: { code: 'ControlLeft', keyCode: 17 },
};
function keyInfo(name) {
  if (KEYS[name]) return { key: KEYS[name].key || name, ...KEYS[name] };
  if (name.length === 1) {
    const up = name.toUpperCase();
    const code = /[A-Z]/.test(up) ? 'Key' + up : /[0-9]/.test(name) ? 'Digit' + name : '';
    return { key: name, code, keyCode: up.charCodeAt(0), text: name };
  }
  return { key: name, code: name, keyCode: 0 };
}

class Page {
  constructor(conn, targetId, sessionId, opts) {
    this.conn = conn;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.errors = [];
    this.width = opts.width;
    this.height = opts.height;
    this._inflight = new Map(); // requestId -> url
    this._lastNet = Date.now();
    this._loadWaiters = [];
    this._off = conn.on(sessionId, (m, p) => this._onEvent(m, p));
  }
  send(method, params) { return this.conn.send(method, params, this.sessionId); }
  on(fn) { return this.conn.on(this.sessionId, fn); }
  _onEvent(m, p) {
    if (m === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails || {};
      const text = (d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception';
      this.errors.push({ type: 'exception', text: String(text).split('\n').slice(0, 3).join(' | '), url: d.url || '', line: d.lineNumber });
    } else if (m === 'Runtime.consoleAPICalled' && (p.type === 'error' || p.type === 'assert')) {
      const text = (p.args || []).map(a => a.value !== undefined ? String(a.value) : a.description || a.type).join(' ');
      this.errors.push({ type: 'console', text: text.slice(0, 500) });
    } else if (m === 'Log.entryAdded' && p.entry && p.entry.level === 'error') {
      this.errors.push({ type: 'log', source: p.entry.source, text: String(p.entry.text).slice(0, 500), url: p.entry.url || '' });
    } else if (m === 'Network.requestWillBeSent') {
      // Media and streams keep their request open while the element exists: they never become "idle".
      if (p.type === 'Media' || p.type === 'EventSource' || p.type === 'WebSocket') return;
      this._inflight.set(p.requestId, p.request && p.request.url);
      this._lastNet = Date.now();
    } else if (m === 'Network.loadingFinished' || m === 'Network.loadingFailed') {
      this._inflight.delete(p.requestId);
      this._lastNet = Date.now();
    } else if (m === 'Page.loadEventFired') {
      const w = this._loadWaiters; this._loadWaiters = [];
      for (const fn of w) fn();
    }
  }
  async _init() {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Log.enable');
    await this.send('Network.enable');
    await this.setViewport(this.width, this.height);
  }
  async setViewport(width, height) {
    this.width = width; this.height = height;
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false, screenWidth: width, screenHeight: height });
  }
  // Runs before the page scripts on each later navigation. Returns an id for removeInitScript.
  async addInitScript(source) {
    const r = await this.send('Page.addScriptToEvaluateOnNewDocument', { source });
    return r.identifier;
  }
  removeInitScript(id) { return this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: id }); }

  // Navigate, wait for the load event, then poll `ready` (a JS expression) until truthy.
  async goto(url, { ready, timeout = 10000, pollMs = 50 } = {}) {
    // A load event that arrives before the waiter is set would be lost; register first.
    const loaded = new Promise(r => this._loadWaiters.push(r));
    this._inflight.clear();
    const nav = await this.send('Page.navigate', { url });
    if (nav.errorText) throw new Error(`navigate ${url}: ${nav.errorText}`);
    const t0 = Date.now();
    const to = sleep(timeout).then(() => 'timeout');
    if (await Promise.race([loaded, to]) === 'timeout') throw new Error(`load timeout (${timeout} ms): ${url}`);
    if (ready) {
      for (;;) {
        let v = false;
        try { v = await this.eval(`!!(${ready})`); } catch { v = false; }
        if (v) break;
        if (Date.now() - t0 > timeout) throw new Error(`ready timeout (${timeout} ms): ${ready}`);
        await sleep(pollMs);
      }
    }
  }
  // Evaluate in the page global scope, so script-scoped let/const of the page are visible.
  // value: false = do not copy the result back (a statement may end on a DOM node or a big object).
  async eval(expression, { timeout = 15000, value = true } = {}) {
    const p = this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: value, userGesture: true, allowUnsafeEvalBlockedByCSP: true });
    let timer;
    const to = new Promise((_, ko) => { timer = setTimeout(() => ko(new Error(`eval timeout (${timeout} ms): ${expression.slice(0, 120)}`)), timeout); });
    const r = await Promise.race([p, to]).finally(() => clearTimeout(timer));
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      const text = (d.exception && (d.exception.description || d.exception.value)) || d.text;
      const e = new Error(`page exception: ${String(text).split('\n')[0]}`);
      e.pageException = true;
      throw e;
    }
    return value && r.result ? r.result.value : undefined;
  }
  // Wait until no request is in flight for idleMs (real time). Returns false on timeout.
  async waitForNetworkIdle({ idleMs = 150, timeout = 10000 } = {}) {
    const t0 = Date.now();
    for (;;) {
      if (this._inflight.size === 0 && Date.now() - this._lastNet >= idleMs) return true;
      if (Date.now() - t0 > timeout) return false;
      await sleep(25);
    }
  }
  inflight() { return [...this._inflight.values()]; }
  async screenshot({ clip } = {}) {
    const params = { format: 'png', fromSurface: true, captureBeyondViewport: false };
    if (clip) params.clip = { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: clip.scale || 1 };
    const r = await this.send('Page.captureScreenshot', params);
    return Buffer.from(r.data, 'base64');
  }
  async press(name) {
    const k = keyInfo(name);
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode };
    await this.send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, text: k.text, unmodifiedText: k.text });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
  async click(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
  async close() {
    this._off();
    try { await this.conn.send('Target.closeTarget', { targetId: this.targetId }); } catch { /* already gone */ }
  }
}

// Read "DevTools listening on ws://..." from stderr.
function waitForEndpoint(proc, timeout) {
  return new Promise((ok, ko) => {
    let buf = '';
    const timer = setTimeout(() => ko(new Error('browser did not print its DevTools endpoint in time:\n' + buf.slice(-2000))), timeout);
    const onData = d => {
      buf += d.toString();
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) { clearTimeout(timer); proc.stderr.off('data', onData); proc.stderr.resume(); ok(m[1]); }
    };
    proc.stderr.on('data', onData);
    proc.once('exit', code => { clearTimeout(timer); ko(new Error(`browser exited early (code ${code}):\n` + buf.slice(-2000))); });
  });
}

export async function launch({ width = 1920, height = 1080, headless = true, port = 0, executable, extraArgs = [], timeout = 20000 } = {}) {
  const exe = findBrowser(executable);
  const userDataDir = mkdtempSync(join(tmpdir(), 'tux-browser-'));
  const args = [
    ...(headless ? ['--headless=new'] : []),
    `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`, ...DEFAULT_FLAGS, ...extraArgs, 'about:blank',
  ];
  const proc = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  const pid = proc.pid;
  let exited = false;
  proc.once('exit', () => { exited = true; });
  let wsUrl;
  try { wsUrl = await waitForEndpoint(proc, timeout); }
  catch (e) { killTree(pid); cleanDir(userDataDir); throw e; }
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, ko) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', () => ko(new Error('cannot open CDP socket')), { once: true }); });
  const conn = new Connection(ws);
  const pages = new Set();

  const browser = {
    pid,
    executable: exe,
    args,
    userDataDir,
    wsUrl,
    send: (m, p) => conn.send(m, p),
    async version() { return conn.send('Browser.getVersion'); },
    async newPage({ width: w = width, height: h = height } = {}) {
      const { targetId } = await conn.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await conn.send('Target.attachToTarget', { targetId, flatten: true });
      const page = new Page(conn, targetId, sessionId, { width: w, height: h });
      await page._init();
      pages.add(page);
      return page;
    },
    async close() {
      try { await Promise.race([conn.send('Browser.close'), sleep(3000)]); } catch { /* socket may close first */ }
      const t0 = Date.now();
      while (!exited && Date.now() - t0 < 5000) await sleep(100);
      if (!exited) killTree(pid);
      try { ws.close(); } catch { /* ignore */ }
      cleanDir(userDataDir);
    },
  };
  return browser;
}

// Stop the process tree of one PID. taskkill /T needs the PID, not an image name.
function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(pid, 'SIGKILL');
  } catch { /* already gone */ }
}

// The profile folder stays locked for a short time after exit; retry.
function cleanDir(dir) {
  for (let i = 0; i < 10; i++) {
    try { rmSync(dir, { recursive: true, force: true }); return; } catch { /* locked */ }
    const t = Date.now(); while (Date.now() - t < 200) { /* short sync wait: close() may run at exit */ }
  }
}
