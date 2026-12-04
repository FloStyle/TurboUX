// Element facts: provenance rules, measures in design pixels, grid lines and design tokens.

import { CFG, DESIGN_W, O, type ProvHit } from './ctx';
import { type StageBox, idInfo, matches, stageBox, type IdInfo } from './page';
import { parseProvenance, type ProvenanceConfig, type ProvRule, type Token } from '../config';
import { get, isObj } from '../guards';
import type { ElementFacts, Rect } from '../messages';

// ---------------------------------------------------------------- grid
export interface Grid { v: number[]; h: number[]; step: number }
function nums(v: unknown): number[] { return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)) : []; }
// Grid lines in design pixels. A raw rules/grid.json (columns + margin) gives the same lines as
// the lint rule grid.block-on-grid.
export function gridOf(g: unknown): Grid | null {
  if (!isObj(g)) return null;
  let v: number[] = [], h: number[] = [];
  const gv = get(g, 'v'), gh = get(g, 'h'), vert = get(g, 'vertical'), hor = get(g, 'horizontal');
  if (gv || gh) { v = nums(gv); h = nums(gh); }
  else if (vert || hor) {
    const design = nums(get(g, 'design'));
    const Wd = design.length ? design[0] || 0 : DESIGN_W;
    const vt = isObj(vert) ? vert : {};
    const n = (k: string): number => { const x = get(vt, k); return typeof x === 'number' && Number.isFinite(x) ? x : 0; };
    v = [0, Wd].concat(nums(get(vt, 'extra')));
    const columns = Math.min(n('columns'), 1000), margin = n('margin'), cw = n('columnWidth'), gutter = n('gutter');
    if (columns) { v.push(margin, Wd - margin); for (let i = 0; i < columns; i++) { const x = margin + i * (cw + gutter); v.push(x, x + cw); } }
    h = nums(isObj(hor) ? get(hor, 'lines') : null);
  }
  const uniq = (a: number[]): number[] => a.filter((x, i) => a.indexOf(x) === i).sort((p, q) => p - q).slice(0, 2000);
  v = uniq(v); h = uniq(h);
  if (!v.length && !h.length) return null;
  const step = get(g, 'step'), unit = get(g, 'unit');
  return { v, h, step: typeof step === 'number' && step > 0 ? step : typeof unit === 'number' && unit > 0 ? unit : 8 };
}
export const GRID: Grid | null = gridOf(CFG.grid) || gridOf(CFG.project.grid);

// ---------------------------------------------------------------- provenance
function globRe(g: string): RegExp {
  const s = String(g).replace(/^\.?\//, '');
  let re = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === '*' && s.charAt(i + 1) === '*') { re += '.*'; i++; if (s.charAt(i + 1) === '/') i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('(^|/)' + re + '$', 'i');
}
let ASSET_RULES: { rule: ProvRule; re: RegExp }[] = [];
let EL_RULES: ProvRule[] = [];
export function setProvenance(doc: ProvenanceConfig): void {
  ASSET_RULES = doc.assets.map(r => ({ rule: r, re: globRe(r.match || '') }));
  EL_RULES = doc.elements;
  O.scan = null;
}
export function setProvenanceFrom(raw: unknown): void { setProvenance(parseProvenance(raw)); }
setProvenance(CFG.provenance);

const docDir = location.pathname.replace(/[^/]*$/, '');
export function normUrl(u: string | null | undefined): string {
  if (!u) return '';
  if (/^(data|blob):/i.test(u)) {
    // Single-file build: the asset shim knows the project path behind each blob: URL.
    const shim = window.__TUX_SHIM__;
    const orig = shim && typeof shim.original === 'function' ? shim.original(u) : u;
    if (typeof orig === 'string' && orig && orig !== u) return orig;
    return Object.prototype.hasOwnProperty.call(CFG.assetMap, u) ? CFG.assetMap[u] || '' : '';
  }
  try {
    const p = decodeURIComponent(new URL(u, location.href).pathname);
    return p.indexOf(docDir) === 0 ? p.slice(docDir.length) : p.replace(/^\//, '');
  } catch { return u; }
}
function assetUrls(el: Element, cs?: CSSStyleDeclaration): string[] {
  const out: (string | null)[] = [];
  const t = el.getAttribute('data-tux-src');
  if (t) out.push(t);
  const tag = el.localName;
  if (tag === 'img') out.push(el.getAttribute('src'));
  if (tag === 'image' || tag === 'use') out.push(el.getAttribute('href') || el.getAttribute('xlink:href'));
  if (tag === 'video' || tag === 'source') out.push(el.getAttribute('src'), el.getAttribute('poster'));
  const bi = (cs || getComputedStyle(el)).backgroundImage;
  if (bi && bi !== 'none') {
    const re = /url\((['"]?)(.*?)\1\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(bi))) out.push(m[2] || null);
  }
  return out.map(normUrl).filter(Boolean);
}
export function provOf(el: Element, cs?: CSSStyleDeclaration): ProvHit | null {
  for (const r of EL_RULES) if (matches(el, r.selector)) return { value: r.provenance, rule: r, kind: 'element' };
  if (!ASSET_RULES.length) return null;
  for (const u of assetUrls(el, cs))
    for (const a of ASSET_RULES) if (a.re.test(u)) return { value: a.rule.provenance, rule: a.rule, kind: 'asset', url: u };
  return null;
}
// A path inside an inline <svg> takes the provenance of its <svg>.
export function provFor(el: Element): ProvHit | null {
  const p = provOf(el);
  if (p) return p;
  const svg = el.localName !== 'svg' && typeof el.closest === 'function' ? el.closest('svg') : null;
  return svg ? provOf(svg) : null;
}

// ---------------------------------------------------------------- measures
export function r2(v: number): number { return Math.round(v * 100) / 100; }
export function designRect(el: Element, sb: StageBox): Rect {
  const r = el.getBoundingClientRect();
  return [r2((r.left - sb.left) / sb.k), r2((r.top - sb.top) / sb.k), r2(r.width / sb.k), r2(r.height / sb.k)];
}
function nearest(lines: number[], v: number): number | null {
  let best: number | null = null;
  for (const l of lines) if (best === null || Math.abs(l - v) < Math.abs(best - v)) best = l;
  return best;
}
function gridText(rc: Rect): string {
  if (!GRID) return '';
  const one = (name: string, lines: number[], v: number): string => {
    const n = nearest(lines, v); if (n === null) return name + ' -';
    const d = r2(v - n);
    return name + ' ' + (d === 0 ? 'on ' + n : (d > 0 ? '+' : '') + d + ' (' + n + ')');
  };
  return [one('L', GRID.v, rc[0]), one('R', GRID.v, rc[0] + rc[2]), one('T', GRID.h, rc[1]), one('B', GRID.h, rc[1] + rc[3])].join('  ');
}
function bgText(cs: CSSStyleDeclaration): string {
  const bi = cs.backgroundImage;
  const parts: string[] = [];
  if (bi && bi !== 'none') {
    const m = /url\((['"]?)(.*?)\1\)/.exec(bi);
    if (m) {
      const u = m[2] || '';
      parts.push('image: ' + (/^data:/i.test(u) ? 'embedded ' + (u.slice(5, u.indexOf(';')) || 'data') : (normUrl(u) || u)));
    }
    if (/gradient\(/.test(bi)) parts.push('gradient');
  }
  if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') parts.push(cs.backgroundColor);
  return parts.join(' + ') || 'none';
}
export interface Described { info: IdInfo; rect: Rect; grid: string; font: string; color: string; background: string; radius: string; opacity: string; tag: string; text: string; prov: ProvHit | null }
export function describe(el: Element): Described | null {
  const sb = stageBox(); if (!sb) return null;
  const cs = getComputedStyle(el);
  const info = idInfo(el);
  const rc = designRect(el, sb);
  const font = (cs.fontFamily || '').split(',')[0]?.replace(/["']/g, '').trim() || '';
  return {
    info, rect: rc, grid: gridText(rc),
    font: font + ' ' + cs.fontSize + ' ' + cs.fontWeight + (cs.fontStyle !== 'normal' ? ' ' + cs.fontStyle : ''),
    color: cs.color, background: bgText(cs), radius: cs.borderRadius, opacity: cs.opacity,
    tag: el.localName, text: el.childElementCount ? '' : (el.textContent || '').trim().slice(0, 60),
    prov: provFor(el),
  };
}

// ---------------------------------------------------------------- tokens (live-contract.md 9.1)
// CFG.tokens: { color, fontSize, radius, fontFamily: [{ name, value }] }, most used first. A value
// is compared in its computed form (a probe element of the overlay computes it), so "#fff" and
// "rgb(255, 255, 255)" name the same token.
export const TOKENS = CFG.tokens;
export type TokenGroupName = 'color' | 'fontSize' | 'radius';
export const TOKEN_PROP: { readonly [p: string]: TokenGroupName } = { color: 'color', 'background-color': 'color', 'font-size': 'fontSize', 'border-radius': 'radius' };
const GROUP_CSS = { color: 'color', fontSize: 'font-size', radius: 'border-radius' } as const;
let probe: HTMLElement | null = null;
/** The root that holds the probe element (the overlay shadow root). */
export const probeHost: { root: Node | null } = { root: null };
function normValue(group: TokenGroupName, v: string): string | null {
  if (!probe) { probe = document.createElement('i'); probe.style.display = 'none'; (probeHost.root || document.documentElement).appendChild(probe); }
  const p = GROUP_CSS[group];
  probe.style.removeProperty(p); probe.style.setProperty(p, String(v));
  return probe.style.getPropertyValue(p) ? getComputedStyle(probe).getPropertyValue(p) : null;
}
let tokIdx: { [g in TokenGroupName]: Map<string, string> } | null = null;
function tokenIndex(): typeof tokIdx {
  if (tokIdx || !TOKENS) return tokIdx;
  const idx = { color: new Map<string, string>(), fontSize: new Map<string, string>(), radius: new Map<string, string>() };
  for (const g of ['color', 'fontSize', 'radius'] as const) for (const t of TOKENS[g]) { const k = normValue(g, t.value); if (k && !idx[g].has(k)) idx[g].set(k, t.name); }
  tokIdx = idx;
  return tokIdx;
}
/** The token name of a value in a group, or null. */
export function tokenOf(group: string, value: unknown): string | null {
  if (group !== 'color' && group !== 'fontSize' && group !== 'radius') return null;
  const idx = tokenIndex(); if (!idx || value === undefined || value === null || value === '') return null;
  const k = normValue(group, String(value));
  return k ? idx[group].get(k) || null : null;
}
function familyToken(ff: string): string | null {
  const first = (s: string): string => (String(s || '').split(',')[0] || '').replace(/["']/g, '').trim().toLowerCase();
  const f = first(ff);
  const l: Token[] = TOKENS ? TOKENS.fontFamily : [];
  for (const t of l) if (first(t.value) === f) return t.name;
  return null;
}
/** The token name of each style value of an element, or null without a token registry. */
export function elementTokens(cs: CSSStyleDeclaration): ElementFacts['tokens'] {
  if (!TOKENS) return null;
  const bg = !!cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent';
  return { color: tokenOf('color', cs.color), background: bg ? tokenOf('color', cs.backgroundColor) : null, fontSize: tokenOf('fontSize', cs.fontSize),
    radius: tokenOf('radius', cs.borderRadius), fontFamily: familyToken(cs.fontFamily) };
}
