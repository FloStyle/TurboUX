// token.no-raw-value: static scan of the project styles and modules for raw values
// (hex colors, font sizes, inline style attributes). Today the sources have no token layer,
// so the rule is a ratchet: one finding per file and kind, with a count that must not grow.
// Limits: the scan is text based. A selector like "#fade" reads as a hex color; values built
// at run time (string concatenation) are not seen; custom property definitions are not counted.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { globToRegExp } from '../lib/asset-index.mjs';
import { loadTokens, scanValues, registryValues, listSourceFiles } from '../lib/tokens.mjs';

export const id = 'token.no-raw-value';
export const describe = 'No raw color, font size or inline style outside a token (count per file must not grow)';

const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/g;
const FONT_SIZE = /(?:font-size\s*:\s*|fontSize\s*[:=]\s*['"`]?)(\d+(?:\.\d+)?)(px|rem|em|pt|vw|vh)?/g;
const FONT_SHORT = /\bfont\s*:\s*(?:[a-z-]+\s+|\d{3}\s+)*?(\d+(?:\.\d+)?)px/g;
const STYLE_ATTR = /\bstyle\s*=\s*\\?["'`]/g;

// True when the match sits in a custom property definition ("--x: #fff"): that is a token, not a use.
function inTokenDefinition(text, at) {
  const from = Math.max(text.lastIndexOf(';', at), text.lastIndexOf('{', at), text.lastIndexOf('\n', at));
  return /^\s*--[\w-]+\s*:/.test(text.slice(from + 1, at));
}

export function scanText(text, allow = {}) {
  const colors = new Map(), sizes = new Map();
  const okColors = new Set((allow.colors || []).map(c => c.toLowerCase()));
  const okSizes = new Set((allow.fontSizes || []).map(String));
  const lineOf = i => text.slice(0, i).split('\n').length;
  const first = {};
  for (const m of text.matchAll(HEX)) {
    const v = m[0].toLowerCase();
    if (okColors.has(v) || inTokenDefinition(text, m.index)) continue;
    colors.set(v, (colors.get(v) || 0) + 1);
    first.hex ??= lineOf(m.index);
  }
  for (const re of [FONT_SIZE, FONT_SHORT]) for (const m of text.matchAll(re)) {
    const v = m[1] + (m[2] || 'px');
    if (okSizes.has(v) || inTokenDefinition(text, m.index)) continue;
    sizes.set(v, (sizes.get(v) || 0) + 1);
    first.fontSize ??= lineOf(m.index);
  }
  let styles = 0;
  for (const m of text.matchAll(STYLE_ATTR)) { styles++; first.style ??= lineOf(m.index); }
  return { colors, sizes, styles, first };
}

// With a token registry (tokens/tokens.json, live-contract.md 9.1): the allowed values are the registry
// values. One finding per file, group and value that is not in the registry: its key names the value,
// so a new raw value is a new key and fails the ratchet. Inline style attributes stay a count.
function checkRegistry(ctx, cfg, reg) {
  const folders = cfg.folders || ['styles', 'modules'];
  const exclude = (cfg.exclude || []).map(globToRegExp);
  const known = registryValues(reg);
  const sev = cfg.severity || 'warning';
  const findings = [];
  let files = 0, uses = 0, off = 0, styleUses = 0;
  for (const rel of listSourceFiles(ctx.projectDir, folders)) {
    if (exclude.some(re => re.test(rel))) continue;
    files++;
    const text = readFileSync(join(ctx.projectDir, rel), 'latin1');
    const per = new Map();
    for (const v of scanValues(text)) {
      uses++;
      if (v.def || known[v.group].has(v.value)) continue;
      const k = `${v.group}|${v.value}`;
      const p = per.get(k);
      if (p) p.count++; else per.set(k, { ...v, count: 1 });
    }
    for (const [k, v] of per) {
      off += v.count;
      findings.push({ severity: sev, file: rel, line: v.line, count: v.count, key: `${rel}|${k}`, message: `${v.group} value ${v.value} is not in the token registry (${v.count} use${v.count > 1 ? 's' : ''} in ${rel}, first at line ${v.line})` });
    }
    const r = scanText(text, {});
    if (r.styles) { styleUses += r.styles; findings.push({ severity: sev, file: rel, line: r.first.style, count: r.styles, key: `${rel}|style-attr`, message: `${r.styles} inline style attributes in ${rel}` }); }
  }
  ctx.stat('registryRevision', reg.revision ?? null);
  ctx.stat('files', files);
  ctx.stat('scannedUses', uses);
  ctx.stat('offRegistryUses', off);
  ctx.stat('inlineStyleAttrs', styleUses);
  ctx.note('mode: token registry (tokens/tokens.json)');
  return findings;
}

export function check(ctx) {
  const cfg = ctx.ruleData('tokens');
  if (!cfg) return ctx.notConfigured('no rules/tokens.json');
  const reg = loadTokens(ctx.projectDir);
  if (reg && reg.groups) return checkRegistry(ctx, cfg, reg);
  const folders = cfg.folders || ['styles', 'modules'];
  const exclude = (cfg.exclude || []).map(globToRegExp);
  const allColors = new Set(), allSizes = new Set(), inAll = new Set(), szAll = new Set();
  let hexUses = 0, sizeUses = 0, styleUses = 0, excludedFiles = 0;
  const findings = [];
  for (const folder of folders) {
    const dir = join(ctx.projectDir, folder);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).sort()) {
      const rel = `${folder}/${f}`;
      const r = scanText(readFileSync(join(dir, f), 'latin1'), cfg.allow || {});
      for (const v of r.colors.keys()) inAll.add(v);
      for (const v of r.sizes.keys()) szAll.add(v);
      if (exclude.some(re => re.test(rel))) { excludedFiles++; continue; }
      const nHex = [...r.colors.values()].reduce((a, b) => a + b, 0);
      const nSize = [...r.sizes.values()].reduce((a, b) => a + b, 0);
      for (const v of r.colors.keys()) allColors.add(v);
      for (const v of r.sizes.keys()) allSizes.add(v);
      hexUses += nHex; sizeUses += nSize; styleUses += r.styles;
      const sev = cfg.severity || 'warning';
      if (nHex) findings.push({ severity: sev, file: rel, line: r.first.hex, count: nHex, key: `${rel}|hex`, message: `${nHex} raw hex colors (${r.colors.size} distinct) in ${rel}` });
      if (nSize) findings.push({ severity: sev, file: rel, line: r.first.fontSize, count: nSize, key: `${rel}|font-size`, message: `${nSize} raw font sizes (${r.sizes.size} distinct: ${[...r.sizes.keys()].sort((a, b) => parseFloat(a) - parseFloat(b)).slice(0, 12).join(' ')}${r.sizes.size > 12 ? ' ...' : ''}) in ${rel}` });
      if (r.styles) findings.push({ severity: sev, file: rel, line: r.first.style, count: r.styles, key: `${rel}|style-attr`, message: `${r.styles} inline style attributes in ${rel}` });
    }
  }
  ctx.stat('distinctHexColors', allColors.size);
  ctx.stat('distinctFontSizes', allSizes.size);
  ctx.stat('hexUses', hexUses);
  ctx.stat('fontSizeUses', sizeUses);
  ctx.stat('inlineStyleAttrs', styleUses);
  ctx.stat('allFilesDistinctHexColors', inAll.size);
  ctx.stat('allFilesDistinctFontSizes', szAll.size);
  if (excludedFiles) ctx.note(`${excludedFiles} files excluded by rules/tokens.json (mockup tooling, not game UI)`);
  if (!(cfg.allow && ((cfg.allow.colors || []).length || (cfg.allow.fontSizes || []).length))) ctx.note('no allowed token values declared: every raw value counts');
  return findings;
}
