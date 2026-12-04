// One-shot kit (live-contract.md 9.9): ONE offline HTML file for a person who prototypes with an LLM.
// It holds the stage with its fit code, the grid overlay, the tokens as CSS variables, the fonts, the
// component templates with their CSS, an empty example screen and a RULES FOR THE MODEL block.
// Every fact comes from the project folder; the file makes no network request.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { restoreEmbedded, MIME_BY_EXT, FILE_MIME } from './legacy-html.mjs';
import { loadTokens, GROUPS } from './tokens.mjs';
import { loadComponents, cssRulesFor, sanitizeHtml } from './components.mjs';
import { normalizeGrid } from '../commands/build.mjs';

export const INLINE_MAX = 64 * 1024;
// 1 x 1 transparent GIF: stands in for an asset that is too large to inline.
export const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const readJson = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// ASCII only: the kit is written byte for byte and read by any tool.
export const ascii = s => String(s).replace(/[^\x00-\x7f]/g, c => '&#' + c.charCodeAt(0) + ';');
export const cssVarName = name => '--' + String(name).replace(/[^A-Za-z0-9_-]+/g, '-');

function readEmbedded(dir) { return name => readFileSync(join(dir, 'embedded', name)); }

// Asset reference of a project file -> data URI (small files) or the placeholder (large or missing).
function assetResolver(project, stats) {
  const cache = new Map();
  return ref => {
    let p = ref.trim().replace(/^\.\//, '').replace(/[?#].*$/, '');
    try { p = decodeURI(p); } catch { /* keep */ }
    if (/^(data:|blob:|#)/i.test(p)) return null;
    if (/^[a-z]+:/i.test(p) || p.startsWith('//')) { stats.external++; return PLACEHOLDER; }
    if (cache.has(p)) return cache.get(p);
    const top = p.split('/')[0];
    const abs = join(project.dir, p);
    let out = PLACEHOLDER;
    if ((project.assetDirs || []).includes(top) && !p.includes('..') && existsSync(abs)) {
      const buf = readFileSync(abs);
      if (buf.length <= INLINE_MAX) { out = `data:${FILE_MIME[extname(p).slice(1).toLowerCase()] || 'application/octet-stream'};base64,${buf.toString('base64')}`; stats.inlined++; stats.inlinedBytes += buf.length; }
      else stats.placeholders++;
    } else stats.missing++;
    cache.set(p, out);
    return out;
  };
}

// Rewrite url(...) and src/href/poster attributes that point to project files.
export function rewriteAssets(text, resolve) {
  return String(text)
    .replace(/url\(\s*(&quot;|["']?)([^"')&\s]+)\1\s*\)/g, (all, q, ref) => { const d = resolve(ref); return d ? `url(${q}${d}${q})` : all; })
    .replace(/(\s(?:src|href|poster)\s*=\s*)(["'])([^"']*)\2/gi, (all, pre, q, ref) => { const d = resolve(ref); return d ? `${pre}${q}${d}${q}` : all; });
}

// @font-face blocks of the styles with their files inlined. An italic face is left out when the same
// family has a normal face, unless allFonts: italics double the size for little use in a sketch.
export function fontFaces(project, styles, { allFonts = false } = {}) {
  const faces = [];
  for (const { text } of styles) for (const m of text.matchAll(/@font-face\s*\{[^}]*\}/g)) {
    const body = m[0];
    const fam = (/font-family\s*:\s*['"]?([^;'"]+)/.exec(body) || [])[1] || '';
    faces.push({ body, fam: fam.trim(), italic: /font-style\s*:\s*italic/.test(body) });
  }
  const normal = new Set(faces.filter(f => !f.italic).map(f => f.fam));
  const keep = faces.filter(f => allFonts || !f.italic || !normal.has(f.fam));
  let bytes = 0;
  const css = keep.map(f => restoreEmbedded(f.body, readEmbedded(project.dir)).replace(/url\(\s*(["']?)([^"')\s]+)\1\s*\)/g, (all, q, ref) => {
    if (/^data:/i.test(ref)) { bytes += Math.floor(ref.length * 3 / 4); return all; }
    const p = ref.replace(/^\.\//, '');
    const abs = join(project.dir, p);
    if (!(project.assetDirs || []).includes(p.split('/')[0]) || p.includes('..') || !existsSync(abs)) return 'url(data:,)';
    const buf = readFileSync(abs);
    bytes += buf.length;
    return `url(data:${MIME_BY_EXT[extname(p).slice(1).toLowerCase()] || 'font/ttf'};base64,${buf.toString('base64')})`;
  }));
  return { css: css.join('\n'), faces: keep.length, skipped: faces.length - keep.length, families: [...new Set(keep.map(f => f.fam))], bytes };
}

function readStyles(project) {
  const dir = join(project.dir, 'styles');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(n => n.endsWith('.css')).sort().map(n => ({ file: `styles/${n}`, text: readFileSync(join(dir, n), 'latin1') }));
}

function classesOf(html) {
  const out = new Set();
  for (const m of html.matchAll(/\sclass\s*=\s*"([^"]*)"/g)) for (const c of m[1].split(/\s+/)) if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(c)) out.add(c);
  return [...out];
}

// Text of the RULES FOR THE MODEL block (plain text, goes inside an HTML comment).
export function rulesText({ project, grid, gridRaw, nav, tokens, components, design }) {
  const L = [];
  L.push('RULES FOR THE MODEL', '');
  L.push(`This file is a kit for one screen of "${project.title}". Build the screen inside <section id="kit-screen">.`);
  L.push('1. Do not invent a game name, a hero name, an item name or a currency name. Use the names that you are given, or write "TBD".');
  L.push(`2. The stage is ${design[0]} x ${design[1]} design pixels. Position in design pixels. Do not change the fit code or the stage size.`);
  L.push('3. Use only the CSS variables of the token list for colors, font sizes, radii and font families. A value that is not a token is a request to the UI owner: write it in a comment "NEW TOKEN".');
  L.push('4. Use the component templates (<template id="tpl-...">) for each block that they cover. A new component is a request: write it in a comment "NEW COMPONENT".');
  L.push('5. The page must work offline: no external font, script, picture or URL.');
  L.push('6. Put each block edge on a grid line (key G shows the grid).');
  L.push('');
  L.push('GRID');
  if (grid) {
    L.push(`- Vertical lines (x): ${grid.v.join(', ')}.`);
    L.push(`- Horizontal lines (y): ${grid.h.join(', ')}.`);
    L.push(`- Tolerance ${grid.tolerance} px.`);
    if (gridRaw && gridRaw.vertical) L.push(`- Columns: ${gridRaw.vertical.columns} of ${gridRaw.vertical.columnWidth} px, gutter ${gridRaw.vertical.gutter} px, side margin ${gridRaw.vertical.margin} px.`);
    if (gridRaw && gridRaw.note) L.push(`- Note: ${gridRaw.note}`);
  } else L.push('- No grid in the project (rules/grid.json).');
  L.push('');
  L.push('NAVIGATION');
  if (nav) {
    L.push('- A page has at most ONE tab-style navigation axis. A second level uses another pattern (rotating filter, scrollable tiles, ribbon).');
    for (const a of nav.axes || []) L.push(`- Axis ${a.id} (${a.role || 'tabs'}): gamepad ${(a.glyphs || []).join(' + ')}${(a.pairs || []).length ? '; keyboard ' + a.pairs.map(p => p.join(' / ')).join(', ') : ''}.`);
    if ((nav.notNavigation || []).length) L.push(`- Labels that are not navigation on these keys: ${nav.notNavigation.join(', ')}.`);
    if (nav.note) L.push(`- Note: ${nav.note}`);
  } else L.push('- No navigation rules in the project (rules/navigation.json).');
  L.push('');
  L.push('TOKENS (CSS variable = value)');
  if (!tokens) L.push('- No token registry (tokens/tokens.json).');
  else for (const g of GROUPS) {
    const list = (tokens.groups && tokens.groups[g]) || [];
    if (!list.length) continue;
    L.push(`- ${g}: ${list.length} tokens`);
    for (const t of list) L.push(`  var(${cssVarName(t.name)}) = ${t.value}`);
  }
  L.push('');
  L.push('COMPONENTS (template id, size in design pixels, props)');
  if (!components.length) L.push('- No component template (components/components.json).');
  for (const c of components) L.push(`- tpl-${c.id}: ${c.title}${c.recipe && c.recipe.size ? `, ${Math.round(c.recipe.size[0])} x ${Math.round(c.recipe.size[1])}` : ''}${(c.props || []).length ? ', props ' + c.props.map(p => `${p.name} (${p.kind})`).slice(0, 8).join(', ') : ''}${c.status === 'candidate' ? ' [candidate]' : ''}`);
  // "-->" must never appear inside the comment.
  return L.join('\n').replace(/--(?=>)/g, '- -').replace(/<!--/g, '< !--');
}

// Build the kit. Returns { html (ASCII string), stats }.
export function buildKit(project, { allFonts = false, candidates = true, date = new Date().toISOString() } = {}) {
  const design = [project.stage.designWidth || 1920, project.stage.designHeight || 1080];
  const styles = readStyles(project);
  const tokens = loadTokens(project.dir);
  const reg = loadComponents(project.dir);
  const gridRaw = readJson(join(project.dir, project.rules || 'rules', 'grid.json'));
  const grid = normalizeGrid(gridRaw);
  const nav = readJson(join(project.dir, project.rules || 'rules', 'navigation.json'));
  const stats = { inlined: 0, inlinedBytes: 0, placeholders: 0, missing: 0, external: 0 };
  const resolve = assetResolver(project, stats);
  const fonts = fontFaces(project, styles, { allFonts });

  const comps = ((reg && reg.components) || []).filter(c => c.template && (candidates || c.status === 'mapped'));
  const tpls = [];
  const classes = new Set();
  for (const c of comps) {
    const f = join(project.dir, 'components', c.template);
    if (!existsSync(f)) continue;
    const html = rewriteAssets(sanitizeHtml(readFileSync(f, 'latin1')).trim(), resolve);
    for (const k of classesOf(html)) classes.add(k);
    tpls.push({ c, html });
  }
  const used = tpls.map(t => t.c);
  // Component CSS: the rules of the styles that name a class of a template, plus the :root variables.
  const allCss = styles.map(s => s.text).join('\n');
  const rootVars = [...allCss.matchAll(/:root\s*\{[^}]*\}/g)].map(m => m[0]).join('\n');
  const compCss = rewriteAssets(restoreEmbedded(rootVars + '\n' + cssRulesFor(allCss.replace(/@font-face\s*\{[^}]*\}/g, ''), [...classes]), readEmbedded(project.dir)), resolve);
  const tokenCss = tokens ? ':root{\n' + GROUPS.flatMap(g => ((tokens.groups && tokens.groups[g]) || []).map(t => `  ${cssVarName(t.name)}: ${g === 'fontFamily' ? t.value.split(',').map(x => /^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/.test(x.trim()) ? x.trim() : `'${x.trim()}'`).join(', ') : t.value};`)).join('\n') + '\n}' : '';
  const rules = rulesText({ project, grid, gridRaw, nav, tokens, components: used, design });
  const gridHtml = grid ? [
    ...grid.v.map(x => `<i class="kit-gv" style="left:${x}px"></i>`),
    ...grid.h.map(y => `<i class="kit-gh" style="top:${y}px"></i>`),
  ].join('') : '';
  const tplHtml = tpls.map(t => `<template id="tpl-${esc(t.c.id)}" data-title="${esc(t.c.title)}" data-status="${esc(t.c.status)}">${t.html}</template>`).join('\n');
  const first = grid ? { x: grid.v.find(x => x > 0) || 0, y: grid.h.find(y => y > 0) || 0 } : { x: 0, y: 0 };
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<!--
${rules}
-->
<title>${esc(project.title)}: one-shot kit</title>
<meta name="generator" content="tux kit">
<meta name="kit-date" content="${esc(date)}">
<style id="kit-fonts">
${fonts.css}
</style>
<style id="kit-tokens">
${tokenCss}
</style>
<style id="kit-components">
${compCss}
</style>
<style id="kit-chrome">
html,body{margin:0;height:100%;background:#0b0b0b;overflow:hidden}
.kit-wrap{position:fixed;inset:0;display:flex;align-items:center;justify-content:center}
#kit-stage{position:relative;width:${design[0]}px;height:${design[1]}px;flex:none;overflow:hidden;transform-origin:center center;background:#151515}
#kit-screen{position:absolute;inset:0}
#kit-grid{position:absolute;inset:0;pointer-events:none;z-index:2147483000}
#kit-grid[hidden]{display:none}
#kit-grid .kit-gv{position:absolute;top:0;bottom:0;width:1px;background:rgba(0,200,255,.35)}
#kit-grid .kit-gh{position:absolute;left:0;right:0;height:1px;background:rgba(255,80,200,.35)}
#kit-bar{position:fixed;left:8px;bottom:8px;z-index:2147483001;font:12px/1.4 system-ui,sans-serif;color:#ccc;background:rgba(0,0,0,.7);padding:4px 8px;border-radius:4px}
#kit-bar select,#kit-bar button{font:inherit}
</style>
</head>
<body>
<div class="kit-wrap"><div id="kit-stage" data-design="${design[0]}x${design[1]}">
<section id="kit-screen" data-screen="example">
<!-- Example screen: empty on purpose. Build the screen here, in design pixels. The first grid cell starts at (${first.x}, ${first.y}). -->
</section>
<div id="kit-grid">${gridHtml}</div>
</div></div>
<div id="kit-bar">G: grid on/off. <select id="kit-tpl">${used.map(c => `<option value="${esc(c.id)}">${esc(c.title)}${c.status === 'candidate' ? ' (candidate)' : ''}</option>`).join('')}</select> <button id="kit-insert" type="button">Insert component</button></div>
${tplHtml}
<script id="kit-fit">
(function(){
  var S = document.getElementById('kit-stage'), W = ${design[0]}, H = ${design[1]};
  function fit(){ var k = Math.min(window.innerWidth / W, window.innerHeight / H); S.style.transform = 'scale(' + k + ')'; document.documentElement.style.setProperty('--kit-k', k); }
  window.addEventListener('resize', fit); fit();
  var G = document.getElementById('kit-grid');
  window.addEventListener('keydown', function(e){ if ((e.key === 'g' || e.key === 'G') && !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) G.hidden = !G.hidden; });
  document.getElementById('kit-insert').addEventListener('click', function(){
    var t = document.getElementById('tpl-' + document.getElementById('kit-tpl').value); if (!t) return;
    var n = t.content.firstElementChild.cloneNode(true);
    var box = document.createElement('div'); box.style.cssText = 'position:absolute;left:${first.x}px;top:${first.y}px';
    box.appendChild(n); document.getElementById('kit-screen').appendChild(box);
  });
})();
</script>
</body></html>
`;
  const out = ascii(html).replace(/[^\x00-\x7f]/g, '');
  return {
    html: out,
    stats: {
      bytes: Buffer.byteLength(out, 'latin1'), fonts: { faces: fonts.faces, skippedItalic: fonts.skipped, families: fonts.families, bytes: fonts.bytes },
      tokens: tokens ? GROUPS.reduce((n, g) => n + ((tokens.groups && tokens.groups[g]) || []).length, 0) : 0,
      components: used.length, mapped: used.filter(c => c.status === 'mapped').length, candidates: used.filter(c => c.status !== 'mapped').length,
      grid: grid ? { v: grid.v.length, h: grid.h.length } : null, assets: stats,
    },
  };
}

// Text checks of a kit (tests and the command): no network URL, ASCII only, required parts present.
export function checkKit(html) {
  const problems = [];
  if (/[^\x09\x0a\x0d\x20-\x7e]/.test(html)) problems.push('non-ASCII byte');
  // An XML namespace (SVG, XLink) is a name, not a request.
  const urls = [...html.matchAll(/\b(?:https?|wss?|ftp):\/\/[^\s"'<>)]+/gi)].map(m => m[0]).filter(u => !/^https?:\/\/www\.w3\.org\//i.test(u));
  if (urls.length) problems.push(`network URL(s): ${urls.slice(0, 5).join(', ')}`);
  for (const [k, re] of [['rules block', /RULES FOR THE MODEL/], ['stage', /id="kit-stage"/], ['grid', /id="kit-grid"/], ['example screen', /id="kit-screen"/], ['fit code', /id="kit-fit"/]])
    if (!re.test(html)) problems.push(`missing ${k}`);
  return problems;
}
