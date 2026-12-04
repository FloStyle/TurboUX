// Intake check of an outside one-shot page (live-contract.md 9.9). The page is UNTRUSTED: it runs only in
// the headless browser, served alone with a CSP that blocks every other origin, and the check reads
// facts from it: block edges against the grid, double tab navigation, raw values against the
// tokens, fonts. Pure functions here; the browser part is measureExpression + the command.
import { scanValues, registryValues, computedColor, normRadius, normFamily, GROUPS } from './tokens.mjs';

// Common labels of the standard gamepad glyph names, so a page that writes "LB" / "RB" as text is
// read as the same axis as a page that shows the glyph picture. Generic gamepad facts, no project data.
export const GLYPH_LABELS = {
  Gamepad_LeftShoulder: ['LB', 'L1'], Gamepad_RightShoulder: ['RB', 'R1'],
  Gamepad_LeftTriggerAxis: ['LT', 'L2'], Gamepad_RightTriggerAxis: ['RT', 'R2'],
  Gamepad_LeftTrigger: ['LT', 'L2'], Gamepad_RightTrigger: ['RT', 'R2'],
  Gamepad_DPad_Left: ['DPAD LEFT'], Gamepad_DPad_Right: ['DPAD RIGHT'],
};

// Tab axes seen in a list of short visible texts (and image names). An axis is seen when both of its
// sides are seen: a glyph pair (by label or glyph name) or a keyboard pair of rules/navigation.json.
export function promptAxesFromHints(hints, nav) {
  const set = new Set(hints.map(h => String(h).trim().toUpperCase()).filter(Boolean));
  const has = name => set.has(name.toUpperCase()) || (GLYPH_LABELS[name] || []).some(l => set.has(l)) || [...set].some(h => h.includes(name.toUpperCase()));
  const out = [];
  for (const ax of (nav && nav.axes) || []) {
    const g = ax.glyphs || [];
    const byGlyph = g.length >= 2 && g.every(has);
    const byPair = (ax.pairs || []).find(p => p.every(k => set.has(String(k).toUpperCase())));
    if (byGlyph || byPair) out.push({ axis: ax.id, role: ax.role || 'tabs', by: byGlyph ? 'glyph' : `keys ${byPair.join('/')}` });
  }
  return out;
}

// Edges of each block against the grid lines: on (<= tolerance), near miss (<= nearMiss), off.
export function gridCheck(blocks, grid, { nearMiss = 6 } = {}) {
  const res = { blocks: blocks.length, edges: 0, on: 0, near: 0, off: 0, nearList: [] };
  if (!grid) return { ...res, configured: false };
  const tol = grid.tolerance ?? 0.5;
  const nearest = (x, lines) => lines.reduce((b, l) => (Math.abs(x - l) < Math.abs(x - b) ? l : b), lines[0]);
  for (const b of blocks) {
    const [x, y, w, h] = b.rect;
    for (const [edge, v, lines] of [['left', x, grid.v], ['right', x + w, grid.v], ['top', y, grid.h], ['bottom', y + h, grid.h]]) {
      if (!lines.length) continue;
      res.edges++;
      const l = nearest(v, lines), d = Math.round((v - l) * 100) / 100;
      if (Math.abs(d) <= tol) res.on++;
      else if (Math.abs(d) <= nearMiss) { res.near++; res.nearList.push({ block: b.label, edge, value: v, line: l, delta: d }); }
      else res.off++;
    }
  }
  return { ...res, configured: true };
}

// Raw values of the page text and of the computed styles, against the token registry.
export function rawValues({ html, computed, registry }) {
  const known = registryValues(registry);
  const knownComputed = { color: new Set([...known.color].map(computedColor).filter(Boolean)), fontSize: known.fontSize, radius: known.radius, fontFamily: known.fontFamily };
  const source = {}, comp = {};
  for (const g of GROUPS) { source[g] = new Map(); comp[g] = new Map(); }
  for (const v of scanValues(String(html || ''))) if (!v.def && !known[v.group].has(v.value)) source[v.group].set(v.value, (source[v.group].get(v.value) || 0) + 1);
  const add = (g, v) => { if (v && !knownComputed[g].has(v)) comp[g].set(v, (comp[g].get(v) || 0) + 1); };
  for (const e of computed || []) {
    if (e.color) add('color', e.color);
    if (e.bg && e.bg !== 'rgba(0, 0, 0, 0)') add('color', e.bg);
    if (e.fontSize) add('fontSize', e.fontSize);
    if (e.radius && e.radius !== '0px') add('radius', normRadius(e.radius));
    if (e.family) add('fontFamily', normFamily(e.family));
  }
  const list = m => [...m].sort((a, b) => b[1] - a[1]).map(([value, count]) => ({ value, count }));
  const out = { registry: !!registry, source: {}, computed: {} };
  for (const g of GROUPS) { out.source[g] = list(source[g]); out.computed[g] = list(comp[g]); }
  return out;
}

// Fonts: families that the page uses, families of the registry, faces that did not load.
export function fontReport({ faces, used, registry }) {
  const reg = new Set(((registry && registry.groups && registry.groups.fontFamily) || []).map(t => t.value.split(',')[0].trim().toLowerCase()));
  const generic = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|-apple-system|inherit)$/i;
  const usedFirst = [...new Set((used || []).map(f => String(f).split(',')[0].trim().replace(/^['"]|['"]$/g, '')).filter(Boolean))];
  return {
    used: usedFirst,
    notInRegistry: registry ? usedFirst.filter(f => !generic.test(f) && !reg.has(f.toLowerCase())) : [],
    faces: faces || [],
    failed: (faces || []).filter(f => f.status === 'error').map(f => f.family),
  };
}

// Browser expression: blocks, computed values, short texts (prompt hints), fonts. Viewport = design.
export function measureExpression({ maxBlocks = 400 } = {}) {
  return `(async function(maxBlocks){
  try { await document.fonts.ready; } catch (e) {}
  var W = innerWidth, H = innerHeight, all = document.body ? document.body.querySelectorAll('*') : [];
  var blocks = [], computed = [], hints = [], used = {};
  function vis(cs, r){ return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) > 0.01 && r.right > 0 && r.bottom > 0 && r.left < W && r.top < H; }
  function label(el){ var c = (typeof el.className === 'string' ? el.className : '').trim().split(/\\s+/)[0]; return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (c ? '.' + c : ''); }
  for (var i = 0; i < all.length; i++) {
    var el = all[i], cs = getComputedStyle(el), r = el.getBoundingClientRect();
    if (!vis(cs, r)) continue;
    var own = ''; for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) own += c.nodeValue;
    own = own.replace(/\\s+/g, ' ').trim();
    var boxed = (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none' || parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0 || cs.boxShadow !== 'none');
    if (boxed && r.width >= 40 && r.height >= 24 && !(r.width >= W * 0.95 && r.height >= H * 0.95))
      blocks.push({ label: label(el), rect: [Math.round(r.left * 100) / 100, Math.round(r.top * 100) / 100, Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100], area: r.width * r.height });
    if (own || boxed) computed.push({ color: own ? cs.color : null, bg: boxed ? cs.backgroundColor : null, fontSize: own ? cs.fontSize : null, radius: boxed ? cs.borderTopLeftRadius : null, family: own ? cs.fontFamily : null });
    if (own) used[cs.fontFamily] = 1;
    if (own && own.length <= 12) hints.push(own);
    if (el.tagName === 'IMG') { var s = (el.getAttribute('alt') || '') + ' ' + (el.getAttribute('src') || '').slice(-80); hints.push(s.replace(/^data:.*/, '')); }
  }
  blocks.sort(function(a, b){ return b.area - a.area; });
  var faces = []; try { document.fonts.forEach(function(f){ faces.push({ family: f.family.replace(/^['"]|['"]$/g, ''), weight: f.weight, style: f.style, status: f.status }); }); } catch (e) {}
  return { viewport: [W, H], title: document.title, elements: all.length, blocks: blocks.slice(0, maxBlocks).map(function(b){ return { label: b.label, rect: b.rect }; }), blockCount: blocks.length,
    computed: computed.slice(0, 5000), hints: hints.slice(0, 2000), fontsUsed: Object.keys(used), faces: faces };
})(${maxBlocks})`;
}

// External references of the page text (blocked by the check, listed for the report).
export function externalRefs(html) {
  return [...new Set([...String(html).matchAll(/\b(?:https?|wss?):\/\/[^\s"'<>)`]+/gi)].map(m => m[0]).filter(u => !/^https?:\/\/www\.w3\.org\//i.test(u)))].sort();
}

// The full report from the page text, the measure result and the project facts.
export function buildReport({ name, source, html, measure, network, errors, grid, nav, registry, date = new Date().toISOString() }) {
  const g = gridCheck(measure.blocks, grid, { nearMiss: (grid && grid.nearMiss) || 6 });
  const axes = promptAxesFromHints(measure.hints, nav);
  const tabAxes = axes.filter(a => a.role === 'tabs');
  const raw = rawValues({ html, computed: measure.computed, registry });
  const fonts = fontReport({ faces: measure.faces, used: measure.fontsUsed, registry });
  const findings = [];
  if (tabAxes.length > 1) findings.push({ rule: 'nav.single-tabs', severity: 'error', message: `${tabAxes.length} tab-style axes on one page: ${tabAxes.map(a => `${a.axis} (${a.by})`).join(', ')}` });
  if (g.near) findings.push({ rule: 'grid.block-on-grid', severity: 'warning', message: `${g.near} block edges are 0.5 to ${(grid && grid.nearMiss) || 6} px from a grid line` });
  const offSrc = GROUPS.reduce((n, k) => n + raw.source[k].length, 0), offComp = GROUPS.reduce((n, k) => n + raw.computed[k].length, 0);
  if (registry && (offSrc || offComp)) findings.push({ rule: 'token.no-raw-value', severity: 'warning', message: `${offSrc} distinct raw values in the page text and ${offComp} distinct computed values are not tokens` });
  if (fonts.notInRegistry.length) findings.push({ rule: 'fonts', severity: 'warning', message: `fonts not in the token registry: ${fonts.notInRegistry.join(', ')}` });
  if (fonts.failed.length) findings.push({ rule: 'fonts', severity: 'warning', message: `font faces that did not load: ${[...new Set(fonts.failed)].join(', ')}` });
  if (network.blocked.length) findings.push({ rule: 'offline', severity: 'warning', message: `${network.blocked.length} network request(s) blocked: the page needs files or services outside of it` });
  if ((network.missing || []).length) findings.push({ rule: 'offline', severity: 'warning', message: `${network.missing.length} file(s) that the page loads are not in it (404), for example ${network.missing[0]}` });
  if (errors.length) findings.push({ rule: 'page-errors', severity: 'warning', message: `${errors.length} page error(s)` });
  return {
    format: 'turboux-intake-report', version: 1, name, date, source,
    page: { title: measure.title, viewport: measure.viewport, elements: measure.elements, capture: 'capture.png' },
    grid: g, navigation: { axes, tabAxes: tabAxes.length }, tokens: raw, fonts,
    network: { requests: network.requests, blocked: network.blocked.slice(0, 100), missing: (network.missing || []).slice(0, 100), externalRefs: externalRefs(html).slice(0, 100) },
    errors: errors.slice(0, 50), findings,
  };
}

const mdCell = s => String(s ?? '').replace(/[^\x00-\x7f]/g, '?').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

export function reportMarkdown(r) {
  const L = [`# Intake check: ${r.name}`, '', `Date ${r.date}. Source \`${mdCell(r.source)}\`. Page title "${mdCell(r.page.title)}", ${r.page.elements} elements, viewport ${r.page.viewport.join(' x ')}. Picture: [capture.png](capture.png).`, ''];
  L.push('## Findings', '');
  if (!r.findings.length) L.push('No finding.');
  for (const f of r.findings) L.push(`- ${f.severity} \`${f.rule}\`: ${mdCell(f.message)}`);
  L.push('', '## Grid', '');
  if (!r.grid.configured) L.push('The project has no grid (rules/grid.json).');
  else {
    L.push(`${r.grid.blocks} blocks, ${r.grid.edges} edges: ${r.grid.on} on a line, ${r.grid.near} near miss, ${r.grid.off} off the grid.`, '');
    if (r.grid.nearList.length) { L.push('| Block | Edge | Value | Line | Delta |', '|---|---|---|---|---|'); for (const n of r.grid.nearList.slice(0, 40)) L.push(`| \`${mdCell(n.block)}\` | ${n.edge} | ${n.value} | ${n.line} | ${n.delta} |`); }
  }
  L.push('', '## Navigation', '');
  L.push(r.navigation.axes.length ? r.navigation.axes.map(a => `- Axis ${a.axis} (${a.role}), seen by ${a.by}.`).join('\n') : '- No tab axis prompt is seen.');
  if (r.navigation.tabAxes > 1) L.push('', 'Rule conflict: more than one tab-style axis. A second level must use another pattern (rotating filter).');
  L.push('', '## Raw values (not tokens)', '');
  if (!r.tokens.registry) L.push('The project has no token registry (tokens/tokens.json).');
  else {
    L.push('| Group | Page text (distinct) | Computed (distinct) | Most used computed values |', '|---|---|---|---|');
    for (const g of Object.keys(r.tokens.source)) L.push(`| ${g} | ${r.tokens.source[g].length} | ${r.tokens.computed[g].length} | ${r.tokens.computed[g].slice(0, 6).map(v => '`' + mdCell(v.value) + '` x' + v.count).join(', ')} |`);
  }
  L.push('', '## Fonts', '');
  L.push(`- Used: ${r.fonts.used.map(mdCell).join(', ') || '-'}.`, `- Not in the registry: ${r.fonts.notInRegistry.map(mdCell).join(', ') || '-'}.`, `- Faces that did not load: ${[...new Set(r.fonts.failed)].map(mdCell).join(', ') || '-'}.`);
  L.push('', '## Network and errors', '');
  L.push(`- Requests: ${r.network.requests}. Blocked: ${r.network.blocked.length}. Missing files (404): ${(r.network.missing || []).length}. External references in the text: ${r.network.externalRefs.length}.`);
  for (const u of r.network.externalRefs.slice(0, 10)) L.push(`  - \`${mdCell(u.slice(0, 120))}\``);
  L.push(`- Page errors: ${r.errors.length}.`);
  for (const e of r.errors.slice(0, 10)) L.push(`  - ${mdCell(String(e.text).slice(0, 200))}`);
  return L.join('\n') + '\n';
}

// Section list of the intake skill (spec.md skeleton). The project skill can give another list.
export const SPEC_SECTIONS = ['Goal', 'Place in the flow', 'States', 'Blocks', 'Data', 'Input', 'New needs', 'Rule conflicts', 'Open questions'];

export function specSkeleton(r, sections = SPEC_SECTIONS) {
  const facts = {
    'Blocks': `Measured: ${r.grid.blocks} boxed blocks. Give each block a pattern of the vocabulary (tabs, rotating filter, tile grid, ribbon, list, popup).`,
    'Input': r.navigation.axes.length ? `Measured prompt axes: ${r.navigation.axes.map(a => a.axis).join(', ')}. List each action on pad and on keyboard.` : 'No prompt axis is measured. List each action on pad and on keyboard.',
    'New needs': r.tokens.registry ? `Measured: ${Object.values(r.tokens.computed).reduce((n, l) => n + l.length, 0)} distinct computed values are not tokens; fonts not in the registry: ${r.fonts.notInRegistry.join(', ') || 'none'}.` : 'No token registry in the project.',
    'Rule conflicts': r.findings.length ? r.findings.map(f => `- ${f.rule}: ${f.message}`).join('\n') : 'No conflict is measured.',
    'Open questions': 'Each question with a default answer.',
  };
  const L = [`# Intake spec: ${r.name}`, '', `Skeleton written by tux intake check on ${r.date}. Source: \`${r.source}\`. Facts: report.md. Describe what the screen DOES; do not copy its CSS, sizes or names.`, ''];
  for (const s of sections) L.push(`## ${s}`, '', facts[s] || 'TBD.', '');
  return L.join('\n').replace(/[^\x00-\x7f]/g, '?');
}
