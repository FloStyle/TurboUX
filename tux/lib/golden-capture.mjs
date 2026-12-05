// Golden capture: one picture (stage only, design pixels) and one geometry file per state.
// Each state starts from a clean profile: storage cleared, page reloaded, harness clock at 0.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch } from './cdp.mjs';
import { startServer } from './static-server.mjs';
import { loadProjectIdMaps, idResolverExpression, annotateElements } from './id-map.mjs';

const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const HARNESS_FILE = join(toolDir, 'runtime', 'harness.js');
export const TOOL_VERSION = 'tux-golden/1';

export function harnessSource({ clock, seed }) {
  return `window.__TUX_HARNESS__=${JSON.stringify({ clock, seed })};\n` + readFileSync(HARNESS_FILE, 'utf8');
}

// Ports reserved by the caller are tried in order; the first free one wins.
async function serveOn(root, ports) {
  let last;
  for (const port of ports) {
    try { return await startServer({ root, port }); } catch (e) { last = e; }
  }
  throw new Error(`no free http port in ${ports.join(',')}: ${last && last.message}`);
}

const sha256 = b => createHash('sha256').update(b).digest('hex');
const r4 = x => Math.round(x * 10000) / 10000;

// Measure the stage scale and grow or shrink the viewport until the stage is
// drawn at 1:1 (design pixels = CSS pixels). Pages that fit their stage to the
// window give blurred pictures at any other scale.
async function measureStage(page, cfg) {
  return page.eval(`(function(){var e=document.querySelector(${JSON.stringify(cfg.stage)});if(!e)return null;var r=e.getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height};})()`);
}

export async function loadClean(page, url, cfg, origin) {
  if (origin) { try { await page.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' }); } catch { /* file:// has no storage origin */ } }
  await page.goto(url, { ready: cfg.ready, timeout: cfg.loadTimeout || 20000 });
  if (!origin) {
    // A file:// page has no storage origin for CDP, so a state would inherit the storage of the
    // state before it. Clear the storage from inside the page, then load again when it held data.
    const had = await page.eval('(function(){try{var n=localStorage.length+sessionStorage.length;localStorage.clear();sessionStorage.clear();return n}catch(e){return 0}})()');
    if (had) await page.goto(url, { ready: cfg.ready, timeout: cfg.loadTimeout || 20000 });
  }
  await page.eval('window.__tux ? __tux.flush() : null');
  await page.waitForNetworkIdle({ timeout: 10000 });
  await page.eval('document.fonts ? document.fonts.ready.then(function(){return 1}) : 1');
}

export async function fitViewport(page, url, cfg, origin, log) {
  let [w, h] = cfg.viewport || cfg.design;
  const [dw, dh] = cfg.design;
  let r = null;
  for (let i = 0; i < 8; i++) {
    await page.setViewport(w, h);
    await loadClean(page, url, cfg, origin);
    r = await measureStage(page, cfg);
    if (!r) throw new Error(`stage not found: ${cfg.stage}`);
    const kx = r.w / dw, ky = r.h / dh;
    if (Math.abs(kx - 1) < 1e-4 && Math.abs(ky - 1) < 1e-4) break;
    if (!cfg.fit) break;
    // Uniform scale: the same deficit on both axes; a dimension that is not the limit only gets slack.
    const k = Math.min(kx, ky);
    if (k < 1) { w += Math.ceil(dw * (1 - k)) || 1; h += Math.ceil(dh * (1 - k)) || 1; }
    else { w -= Math.max(1, Math.floor(dw * (k - 1))); h -= Math.max(1, Math.floor(dh * (k - 1))); }
  }
  const scale = r ? r4(r.w / dw) : null;
  log && log(`viewport ${w}x${h}, stage at (${r && r.x}, ${r && r.y}) scale ${scale}`);
  return { viewport: [w, h], scale };
}

export async function runStep(page, step) {
  if (typeof step === 'string') {
    await page.eval(step, { value: false, timeout: 60000 });
    await page.eval('__tux.flush()');
    await page.waitForNetworkIdle({ timeout: 8000 });
    return;
  }
  if (typeof step.advance === 'number') { await page.eval(`__tux.advance(${step.advance})`, { timeout: 180000 }); await page.waitForNetworkIdle({ timeout: 8000 }); return; }
  if (step.key) { await page.press(step.key); await page.eval('__tux.flush()'); await page.waitForNetworkIdle({ timeout: 8000 }); return; }
  if (step.idle) { await page.waitForNetworkIdle({ timeout: step.timeout || 10000 }); return; }
  if (step.wait) {
    // Poll on virtual time so the result does not depend on the machine speed.
    const ok = await page.eval(`(async function(){for(var i=0;i<${Math.ceil((step.timeout || 10000) / 16)};i++){if(${step.wait})return true;await __tux.frame();}return !!(${step.wait});})()`, { timeout: 60000 });
    if (!ok) throw new Error(`wait condition not met: ${step.wait}`);
  }
}

export async function captureState(page, { url, origin, cfg, state, outDir, stagePos }) {
  const t0 = Date.now();
  page.errors.length = 0;
  const rec = { id: state.id, title: state.title || '', status: 'ok', stateKey: null, errors: [], ms: 0 };
  let failure = null;
  const phases = rec.phases = {};
  let tp = Date.now();
  const lap = k => { const n = Date.now(); phases[k] = n - tp; tp = n; };
  try {
    await loadClean(page, url, cfg, origin);
    lap('load');
    for (const step of [...state.before, ...state.setup]) await runStep(page, step);
    lap('setup');
    // Fixed virtual time for every run: settle, then two short rounds for late network loads.
    await page.eval(`__tux.advance(${Number(state.settleMs) || 0})`, { timeout: 180000 });
    await page.waitForNetworkIdle({ timeout: 10000 });
    for (let i = 0; i < 2; i++) { await page.eval('__tux.advance(32)'); await page.waitForNetworkIdle({ timeout: 10000 }); }
    lap('settle');
    // expect: a JS condition that proves the setup reached the wanted state (a wrong state is a silent bad golden).
    if (state.expect) {
      const ok = await page.eval(`(function(){try{return !!(${state.expect});}catch(e){return false;}})()`);
      if (!ok) { rec.status = 'error'; rec.setupError = `expect failed: ${state.expect}`; }
    }
  } catch (e) {
    failure = e;
    rec.status = 'error';
    rec.setupError = String(e.message || e);
  }
  try {
    await page.eval('__tux.freeze()', { timeout: 20000 });
    lap('freeze');
    const r = await measureStage(page, cfg);
    const scale = r ? r.w / cfg.design[0] : 1;
    const clip = { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 / scale };
    // The compositor can still change pixels shortly after the page is still (image decode,
    // tile raster): take pictures until two in a row are the same bytes.
    let png = await page.screenshot({ clip }), shots = 1;
    for (; shots < (cfg.maxShots || 8); shots++) {
      await new Promise(r => setTimeout(r, cfg.shotDelayMs ?? 250));
      const next = await page.screenshot({ clip });
      if (next.equals(png)) break;
      png = next;
    }
    rec.shots = shots;
    if (shots >= (cfg.maxShots || 8)) rec.unstable = true;
    lap('shot');
    const geomOpts = { stage: cfg.stage, designWidth: cfg.design[0], designHeight: cfg.design[1] };
    const g = await page.eval(`__tux.measure(${JSON.stringify(geomOpts)})`, { timeout: 30000 });
    // Optional element IDs (project ID maps). Compare ignores `id`, `idn` and `idScreens`.
    let ids = null;
    if (cfg.idMaps && cfg.idMaps.length) ids = await page.eval(idResolverExpression(cfg.idMaps, cfg.stage), { timeout: 30000 });
    const masks = state.mask.length ? await page.eval(`__tux.rects(${JSON.stringify(state.mask)}, ${JSON.stringify(geomOpts)})`) : [];
    rec.stateKey = cfg.stateKey ? await page.eval(`(function(){try{return String(${cfg.stateKey});}catch(e){return 'error: '+e.message;}})()`) : null;
    rec.scale = r4(scale);
    if (stagePos && r && (Math.abs(r.x - stagePos.x) > 0.01 || Math.abs(r.y - stagePos.y) > 0.01)) rec.stageMoved = [r.x, r.y];
    const geom = {
      id: state.id, stateKey: rec.stateKey, pixel: state.pixel, tolerance: state.tolerance || 0, maxPixels: state.maxPixels || 0, mask: state.mask, masks,
      stage: g.stage, design: cfg.design, elements: g.elements,
    };
    if (ids) { geom.idScreens = ids.screens; rec.ids = annotateElements(g.elements, ids); if (ids.badSelectors && ids.badSelectors.length) rec.badIdSelectors = ids.badSelectors; }
    writeFileSync(join(outDir, state.id + '.png'), png);
    writeFileSync(join(outDir, state.id + '.geom.json'), JSON.stringify(geom, null, 1));
    rec.elements = g.elements.length;
    lap('measure');
  } catch (e) {
    rec.status = 'error';
    rec.captureError = String(e.message || e);
    failure = failure || e;
  }
  rec.errors = page.errors.slice();
  rec.ms = Date.now() - t0;
  return rec;
}

// Main entry. src = { url } or { file, fileProtocol }.
export async function capture({ cfg, states, src, outDir, httpPorts = [8801, 8802, 8803, 8804, 8805, 8806, 8807, 8808, 8809], cdpPort = 9301, headless = true, log = console.log, executable, extraArgs = [] }) {
  const tStart = Date.now();
  outDir = resolve(outDir);
  if (cfg.idMaps === undefined) cfg = { ...cfg, idMaps: loadProjectIdMaps(cfg.projectDir) };
  mkdirSync(outDir, { recursive: true });
  let server = null, url, sourceSha256 = null, sourceLabel;
  if (src.file) {
    const file = resolve(src.file);
    if (!existsSync(file)) throw new Error(`file not found: ${file}`);
    sourceSha256 = sha256(readFileSync(file));
    sourceLabel = file;
    if (src.fileProtocol) url = pathToFileURL(file).href;
    else {
      server = await serveOn(dirname(file), httpPorts);
      url = server.url + encodeURIComponent(basename(file));
    }
  } else {
    url = src.url;
    sourceLabel = url;
    try { const res = await fetch(url); sourceSha256 = sha256(Buffer.from(await res.arrayBuffer())); } catch { sourceSha256 = null; }
  }
  const origin = url.startsWith('http') ? new URL(url).origin : null;
  const [vw, vh] = cfg.viewport || cfg.design;
  let browser = null;
  const records = [];
  try {
    browser = await launch({ width: vw, height: vh, port: cdpPort, headless, executable, extraArgs });
    const ver = await browser.version();
    log(`browser ${ver.product} pid ${browser.pid}, page ${url}`);
    const page = await browser.newPage({ width: vw, height: vh });
    await page.send('Emulation.setLocaleOverride', { locale: cfg.locale }).catch(() => {});
    await page.send('Emulation.setTimezoneOverride', { timezoneId: cfg.timezone }).catch(() => {});
    await page.addInitScript(harnessSource(cfg));
    const fit = await fitViewport(page, url, cfg, origin, log);
    const pos = await measureStage(page, cfg);
    for (const state of states) {
      const rec = await captureState(page, { url, origin, cfg, state, outDir, stagePos: pos });
      records.push(rec);
      log(`${rec.status === 'ok' ? 'ok ' : 'ERR'} ${state.id.padEnd(34)} ${String(rec.ms).padStart(5)} ms  ${rec.stateKey || ''}${rec.errors.length ? '  page errors: ' + rec.errors.length : ''}${rec.setupError ? '  setup: ' + rec.setupError : ''}${rec.captureError ? '  capture: ' + rec.captureError : ''}`);
    }
    const index = {
      tool: TOOL_VERSION,
      date: new Date().toISOString(),
      source: { label: sourceLabel, url, sha256: sourceSha256 },
      project: cfg.project,
      browser: { product: ver.product, flags: browser.args.filter(a => a.startsWith('--') && !a.startsWith('--user-data-dir') && !a.startsWith('--remote-debugging-port')) },
      config: { stage: cfg.stage, design: cfg.design, viewport: fit.viewport, scale: fit.scale, clock: cfg.clock, seed: cfg.seed, locale: cfg.locale, timezone: cfg.timezone, stateKey: cfg.stateKey, ready: cfg.ready },
      totalMs: Date.now() - tStart,
      summary: {
        states: records.length,
        ok: records.filter(r => r.status === 'ok').length,
        errors: records.filter(r => r.status !== 'ok').length,
        pageErrors: records.reduce((n, r) => n + r.errors.length, 0),
      },
      states: records,
    };
    writeFileSync(join(outDir, 'index.json'), JSON.stringify(index, null, 1));
    return index;
  } finally {
    if (browser) await browser.close();
    if (server) await server.close();
  }
}
