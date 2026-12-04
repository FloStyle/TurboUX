// Compare two golden sets: geometry must be equal (strict), pixels are counted.
// Pure functions here (no browser), so the tests can run them on small data.
import { existsSync, readFileSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { join, relative, resolve, dirname, basename } from 'node:path';
import { decodePng, encodePng } from './golden-png.mjs';

// Compare two geometry files. ignore = style or element keys left out (for
// example backgroundImage when one build inlines its assets).
export function compareGeometry(a, b, { ignore = [], maxDiffs = 25 } = {}) {
  const diffs = [];
  let count = 0;
  const add = d => { count++; if (diffs.length < maxDiffs) diffs.push(d); };
  if ((a.stateKey ?? null) !== (b.stateKey ?? null)) add({ kind: 'stateKey', a: a.stateKey, b: b.stateKey });
  const ea = a.elements || [], eb = b.elements || [];
  if (ea.length !== eb.length) add({ kind: 'count', a: ea.length, b: eb.length });
  const n = Math.min(ea.length, eb.length);
  const ign = new Set(ignore);
  for (let i = 0; i < n; i++) {
    const x = ea[i], y = eb[i];
    if (x.path !== y.path) { add({ kind: 'structure', index: i, a: x.path, b: y.path }); continue; }
    for (const k of ['tag', 'cls', 'text', 'src', 'ink']) {
      if (ign.has(k)) continue;
      if ((x[k] ?? null) !== (y[k] ?? null)) add({ kind: k, path: x.path, a: x[k], b: y[k] });
    }
    if (!ign.has('rect') && JSON.stringify(x.rect) !== JSON.stringify(y.rect)) add({ kind: 'rect', path: x.path, a: x.rect, b: y.rect });
    const sa = x.style || {}, sb = y.style || {};
    for (const k of new Set([...Object.keys(sa), ...Object.keys(sb)])) {
      if (ign.has(k)) continue;
      if ((sa[k] ?? null) !== (sb[k] ?? null)) add({ kind: 'style', prop: k, path: x.path, a: sa[k], b: sb[k] });
    }
  }
  return { equal: count === 0, count, diffs };
}

// Mask rects are in design pixels; the picture is in design pixels too.
function maskGrid(width, height, rects) {
  if (!rects || !rects.length) return null;
  const m = new Uint8Array(width * height);
  for (const r of rects) {
    const [x, y, w, h] = r.rect || r;
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(width, Math.ceil(x + w)), y1 = Math.min(height, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) m.fill(1, yy * width + x0, yy * width + x1);
  }
  return m;
}

// Count pixels where one channel differs by more than tolerance (0..255).
// Returns the diff picture too (red = different, blue = masked, grey = same).
export function comparePixels(A, B, { tolerance = 0, masks = [], diffImage = true } = {}) {
  if (A.width !== B.width || A.height !== B.height) {
    return { sizeMismatch: true, different: A.width * A.height, total: A.width * A.height, masked: 0, image: null };
  }
  const { width, height } = A;
  const m = maskGrid(width, height, masks);
  const out = diffImage ? Buffer.alloc(width * height * 4) : null;
  let different = 0, masked = 0, maxDelta = 0;
  const a = A.data, b = B.data;
  for (let i = 0, n = width * height; i < n; i++) {
    const o = i * 4;
    const d = Math.max(Math.abs(a[o] - b[o]), Math.abs(a[o + 1] - b[o + 1]), Math.abs(a[o + 2] - b[o + 2]), Math.abs(a[o + 3] - b[o + 3]));
    if (m && m[i]) {
      masked++;
      if (out) { out[o] = 40; out[o + 1] = 60; out[o + 2] = 160; out[o + 3] = 255; }
      continue;
    }
    if (d > maxDelta) maxDelta = d;
    if (d > tolerance) {
      different++;
      if (out) { out[o] = 255; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 255; }
    } else if (out) {
      const g = Math.round((a[o] * 0.299 + a[o + 1] * 0.587 + a[o + 2] * 0.114) * 0.35);
      out[o] = out[o + 1] = out[o + 2] = g; out[o + 3] = 255;
    }
  }
  return { different, masked, total: width * height, maxDelta, image: out ? { width, height, data: out } : null };
}

const readJson = f => JSON.parse(readFileSync(f, 'utf8'));
const urlOf = (from, to) => relative(from, to).split(/[\\/]/).map(encodeURIComponent).join('/');
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// The state list: from index.json when it exists, else from the *.geom.json files.
export function listStates(dir) {
  const idx = join(dir, 'index.json');
  if (existsSync(idx)) {
    const j = readJson(idx);
    return { index: j, states: (j.states || []).map(s => s.id) };
  }
  return { index: null, states: readdirSync(dir).filter(f => f.endsWith('.geom.json')).map(f => f.slice(0, -10)).sort() };
}

// Compare two golden folders. Returns { ok, results, summary } and writes the report when asked.
export function compareDirs(dirA, dirB, { tolerance = 0, maxPixels = 0, ignore = [], report, log = () => {} } = {}) {
  dirA = resolve(dirA); dirB = resolve(dirB);
  const la = listStates(dirA), lb = listStates(dirB);
  const ids = [...new Set([...la.states, ...lb.states])];
  const metaA = new Map((la.index?.states || []).map(s => [s.id, s]));
  const metaB = new Map((lb.index?.states || []).map(s => [s.id, s]));
  const reportDir = report ? resolve(dirname(report)) : null;
  const filesDir = report ? join(reportDir, basename(report).replace(/\.html?$/i, '') + '_files') : null;
  // Diff pictures of an earlier compare must not show up as failures of this one.
  if (report) rmSync(filesDir, { recursive: true, force: true });
  const results = [];
  for (const id of ids) {
    const r = { id, geometry: null, pixels: null, ok: true, notes: [] };
    const ga = join(dirA, id + '.geom.json'), gb = join(dirB, id + '.geom.json');
    if (!existsSync(ga) || !existsSync(gb)) {
      r.ok = false; r.notes.push(!existsSync(ga) ? 'missing in A' : 'missing in B');
      results.push(r); continue;
    }
    const A = readJson(ga), B = readJson(gb);
    r.geometry = compareGeometry(A, B, { ignore });
    if (!r.geometry.equal) r.ok = false;
    const pixelOn = A.pixel !== false && B.pixel !== false;
    const pa = join(dirA, id + '.png'), pb = join(dirB, id + '.png');
    if (pixelOn && existsSync(pa) && existsSync(pb)) {
      const masks = [...(A.masks || []), ...(B.masks || [])];
      const imgA = decodePng(readFileSync(pa)), imgB = decodePng(readFileSync(pb));
      // The project can set tolerance and maxPixels per state (states.json); the higher of flag and data wins.
      const tol = Math.max(tolerance, A.tolerance || 0, B.tolerance || 0);
      const maxPx = Math.max(maxPixels, A.maxPixels || 0, B.maxPixels || 0);
      const px = comparePixels(imgA, imgB, { tolerance: tol, masks, diffImage: !!report });
      r.pixels = { different: px.different, masked: px.masked, total: px.total, maxDelta: px.maxDelta, sizeMismatch: !!px.sizeMismatch, tolerance: tol, maxPixels: maxPx };
      if (px.different > maxPx) r.ok = false;
      if (report && px.different > maxPx && px.image) {
        mkdirSync(filesDir, { recursive: true });
        const f = join(filesDir, id + '.diff.png');
        writeFileSync(f, encodePng(px.image));
        r.diffFile = f;
      }
    } else if (!pixelOn) r.notes.push('geometry only (pixel: false)');
    else { r.ok = false; r.notes.push('picture missing'); }
    const ea = metaA.get(id)?.errors?.length || 0, eb = metaB.get(id)?.errors?.length || 0;
    if (ea || eb) r.notes.push(`page errors A=${ea} B=${eb}`);
    r.pa = pa; r.pb = pb;
    results.push(r);
    log(`${r.ok ? 'ok  ' : 'FAIL'} ${id}  geometry ${r.geometry.equal ? 'equal' : r.geometry.count + ' diff'}  pixels ${r.pixels ? r.pixels.different + (r.pixels.masked ? ' (masked ' + r.pixels.masked + ')' : '') : '-'}`);
  }
  const summary = {
    states: results.length,
    ok: results.filter(r => r.ok).length,
    failed: results.filter(r => !r.ok).length,
    geometryEqual: results.filter(r => r.geometry && r.geometry.equal).length,
    pixelEqual: results.filter(r => r.pixels && r.pixels.different === 0).length,
    pixelWithinTolerance: results.filter(r => r.pixels && r.pixels.different <= r.pixels.maxPixels).length,
    pixelCompared: results.filter(r => r.pixels).length,
    geometryOnly: results.filter(r => !r.pixels && r.geometry).length,
    masked: results.filter(r => r.pixels && r.pixels.masked > 0).length,
  };
  if (report) writeReport(report, { dirA, dirB, results, summary, tolerance, maxPixels, ignore });
  return { ok: summary.failed === 0, results, summary };
}

function writeReport(file, { dirA, dirB, results, summary, tolerance, maxPixels, ignore }) {
  const rd = resolve(dirname(file));
  mkdirSync(rd, { recursive: true });
  const rows = results.map(r => `<tr class="${r.ok ? 'ok' : 'bad'}"><td><a href="#${esc(r.id)}">${esc(r.id)}</a></td><td>${r.ok ? 'ok' : 'FAIL'}</td>
<td>${r.geometry ? (r.geometry.equal ? 'equal' : r.geometry.count + ' diff') : '-'}</td>
<td>${r.pixels ? r.pixels.different + (r.pixels.masked ? ` <small>(masked ${r.pixels.masked})</small>` : '') : '-'}</td><td>${esc(r.notes.join('; '))}</td></tr>`).join('\n');
  const fails = results.filter(r => !r.ok).map(r => {
    const img = (f, cap) => f && existsSync(f) ? `<figure><figcaption>${cap}</figcaption><a href="${urlOf(rd, f)}"><img src="${urlOf(rd, f)}" loading="lazy"></a></figure>` : '';
    const g = r.geometry && !r.geometry.equal ? `<details open><summary>Geometry: ${r.geometry.count} difference(s)${r.geometry.count > r.geometry.diffs.length ? ', first ' + r.geometry.diffs.length : ''}</summary><pre>${esc(r.geometry.diffs.map(d => JSON.stringify(d)).join('\n'))}</pre></details>` : '';
    return `<section id="${esc(r.id)}"><h2>${esc(r.id)}</h2><p>${esc(r.notes.join('; '))}${r.pixels ? ` pixels different: ${r.pixels.different} / ${r.pixels.total}, max channel delta ${r.pixels.maxDelta}` : ''}</p>${g}
<div class="imgs">${img(r.pa, 'A')}${img(r.pb, 'B')}${img(r.diffFile, 'diff (red = different, blue = masked)')}</div></section>`;
  }).join('\n');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Golden compare</title>
<style>:root{--bg:#fff;--fg:#1b1b1b;--dim:#666;--ok:#1a7f37;--bad:#c62828;--line:#ddd}
@media (prefers-color-scheme:dark){:root{--bg:#161616;--fg:#eee;--dim:#aaa;--ok:#5cc777;--bad:#ff6b6b;--line:#333}}
body{background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,sans-serif;margin:16px}table{border-collapse:collapse;width:100%;max-width:1100px}
td,th{border-bottom:1px solid var(--line);padding:4px 8px;text-align:left}tr.bad td:nth-child(2){color:var(--bad);font-weight:700}tr.ok td:nth-child(2){color:var(--ok)}
.imgs{display:flex;flex-wrap:wrap;gap:8px}figure{margin:0;flex:1 1 300px;max-width:640px}img{width:100%;border:1px solid var(--line)}pre{white-space:pre-wrap;font-size:12px;max-height:300px;overflow:auto}
small,.dim{color:var(--dim)}h2{margin-top:32px}</style></head><body>
<h1>Golden compare</h1><p class="dim">A: ${esc(dirA)}<br>B: ${esc(dirB)}<br>tolerance ${tolerance} per channel, max different pixels ${maxPixels}${ignore.length ? ', ignored keys: ' + esc(ignore.join(', ')) : ''}</p>
<p><b>${summary.failed === 0 ? 'PASS' : 'FAIL'}</b>: ${summary.ok} / ${summary.states} states ok. Geometry equal: ${summary.geometryEqual}. Pixels equal: ${summary.pixelEqual} / ${summary.pixelCompared} compared. Geometry only: ${summary.geometryOnly}. With masks: ${summary.masked}.</p>
<table><tr><th>State</th><th>Result</th><th>Geometry</th><th>Different pixels</th><th>Notes</th></tr>${rows}</table>${fails}</body></html>`;
  writeFileSync(file, html);
}
