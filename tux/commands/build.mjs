// tux build: assemble a project back into a page.
//   --exact          the page as split, no injection (byte parity with the source)
//   (default)        dev folder: index.html + asset folders, overlay injected
//   --single         one HTML file, all assets inline, works from file:// offline
//   --single --lite  same, videos replaced by a tiny placeholder clip
// Injection contract: SPEC section 6, extended by live-contract.md section 6 (live bridge, overrides).
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { assemble, FILE_MIME, scanBlocks, sha256hex } from '../lib/legacy-html.mjs';
import { loadProject, loadSideData, toolVersion } from '../lib/project.mjs';
import { configComponents, configTokens, styleText as overridesCss, emptyOverrides, validateOverrides } from '../lib/overrides.mjs';
import { gridLines } from '../lint/grid.block-on-grid.mjs';

export const describe = 'Build a project: --exact page, dev folder, or --single offline HTML file';
export const usage = `tux build --project <dir> --exact --out <file.html> [--verify]
tux build --project <dir> --out <folder> [--no-overlay] [--no-overrides] [--harness] [--golden <dir>]
tux build --project <dir> --single --out <file.html> [--lite] [--no-overlay] [--no-overrides] [--harness] [--golden <dir>]
  --verify        with --exact: exit 1 when the sha256 differs from project.source.sha256
  --no-overrides  leave PROJ/overrides.json out (--exact never has it)
  --golden <dir>  golden folder whose index.json gives the state keys of the screen table
                  (default PROJ/golden; without it the table has no keys)`;

const JUNK = /^(thumbs\.db|desktop\.ini|\.ds_store)$|\.(tmp|bak)$/i;

// 1 s, 16x16 black H.264 clip. It stands in for every video in a --lite build,
// so a page that waits for "ended" or reads the size still runs.
const PLACEHOLDER_MP4 =
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAALzbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAA' +
  'AAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAkJ0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAA' +
  'AAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAG6' +
  'bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABZW1pbmYAAAAUdm1o' +
  'ZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAASVzdGJsAAAAwXN0c2QAAAAAAAAAAQAAALFhdmMxAAAAAAAAAAEAAAAAAAAA' +
  'AAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABDExhdmMgbGlieDI2NAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAN2F2Y0MBZAAK/+EAGWdkAAqscgRewEQAAAMABAAA' +
  'AwAIPEiWEYABAAdo6EOBlLIs/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAABYgAAAAAAAAABhzdHRzAAAAAAAAAAEAAAABAABAAAAAABxzdHNjAAAAAAAA' +
  'AAEAAAABAAAAAQAAAAEAAAAUc3RzegAAAAAAAALEAAAAAQAAABRzdGNvAAAAAAAAAAEAAAMjAAAAPXVkdGEAAAA1bWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFw' +
  'cGwAAAAAAAAAAAAAAAAIaWxzdAAAAAhmcmVlAAACzG1kYXQAAAKvBgX//6vcRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY1IHIzMjIzIDA0ODBjYjAgLSBILjI2' +
  'NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDI1IC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSBy' +
  'ZWY9MTYgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MzoweDEzMyBtZT11bWggc3VibWU9MTAgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MSBtZV9yYW5n' +
  'ZT0yNCBjaHJvbWFfbWU9MSB0cmVsbGlzPTIgOHg4ZGN0PTEgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFk' +
  'cz0xIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5l' +
  'ZF9pbnRyYT0wIGJmcmFtZXM9OCBiX3B5cmFtaWQ9MiBiX2FkYXB0PTIgYl9iaWFzPTAgZGlyZWN0PTMgd2VpZ2h0Yj0xIG9wZW5fZ29wPTAgd2VpZ2h0cD0yIGtleWlu' +
  'dD0yNTAga2V5aW50X21pbj0xIHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NjAgcmM9Y3JmIG1idHJlZT0xIGNyZj01MS4wIHFjb21wPTAu' +
  'NjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAADWWIgQACvxILW/+Ein8=';

const isScriptEnd = /<\/script/gi;
// Text that goes inside a <script> element must not close it.
function scriptSafe(js) { return js.replace(isScriptEnd, '<\\/script'); }
// JSON for a script element: ASCII only (the page is written byte for byte) and no "<".
function jsonForScript(v) {
  return JSON.stringify(v).replace(/[\u007f-\uffff<]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
// JS source -> ASCII, so it can be written as latin1 bytes inside a UTF-8 page.
function asciiJs(src) {
  return src.replace(/[\u0080-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

function listFiles(dir, base = dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p, base));
    else if (e.isFile() && !JUNK.test(e.name)) out.push(relative(base, p).split('\\').join('/'));
  }
  return out.sort();
}

export function mimeOf(file) { return FILE_MIME[extname(file).slice(1).toLowerCase()] || 'application/octet-stream'; }

// The page exactly as split (latin1 string). Throws on a missing part.
export function assembleProject(project) {
  const dir = project.dir;
  const shell = readFileSync(join(dir, project.shell), 'latin1');
  return assemble(shell,
    file => {
      const p = join(dir, file);
      if (!existsSync(p)) throw new Error(`missing part ${file} (placeholder in ${project.shell})`);
      return readFileSync(p, 'latin1');
    },
    name => {
      const p = join(dir, 'embedded', name);
      if (!existsSync(p)) throw new Error(`missing embedded file embedded/${name}`);
      return readFileSync(p);
    });
}

// Apply build.single.patches. Each patch must match exactly `count` times (default 1).
export function applyPatches(html, patches = []) {
  for (const [i, p] of patches.entries()) {
    const find = Buffer.from(p.find, 'utf8').toString('latin1');
    const repl = Buffer.from(p.replace, 'utf8').toString('latin1');
    const found = html.split(find).length - 1;
    const want = p.count === undefined ? 1 : p.count;
    if (found !== want) throw new Error(`patch ${i} ("${p.find.slice(0, 60)}") matches ${found} times, expected ${want}. Update build.single.patches in project.json.`);
    html = html.split(find).join(repl);
  }
  return html;
}

// Insert after <head ...>, or after a <meta charset> that opens the head: the
// charset must stay inside the first 1024 bytes, and a multi-MB script before it would push it out.
export function injectHead(html, text) {
  const m = /<head\b[^>]*>/i.exec(html);
  if (!m) return text + html;
  let at = m.index + m[0].length;
  const meta = /^\s*<meta\b[^>]*charset[^>]*>/i.exec(html.slice(at, at + 512));
  if (meta) at += meta[0].length;
  return html.slice(0, at) + text + html.slice(at);
}
export function injectBodyEnd(html, text) {
  const i = html.toLowerCase().lastIndexOf('</body');
  return i < 0 ? html + text : html.slice(0, i) + text + html.slice(i);
}

// Map a reference found in the page to a project asset path, or null.
function assetPath(project, ref) {
  let s = ref.trim().replace(/[?#].*$/, '');
  while (s.startsWith('./')) s = s.slice(2);
  try { s = decodeURI(s); } catch { return null; }
  const top = s.split('/')[0];
  if (!project.assetDirs.includes(top) || s.includes('..')) return null;
  const abs = join(project.dir, s);
  return existsSync(abs) && statSync(abs).isFile() ? s : null;
}
const dataUri = (project, p) => `data:${mimeOf(p)};base64,${readFileSync(join(project.dir, p)).toString('base64')}`;

// Single file, step 1: inline the static references (outside scripts) and the external scripts.
export function inlineStatic(project, html, warn) {
  const blocks = scanBlocks(html);
  const statics = new Set(), inlinedScripts = new Set();
  const rewriteText = text => text
    .replace(/url\(\s*(["']?)([^"')\s]+)\1\s*\)/g, (all, q, ref) => {
      const p = assetPath(project, ref);
      if (!p) return all;
      statics.add(p);
      return `url(${q}${dataUri(project, p)}${q})`;
    })
    .replace(/(\s(?:src|poster|href)\s*=\s*)(["'])([^"']*)\2/gi, (all, pre, q, ref) => {
      const p = assetPath(project, ref);
      if (!p) return all;
      statics.add(p);
      return `${pre}${q}${dataUri(project, p)}${q}`;
    });
  let out = '', pos = 0;
  for (const b of blocks) {
    if (b.tag === 'script' && b.external) {
      out += rewriteText(html.slice(pos, b.openStart));
      const src = (/\bsrc\s*=\s*(["']?)([^"'\s>]+)\1/i.exec(b.attrs) || [])[2] || '';
      const p = assetPath(project, src);
      if (!p) throw new Error(`external script "${src}" is not a project file; a single file cannot load it offline`);
      inlinedScripts.add(p);
      const attrs = b.attrs.replace(/\s*\bsrc\s*=\s*(["']?)[^"'\s>]+\1/i, '');
      out += `<script${attrs} data-tux-src="${src}">${scriptSafe(readFileSync(join(project.dir, p), 'latin1'))}</script>`;
      pos = b.closeEnd;
    } else if (b.tag === 'script') {
      out += rewriteText(html.slice(pos, b.bodyStart)) + html.slice(b.bodyStart, b.bodyEnd);
      pos = b.bodyEnd;
    }
  }
  out += rewriteText(html.slice(pos));
  return { html: out, statics, inlinedScripts };
}

// Single file, step 2: the asset table for the run-time shim. Every file of the
// asset folders goes in, except inlined scripts and files only used by a static
// reference that was already inlined (unless a script path could name them).
export function buildAssetTable(project, html, { statics, inlinedScripts, lite }) {
  const dirs = project.assetDirs;
  const frag = new RegExp(`(?:${dirs.map(d => d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})/[A-Za-z0-9_./-]*`, 'g');
  const fragments = new Set();
  for (const b of scanBlocks(html)) if (b.tag === 'script' && !b.external)
    for (const m of html.slice(b.bodyStart, b.bodyEnd).matchAll(frag)) fragments.add(m[0]);
  const table = {};
  const stat = { files: 0, bytes: 0, skippedStatic: [], videos: 0, videoBytes: 0 };
  if (lite) table['__tux/placeholder.mp4'] = ['video/mp4', PLACEHOLDER_MP4];
  for (const d of dirs) for (const rel of listFiles(join(project.dir, d))) {
    const p = `${d}/${rel}`;
    if (inlinedScripts.has(p)) continue;
    if (statics.has(p) && ![...fragments].some(f => p.startsWith(f))) { stat.skippedStatic.push(p); continue; }
    const mime = mimeOf(p);
    const size = statSync(join(project.dir, p)).size;
    if (mime.startsWith('video/')) { stat.videos++; stat.videoBytes += size; if (lite) { table[p] = ['=', '__tux/placeholder.mp4']; continue; } }
    table[p] = [mime, readFileSync(join(project.dir, p)).toString('base64')];
    stat.files++; stat.bytes += size;
  }
  return { table, stat };
}

function readRuntime(toolDir, name, warn) {
  const f = join(toolDir, 'runtime', name);
  if (!existsSync(f)) { warn(`${relative(toolDir, f)} not found: skipped`); return null; }
  return asciiJs(readFileSync(f, 'utf8'));
}

function projectInfo(project) {
  return { id: project.id, title: project.title, stage: project.stage, runtime: project.runtime, viewport: project.viewport };
}

// rules/grid.json -> { design, v: [x...], h: [y...], step, tolerance }, or null when it names no line.
// The overlay draws these lines and Edit mode snaps to them: one shape for every grid source.
export function normalizeGrid(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let v = [], h = [];
  if (raw.vertical || raw.horizontal) {
    const l = gridLines({ design: raw.design, vertical: raw.vertical || {}, horizontal: raw.horizontal || {} });
    v = l.v; h = l.h;
  } else { v = Array.isArray(raw.v) ? raw.v.slice() : []; h = Array.isArray(raw.h) ? raw.h.slice() : []; }
  v = v.filter(Number.isFinite); h = h.filter(Number.isFinite);
  if (!v.length && !h.length) return null;
  const step = Number.isFinite(raw.step) && raw.step > 0 ? raw.step : Number.isFinite(raw.unit) && raw.unit > 0 ? raw.unit : 8;
  return { design: Array.isArray(raw.design) ? raw.design : null, v, h, step, tolerance: Number.isFinite(raw.tolerance) ? raw.tolerance : 0.5 };
}

function readJson(file) { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return undefined; } }

// States for live entry: the setup steps of each state and the steps that run before every state.
export function liveStates(project, flow) {
  const doc = readJson(join(project.dir, project.states || 'states.json'));
  if (!doc || !Array.isArray(doc.states)) return { list: [], defaults: { before: [], settleMs: 0 } };
  const screenOf = new Map();
  for (const sc of (flow && flow.screens) || []) for (const id of sc.states || []) if (!screenOf.has(id)) screenOf.set(id, sc.id);
  const d = doc.defaults || {};
  const list = doc.states.filter(s => s && typeof s.id === 'string').map(s => {
    const o = { id: s.id, title: s.title || '', screen: screenOf.get(s.id) || s.screen || null, setup: Array.isArray(s.setup) ? s.setup : [] };
    // Own "before" steps replace defaults.before (the golden runner does the same).
    if (Array.isArray(s.before)) o.before = s.before;
    if (s.settleMs !== undefined) o.settleMs = s.settleMs;
    if (s.expect) o.expect = s.expect;
    return o;
  });
  return { list, defaults: { before: Array.isArray(d.before) ? d.before : [], settleMs: Number(d.settleMs) || 0 } };
}

// Screen table of the live bridge: each flow screen with the state keys of its states, read from
// the index.json of a golden folder. Without that file the table has no keys (warning).
export function screenTable(flow, goldenDir, warn) {
  if (!flow || !Array.isArray(flow.screens)) return [];
  const idx = goldenDir ? readJson(join(goldenDir, 'index.json')) : undefined;
  const key = new Map();
  if (idx && Array.isArray(idx.states)) { for (const s of idx.states) if (s && s.id && typeof s.stateKey === 'string') key.set(s.id, s.stateKey); }
  else warn(`no golden index.json in ${goldenDir || '(none)'}: the screen table has no state keys`);
  return flow.screens.map(sc => {
    const states = Array.isArray(sc.states) ? sc.states : [];
    const keys = [...new Set(states.map(id => key.get(id)).filter(Boolean))];
    const row = { id: sc.id, title: sc.title || sc.id, group: sc.group || null, default: sc.default || states[0] || null, states, keys };
    if (typeof sc.when === 'string' && sc.when.trim()) row.when = sc.when;
    return row;
  });
}

// Evaluation order of the `when` expressions: flow.screenOrder (known screen ids, each once), then
// the other screens with a `when`, in flow order. Popups and overlays must come before the screen
// under them, so the project gives the order; a test can then read one list.
export function screenOrder(flow) {
  if (!flow || !Array.isArray(flow.screens)) return [];
  const withWhen = flow.screens.filter(s => s && typeof s.when === 'string' && s.when.trim()).map(s => s.id);
  const given = Array.isArray(flow.screenOrder) ? flow.screenOrder.filter((id, i, a) => withWhen.includes(id) && a.indexOf(id) === i) : [];
  return [...given, ...withWhen.filter(id => !given.includes(id))];
}

// PROJ/components/components.json (live-contract.md 9.2) for the config: each component with a
// template, the template sanitized again. null when the file is absent.
export function loadComponents(project, warn = () => {}) {
  const dir = join(project.dir, 'components');
  const f = join(dir, 'components.json');
  if (!existsSync(f)) return null;
  const raw = readJson(f);
  if (!raw || !Array.isArray(raw.components)) { warn('components/components.json is not { components: [...] }: ignored'); return null; }
  const base = resolve(dir);
  const read = rel => {
    // A template path is relative to the components folder and stays inside it.
    if (typeof rel !== 'string' || /^[\\/]|^[A-Za-z]:|(^|[\\/])\.\.([\\/]|$)/.test(rel)) return null;
    const p = resolve(base, rel), r = relative(base, p);
    if (!r || r.startsWith('..') || isAbsolute(r) || !existsSync(p) || !statSync(p).isFile()) return null;
    return readFileSync(p, 'utf8');
  };
  return { ids: raw.components.map(c => c && c.id).filter(x => typeof x === 'string'), list: configComponents(raw, read, warn) };
}
// PROJ/tokens/tokens.json (live-contract.md 9.1): name and value per group. null when absent.
export function loadTokens(project, warn = () => {}) {
  const f = join(project.dir, 'tokens', 'tokens.json');
  if (!existsSync(f)) return null;
  const raw = readJson(f);
  const t = configTokens(raw);
  if (!t) warn('tokens/tokens.json has no groups: ignored');
  return t;
}

// PROJ/overrides.json, validated. A missing file is an empty list. components: the registry IDs;
// an insert record of an unknown component is skipped.
export function loadOverrides(project, warn, components = null) {
  const f = join(project.dir, 'overrides.json');
  if (!existsSync(f)) return emptyOverrides();
  const raw = readJson(f);
  if (raw === undefined) { warn('overrides.json is not valid JSON: ignored'); return emptyOverrides(); }
  const { doc, errors } = validateOverrides(raw, { components: components || [] });
  for (const e of errors) warn(`overrides.json ${e}: record skipped`);
  return doc;
}

// Build in memory. mode: 'exact' | 'dev' | 'single'. Returns { html (latin1 string), info }.
// Options added for live use (live-contract.md 6): overrides (default true), service ({ base } of the
// live API, put in the config), golden (folder of the state-key index, default PROJ/golden).
export function buildHtml(project, { mode, toolDir, overlay = true, harness = false, lite = false, overrides = true, service = null, golden, warn = () => {} }) {
  const exact = assembleProject(project);
  const exactSha = sha256hex(Buffer.from(exact, 'latin1'));
  const info = { mode, exactSha256: exactSha, sourceSha256: project.source.sha256, sameAsSource: exactSha === project.source.sha256 };
  if (mode === 'exact') return { html: exact, info };

  const side = loadSideData(project);
  let html = exact;
  let head = '';
  if (mode === 'single') {
    html = applyPatches(html, project.build && project.build.single && project.build.single.patches);
    const st = inlineStatic(project, html, warn);
    html = st.html;
    const { table, stat } = buildAssetTable(project, html, { ...st, lite });
    info.assets = { ...stat, statics: st.statics.size, inlinedScripts: [...st.inlinedScripts] };
    const shim = readFileSync(join(toolDir, 'runtime', 'asset-shim.js'), 'utf8');
    head += `<script id="tux-shim">window.__TUX_ASSETS__=${jsonForScript(table)};window.__TUX_SHIM_CONF__=${jsonForScript({ dirs: project.assetDirs, lite })};\n${scriptSafe(asciiJs(shim))}</script>`;
  }
  const build = { mode: mode + (lite ? '-lite' : ''), date: new Date().toISOString(), sourceSha256: project.source.sha256, exactSha256: exactSha, tool: toolVersion(toolDir) };
  const projInfo = projectInfo(project);
  if (harness) {
    const h = readRuntime(toolDir, 'harness.js', warn);
    // The harness runs before the config at the end of <body>: give it the project facts now.
    if (h) head += `<script id="tux-harness">window.__TUX__=window.__TUX__||{};window.__TUX__.project=${jsonForScript(projInfo)};\n${scriptSafe(h)}</script>`;
  }
  // The config and the overlay go in <head>, after the shim and the harness. Window capture
  // listeners run in registration order: a page that stops a key in its own capture listener
  // hides that key from an overlay that registers later.
  const flow = readJson(join(project.dir, 'flow.json'));
  const states = liveStates(project, flow);
  const comps = loadComponents(project, warn);
  const tokens = loadTokens(project, warn);
  const ovr = overrides ? loadOverrides(project, warn, comps ? comps.ids : []) : null;
  const config = {
    project: projInfo, ids: side.ids, provenance: side.provenance, build,
    grid: normalizeGrid(side.grid),
    states: states.list, stateDefaults: states.defaults,
    screens: screenTable(flow, golden === undefined ? join(project.dir, 'golden') : golden, warn),
  };
  const order = screenOrder(flow);
  if (order.length) config.screenOrder = order;
  if (ovr) config.overrides = ovr;
  // Edit mode inserts a clone of a component template (9.2) and offers the tokens (9.1).
  if (comps) config.components = comps.list;
  if (tokens) config.tokens = tokens;
  info.components = comps ? comps.list.length : null;
  info.tokens = tokens ? Object.values(tokens).reduce((n, l) => n + l.length, 0) : null;
  if (service && typeof service.base === 'string') config.service = { base: service.base };
  head += `<script id="tux-config">window.__TUX__ = ${jsonForScript(config)};</script>`;
  const bridge = readRuntime(toolDir, 'live-bridge.js', warn);
  if (bridge) head += `<script id="tux-live">${scriptSafe(bridge)}</script>`;
  // Empty list: no style element, so the page stays as without overrides (golden parity). The
  // text is one cascade layer: the live bridge keeps the element first, so the layer wins (records.ts).
  const css = ovr && ovr.records.length ? overridesCss(ovr.records, { idMaps: side.ids, stage: project.stage.selector }) : '';
  if (css) head += `<style id="tux-overrides">${css}</style>`;
  info.overrides = ovr ? ovr.records.length : null;
  if (overlay) {
    const o = readRuntime(toolDir, 'overlay.js', warn);
    if (o) head += `<script id="tux-overlay">${scriptSafe(o)}</script>`;
  }
  html = injectHead(html, head);
  info.build = build;
  return { html, info };
}

// Copy the asset folders, writing only what changed and removing stale files.
export function mirrorAssets(project, outDir) {
  const r = { copied: 0, removed: 0, files: 0, bytes: 0 };
  for (const d of project.assetDirs) {
    const from = join(project.dir, d), to = join(outDir, d);
    const have = new Set(listFiles(to));
    for (const rel of listFiles(from)) {
      const a = join(from, rel), b = join(to, rel);
      const sa = statSync(a);
      r.files++; r.bytes += sa.size;
      have.delete(rel);
      if (existsSync(b)) { const sb = statSync(b); if (sb.size === sa.size && sb.mtimeMs >= sa.mtimeMs) continue; }
      mkdirSync(dirname(b), { recursive: true }); copyFileSync(a, b); r.copied++;
    }
    for (const rel of have) { rmSync(join(to, rel)); r.removed++; }
  }
  return r;
}

const fmt = n => n >= 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`;

export async function run(args, ctx) {
  const f = args.flags;
  if (!f.project || f.project === true) return ctx.fail('missing --project <dir>');
  if (!f.out || f.out === true) return ctx.fail('missing --out <path>');
  let project;
  try { project = loadProject(resolve(ctx.cwd, f.project)); } catch (e) { return ctx.fail(e.message); }
  const mode = f.exact ? 'exact' : f.single ? 'single' : 'dev';
  if (f.lite && mode !== 'single') return ctx.fail('--lite needs --single');
  const warnings = [];
  const warn = m => { warnings.push(m); ctx.log(`  warning: ${m}`); };
  const out = resolve(ctx.cwd, f.out);
  let built;
  try {
    const golden = typeof f.golden === 'string' ? resolve(ctx.cwd, f.golden) : undefined;
    built = buildHtml(project, { mode, toolDir: ctx.toolDir, overlay: f.overlay !== false, overrides: f.overrides !== false, harness: !!f.harness, lite: !!f.lite, golden, warn });
  } catch (e) { return ctx.fail(e.message); }
  const buf = Buffer.from(built.html, 'latin1');
  let file = out;
  if (mode === 'dev' && !/\.html?$/i.test(out)) file = join(out, 'index.html');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, buf);
  const sha = sha256hex(buf);
  ctx.log(`build ${mode}${f.lite ? ' (lite)' : ''}: ${file}`);
  ctx.log(`  size ${buf.length} bytes (${fmt(buf.length)}), sha256 ${sha}`);
  const i = built.info;
  if (mode === 'exact') {
    ctx.log(`  source sha256 ${i.sourceSha256}`);
    ctx.log(i.sameAsSource ? '  identical to the source page' : '  DIFFERS from the source page (parts were edited, or the split is stale)');
    if (f.verify && !i.sameAsSource) return 1;
  } else if (mode === 'dev') {
    const m = mirrorAssets(project, dirname(file));
    ctx.log(`  assets: ${m.files} files, ${fmt(m.bytes)} (${m.copied} copied, ${m.removed} removed)`);
    ctx.log(`  total ${fmt(buf.length + m.bytes)}`);
  } else {
    const a = i.assets;
    ctx.log(`  inline: ${a.inlinedScripts.length} scripts, ${a.statics} static references; table: ${a.files} files (${fmt(a.bytes)} raw)${a.skippedStatic.length ? `, ${a.skippedStatic.length} static-only files not in the table` : ''}`);
    if (f.lite) ctx.log(`  lite: ${a.videos} videos (${fmt(a.videoBytes)}) replaced by a placeholder clip; a full single file is about ${fmt(buf.length + Math.ceil(a.videoBytes * 4 / 3))}`);
    else if (a.videos) ctx.log(`  videos: ${a.videos} (${fmt(a.videoBytes)}); a --lite build is about ${fmt(buf.length - Math.ceil(a.videoBytes * 4 / 3))}`);
  }
  if (mode !== 'exact') ctx.log(`  overrides: ${i.overrides === null ? 'left out (--no-overrides)' : i.overrides + ' record(s)'}; components: ${i.components === null ? 'none' : i.components}; tokens: ${i.tokens === null ? 'none' : i.tokens}`);
  ctx.result = { file, size: buf.length, sha256: sha, info: i, warnings };
  return 0;
}
