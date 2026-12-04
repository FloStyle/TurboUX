// nav.single-tabs: a page has at most one tab-style navigation axis. A second level must use
// a pattern of the vocabulary (rotating filter, scrollable tiles, ribbon), declared per state.
// Detection, from project data: the prompts of the action bar (glyph names, read back from the
// geometry hash of each glyph picture) and the visible tab bar elements.
// Limits: an axis with no prompt and no declared tab bar is not seen; a prompt label decides
// when a pair of keys is not navigation (for example a zoom on the triggers).
import { visibilityMap, hasClasses } from '../lib/geom-util.mjs';

export const id = 'nav.single-tabs';
export const describe = 'At most one tab-style navigation axis per state (prompts and tab bars)';

const isDirectChild = (parent, e) => e.path.startsWith(parent.path + '>') && e.path.indexOf('>', parent.path.length + 1) < 0;

function glyphNames(img, index) {
  if (!img.src) return [];
  const rec = index.get(img.src);
  return rec ? [...rec.names] : [];
}

// Returns [{ axis, label }] for the visible action bar of one state.
export function promptAxes(geom, cfg, index, vis) {
  const bar = geom.elements.find(e => vis.get(e) && hasClasses(e, cfg.actionBar.cls) && (cfg.actionBar.topLevel === false || !e.path.includes('>')));
  if (!bar) return { bar: null, axes: [] };
  const items = geom.elements.filter(e => isDirectChild(bar, e) && vis.get(e) && (!cfg.item || !cfg.item.cls || hasClasses(e, cfg.item.cls)));
  const skip = new Set((cfg.notNavigation || []).map(s => s.toLowerCase()));
  const out = [];
  for (const it of items) {
    const names = new Set(geom.elements.filter(x => x.tag === 'img' && x.path.startsWith(it.path + '>') && vis.get(x)).flatMap(x => glyphNames(x, index)));
    const label = (it.text || '').trim();
    for (const ax of cfg.axes) {
      const hit = (ax.glyphs || []).some(g => names.has(g)) || (ax.pairs || []).some(p => p.every(g => names.has(g)));
      if (!hit) continue;
      if (skip.has(label.toLowerCase())) continue;
      if (!out.some(o => o.axis === ax.id)) out.push({ axis: ax.id, role: ax.role || 'tabs', label });
    }
  }
  return { bar, axes: out };
}

export function check(ctx) {
  const cfg = ctx.ruleData('navigation');
  if (!cfg || !Array.isArray(cfg.axes) || !cfg.actionBar) return ctx.notConfigured('no rules/navigation.json with "actionBar" and "axes"');
  if (!ctx.golden) return ctx.notConfigured('needs --golden');
  const index = ctx.assetIndex;
  const allow = new Map((cfg.allow || []).map(a => [a.state, a.reason]));
  const findings = [];
  let withBar = 0, multi = 0, axisStates = 0;
  for (const sid of ctx.golden.ids) {
    const g = ctx.golden.geom(sid);
    const vis = visibilityMap(g);
    const { bar, axes } = promptAxes(g, cfg, index, vis);
    if (bar) withBar++;
    const tabs = axes.filter(a => a.role === 'tabs');
    const bars = (cfg.tabBars || []).filter(tb => g.elements.some(e => vis.get(e) && hasClasses(e, tb.cls))).map(tb => tb.name || tb.cls);
    if (tabs.length) axisStates++;
    const n = Math.max(tabs.length, bars.length);
    if (n < 2) continue;
    multi++;
    const what = `${tabs.map(a => `${a.axis} ("${a.label}")`).join(' + ') || 'no prompt axis'}${bars.length ? `; tab bars: ${bars.join(', ')}` : ''}`;
    if (allow.has(sid)) { ctx.note(`${sid}: allowed (${allow.get(sid)}): ${what}`); continue; }
    findings.push({ severity: cfg.severity || 'error', state: sid, key: sid, message: `${n} tab-style axes: ${what}` });
  }
  ctx.stat('statesWithActionBar', withBar);
  ctx.stat('statesWithATabAxis', axisStates);
  ctx.stat('statesWithMoreThanOne', multi);
  return findings;
}
