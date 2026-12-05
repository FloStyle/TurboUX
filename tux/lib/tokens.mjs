// Token registry (live-contract.md 9.1). The registry is DERIVED from the project sources: it never
// rewrites them. One scanner serves the extract command, the lint rule and the intake check, so a
// value that the extract saw is always a known value for the lint.
// Limits: the scan is text based. Values built at run time (string concatenation) are not seen.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export const GROUPS = ['color', 'fontSize', 'radius', 'fontFamily'];
export const TOKENS_FILE = 'tokens/tokens.json';

const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/g;
const FUNC = /\b(?:rgba?|hsla?)\(\s*-?[0-9.]+%?(?:\s*[,\s/]\s*-?[0-9.]+(?:%|deg)?){2,3}\s*\)/gi;
const FONT_SIZE = /(?:font-size\s*:\s*|fontSize\s*[:=]\s*['"`]?)(\d+(?:\.\d+)?)(px|rem|em|pt|vw|vh)?/g;
const FONT_SHORT = /\bfont\s*:\s*(?:[a-z-]+\s+|\d{3}\s+)*?(\d+(?:\.\d+)?)px/g;
const RADIUS = /(?:border-radius\s*:\s*|borderRadius\s*[:=]\s*['"`]?)([^;}\n'"`!]+)/g;
const FAMILY = /(?:font-family\s*:\s*|fontFamily\s*[:=]\s*['"`]?)([^;}\n]+)/g;

// True when the match sits in a custom property definition ("--x: #fff"): that is a token, not a use.
export function inTokenDefinition(text, at) {
  const from = Math.max(text.lastIndexOf(';', at), text.lastIndexOf('{', at), text.lastIndexOf('\n', at));
  return /^\s*--[\w-]+\s*:/.test(text.slice(from + 1, at));
}

// ------------------------------------------------------------------ normalization
export function normColor(v) { return String(v).trim().toLowerCase().replace(/\s+/g, '').replace(/(^|[,(/])0\./g, '$1.'); }
export function normSize(num, unit) { return String(Number(num)) + (unit || 'px'); }
export function normRadius(v) {
  const s = String(v).trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s || /var\(|calc\(|inherit|initial|unset|\$\{/.test(s)) return null;
  if (!/^(?:-?[0-9.]+(?:px|%|em|rem)?)(?: -?[0-9.]+(?:px|%|em|rem)?){0,3}$/.test(s)) return null;
  return s.split(' ').map(p => (/^0(?:px|%|em|rem)?$/.test(p) ? '0' : /[a-z%]$/.test(p) ? String(Number(p.replace(/[a-z%]+$/, ''))) + p.replace(/^[-0-9.]+/, '') : String(Number(p)) + 'px')).join(' ');
}
// "'Noto Sans', sans-serif" -> "Noto Sans, sans-serif". Stops at the first part that is not a plain
// family name, because in a JS string the CSS text runs into the code around it.
export function normFamily(v) {
  const out = [];
  for (const part of String(v).split(',')) {
    const p = part.trim().replace(/^['"`]+|['"`]+$/g, '').trim();
    if (!/^[A-Za-z][A-Za-z0-9 _-]*$/.test(p)) break;
    out.push(p);
  }
  if (!out.length || /^(inherit|initial|unset|var)$/i.test(out[0])) return null;
  return out.join(', ');
}

// ------------------------------------------------------------------ color math
export function parseColor(v) {
  const s = normColor(v);
  let m = /^#([0-9a-f]+)$/.exec(s);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = h.split('').map(c => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)).concat(h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1);
  }
  m = /^(rgba?|hsla?)\((.*)\)$/.exec(s);
  if (!m) return null;
  const nums = m[2].split(/[,/]/).filter(Boolean).map(x => ({ v: parseFloat(x), pct: x.endsWith('%') }));
  if (nums.length < 3 || nums.some(n => Number.isNaN(n.v))) return null;
  const a = nums[3] ? (nums[3].pct ? nums[3].v / 100 : nums[3].v) : 1;
  if (m[1].startsWith('rgb')) return [0, 1, 2].map(i => Math.round(nums[i].pct ? nums[i].v * 2.55 : nums[i].v)).concat(a);
  const h = ((nums[0].v % 360) + 360) % 360 / 360, sl = nums[1].v / 100, l = nums[2].v / 100;
  const q = l < 0.5 ? l * (1 + sl) : l + sl - l * sl, p = 2 * l - q;
  const f = t => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map(x => Math.round(x * 255)).concat(a);
}
// Same text as the browser gives in getComputedStyle, so a source value can be found in a geometry file.
export function computedColor(v) {
  const c = parseColor(v);
  if (!c) return null;
  const a = Math.round(c[3] * 1000) / 1000;
  return a === 1 ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;
}
export function colorFamily(v) {
  const c = parseColor(v);
  if (!c) return 'other';
  const [r, g, b] = c.slice(0, 3).map(x => x / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (sat < 0.15 || d < 0.06) return l > 0.92 ? 'white' : l < 0.08 ? 'black' : 'gray';
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return h < 15 || h >= 345 ? 'red' : h < 45 ? 'orange' : h < 70 ? 'yellow' : h < 165 ? 'green' : h < 195 ? 'cyan' : h < 255 ? 'blue' : h < 290 ? 'purple' : 'pink';
}

// ------------------------------------------------------------------ scan
// -> [{ group, value, line, def }] for one source text. def = the value is a custom property definition.
export function scanValues(text) {
  const out = [];
  let lineStarts = null;
  const lineOf = i => {
    if (!lineStarts) { lineStarts = [0]; for (let k = 0; k < text.length; k++) if (text.charCodeAt(k) === 10) lineStarts.push(k + 1); }
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= i) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
  const push = (group, value, at) => { if (value) out.push({ group, value, line: lineOf(at), def: inTokenDefinition(text, at) }); };
  for (const m of text.matchAll(HEX)) push('color', normColor(m[0]), m.index);
  for (const m of text.matchAll(FUNC)) push('color', normColor(m[0]), m.index);
  const sizeAt = new Set();
  for (const re of [FONT_SIZE, FONT_SHORT]) for (const m of text.matchAll(re)) {
    if (sizeAt.has(m.index)) continue;
    sizeAt.add(m.index);
    push('fontSize', normSize(m[1], m[2]), m.index);
  }
  for (const m of text.matchAll(RADIUS)) push('radius', normRadius(m[1]), m.index);
  for (const m of text.matchAll(FAMILY)) push('fontFamily', normFamily(m[1]), m.index);
  return out;
}

export function listSourceFiles(projectDir, folders = ['styles', 'modules']) {
  const out = [];
  const walk = (d) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(css|js|mjs|html?)$/i.test(n)) out.push(relative(projectDir, p).split('\\').join('/'));
    }
  };
  for (const f of folders) { const d = join(projectDir, f); if (existsSync(d)) walk(d); }
  return out;
}

// ------------------------------------------------------------------ registry
function nameFor(group, value, taken) {
  let base;
  if (group === 'color') {
    const fam = colorFamily(value);
    for (let n = 1; ; n++) { base = `color.${fam}.${n}`; if (!taken.has(base)) return base; }
  }
  const slug = String(value).toLowerCase().replace(/px/g, '').replace(/%/g, 'pct').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'x';
  base = `${group === 'fontSize' ? 'size' : group === 'radius' ? 'radius' : 'font'}.${slug}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}_${n}`)) return `${base}_${n}`;
}

// State counts from a golden folder: computed style values per state.
function goldenValues(golden) {
  const per = { color: new Map(), fontSize: new Map(), radius: new Map(), fontFamily: new Map() };
  if (!golden) return per;
  const add = (g, v, sid) => { if (!v) return; let s = per[g].get(v); if (!s) per[g].set(v, s = new Set()); s.add(sid); };
  for (const sid of golden.ids) {
    for (const e of golden.geom(sid).elements || []) {
      if (!e.rect || !e.style) continue;
      add('color', e.style.color, sid); add('color', e.style.backgroundColor, sid);
      add('fontSize', e.style.fontSize, sid);
      add('radius', normRadius(e.style.borderRadius), sid);
      add('fontFamily', normFamily(e.style.fontFamily || ''), sid);
    }
  }
  return per;
}

// Pairs of almost equal values in one group (merge candidates, report only).
export function nearPairs(groups) {
  const out = [];
  const colors = groups.color.map(t => ({ t, c: parseColor(t.value) })).filter(x => x.c);
  for (let i = 0; i < colors.length; i++) for (let j = i + 1; j < colors.length; j++) {
    const a = colors[i].c, b = colors[j].c;
    const d = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]), Math.round(Math.abs(a[3] - b[3]) * 255));
    if (d > 0 && d <= 4) out.push({ group: 'color', a: colors[i].t.name, b: colors[j].t.name, distance: d });
  }
  for (const g of ['fontSize', 'radius']) {
    const list = groups[g].map(t => ({ t, m: /^(-?[0-9.]+)([a-z%]*)$/.exec(t.value) })).filter(x => x.m);
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i].m, b = list[j].m;
      if ((a[2] || 'px') !== (b[2] || 'px')) continue;
      const d = Math.round(Math.abs(Number(a[1]) - Number(b[1])) * 100) / 100;
      if (d > 0 && d <= 0.5) out.push({ group: g, a: list[i].t.name, b: list[j].t.name, distance: d });
    }
  }
  return out;
}

// Build the registry. prev = the registry on disk (names are kept by value). exclude = regexps on
// project-relative paths (mockup tooling that is not game UI).
export function extractTokens({ projectDir, folders = ['styles', 'modules'], exclude = [], prev = null, golden = null }) {
  const found = {};
  for (const g of GROUPS) found[g] = new Map();
  const files = listSourceFiles(projectDir, folders).filter(f => !exclude.some(re => re.test(f)));
  for (const rel of files) {
    const text = readFileSync(join(projectDir, rel), 'latin1');
    for (const v of scanValues(text)) {
      let r = found[v.group].get(v.value);
      if (!r) found[v.group].set(v.value, r = { uses: 0, files: new Set() });
      r.uses++; r.files.add(rel);
    }
  }
  const gv = goldenValues(golden);
  const prevByValue = {};
  const taken = new Set();
  for (const g of GROUPS) {
    prevByValue[g] = new Map();
    for (const t of (prev && prev.groups && prev.groups[g]) || []) if (t && t.value && t.name) { prevByValue[g].set(t.value, t); taken.add(t.name); }
  }
  const groups = {};
  const stats = {};
  for (const g of GROUPS) {
    // Most used first, so the first generated numbers go to the main values.
    const entries = [...found[g]].sort((a, b) => b[1].uses - a[1].uses || (a[0] < b[0] ? -1 : 1));
    const list = [];
    let kept = 0, added = 0;
    for (const [value, r] of entries) {
      const old = prevByValue[g].get(value);
      let name;
      if (old) { name = old.name; kept++; } else { name = nameFor(g, value, taken); taken.add(name); added++; }
      const key = g === 'color' ? computedColor(value) : g === 'radius' ? value : value;
      const states = gv[g].get(key);
      const t = { name, value, uses: r.uses, files: [...r.files].sort(), states: states ? states.size : 0 };
      if (old && old.note) t.note = old.note;
      list.push(t);
    }
    list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    groups[g] = list;
    stats[g] = { values: list.length, kept, added, dropped: [...prevByValue[g].keys()].filter(v => !found[g].has(v)).length };
  }
  return { groups, near: nearPairs(groups), stats, files: files.length };
}

export function loadTokens(projectDir) {
  const f = join(projectDir, TOKENS_FILE);
  if (!existsSync(f)) return null;
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; }
}

// value sets per group, for the lint rule and the intake check.
export function registryValues(reg) {
  const out = {};
  for (const g of GROUPS) out[g] = new Set(((reg && reg.groups && reg.groups[g]) || []).map(t => t.value));
  return out;
}

// value -> token name for one group (contract and pack name the token of each style value).
export function tokenNameIndex(reg) {
  const out = {};
  for (const g of GROUPS) {
    out[g] = new Map();
    for (const t of (reg && reg.groups && reg.groups[g]) || []) {
      out[g].set(t.value, t.name);
      if (g === 'color') { const c = computedColor(t.value); if (c && !out[g].has(c)) out[g].set(c, t.name); }
    }
  }
  return out;
}
