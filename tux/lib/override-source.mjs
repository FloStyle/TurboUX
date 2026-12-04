// Override to source (live-contract.md 9.3): source hints for a record, and the two builds that
// `tux overrides verify` compares (A = the page with the chosen records, B = the page as the sources give it).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listSourceFiles } from './tokens.mjs';
import { findIdEntry, cssText, selectorFor, validateOverrides, wrapLayer } from './overrides.mjs';
import { loadSideData } from './project.mjs';

// Class names and attribute values that a selector names: ".a.b[data-x=\"y\"]" -> { classes: [a, b], attrs: [y] }.
export function selectorNeedles(sel) {
  const classes = [...String(sel || '').matchAll(/\.([A-Za-z_][A-Za-z0-9_-]*)/g)].map(m => m[1]);
  const attrs = [...String(sel || '').matchAll(/\[[^\]=]+=\s*["']?([^"'\]]+)["']?\]/g)].map(m => m[1]);
  const ids = [...String(sel || '').matchAll(/#([A-Za-z_][A-Za-z0-9_-]*)/g)].map(m => m[1]);
  return { classes: [...new Set(classes)], attrs: [...new Set(attrs)], ids: [...new Set(ids)] };
}

// The golden element of a record target in one geometry (by element ID and instance, or by path).
export function targetElement(geom, target, stage) {
  if (!geom || !target) return null;
  const els = geom.elements || [];
  if (target.path) {
    const p = String(target.path).replace(new RegExp('^\\s*' + String(stage || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*>\\s*'), '').replace(/\s*>\s*/g, '>');
    const hit = els.find(e => e.path === p);
    if (hit) return hit;
  }
  if (target.id) {
    const list = els.filter(e => e.id === target.id);
    return list[(target.index || 1) - 1] || list[0] || null;
  }
  return null;
}

// Files and lines of the project sources that hold the classes or the text of the target.
// needles: [{ kind: 'class'|'attr'|'id'|'text', value }]. Returns [{ kind, value, hits: [{ file, line, text }] }].
export function sourceHints(projectDir, needles, { folders = ['styles', 'modules'], maxHits = 6 } = {}) {
  const files = listSourceFiles(projectDir, folders).filter(f => /\.(css|js|mjs)$/.test(f));
  const texts = files.map(f => ({ f, lines: readFileSync(join(projectDir, f), 'latin1').split('\n') }));
  const out = [];
  for (const n of needles) {
    if (!n.value || String(n.value).length < 2) continue;
    const esc = String(n.value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = n.kind === 'class' ? new RegExp(`(?:\\.${esc}(?![A-Za-z0-9_-])|["'\` ]${esc}(?=["'\` ]))`) : new RegExp(esc);
    const hits = [];
    let total = 0;
    for (const { f, lines } of texts) for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      total++;
      if (hits.length < maxHits) {
        const m = re.exec(lines[i]);
        const from = Math.max(0, m.index - 50);
        hits.push({ file: f, line: i + 1, text: lines[i].slice(from, from + 140).replace(/[^\x20-\x7e]/g, '?') });
      }
    }
    out.push({ kind: n.kind, value: n.value, total, hits });
  }
  return out;
}

// Needles of one record: the classes and attribute values of its map selector, the classes of the
// golden element, and its text (old text for a text record).
export function recordNeedles(rec, { idMaps = [], geom = null, stage = 'body' } = {}) {
  const needles = [];
  const add = (kind, value) => { if (value && !needles.some(n => n.kind === kind && n.value === value)) needles.push({ kind, value }); };
  const entry = rec.target && rec.target.id ? findIdEntry(idMaps, rec.target.id) : null;
  const sn = selectorNeedles(entry ? entry.selector : rec.target && rec.target.path);
  for (const c of sn.classes) add('class', c);
  for (const a of sn.attrs) add('attr', a);
  const el = targetElement(geom, rec.target, stage);
  if (el) {
    for (const c of String(el.cls || '').split(/\s+/).filter(Boolean)) add('class', c);
    if (el.text && el.text.trim().length >= 3) add('text', el.text.trim().slice(0, 60));
  }
  return { needles, element: el, selector: entry ? entry.selector : null };
}

// Human summary of the change of a record.
export function changeText(rec) {
  const parts = [];
  if (rec.op === 'insert') parts.push(`insert ${rec.component} at index ${rec.index ?? '-'}`);
  for (const [k, v] of Object.entries(rec.css || {})) parts.push(`${k}: ${v}`);
  if (rec.text !== undefined) parts.push(typeof rec.text === 'string' ? `text: "${rec.text.slice(0, 60)}"` : `text: ${JSON.stringify(rec.text).slice(0, 80)}`);
  return parts.join('; ') || '-';
}

const jsonForScript = v => JSON.stringify(v).replace(/[^\x20-\x3b\x3d-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

// Build A from a build made with --no-overrides: put the chosen records in the config (the live bridge
// applies their text and keeps the state key attribute) and their CSS in one style element.
// Only these records: other pending records of the project must not change A.
export function withRecords(html, project, records) {
  const side = loadSideData(project);
  const doc = validateOverrides({ version: 1, revision: 0, records }).doc;
  const m = /<script id="tux-config">window\.__TUX__ = ([\s\S]*?);<\/script>/.exec(html);
  if (!m) throw new Error('the build has no tux-config script: cannot add the records');
  const cfg = JSON.parse(m[1]);
  cfg.overrides = doc;
  const css = cssText(doc.records, { idMaps: side.ids, stage: project.stage.selector });
  const tag = `<script id="tux-config">window.__TUX__ = ${jsonForScript(cfg)};</script>` + (css ? `<style id="tux-overrides">${wrapLayer(css)}</style>` : '');
  return { html: html.slice(0, m.index) + tag + html.slice(m.index + m[0].length), css, records: doc.records.length };
}

export { selectorFor };
