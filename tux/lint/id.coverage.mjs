// id.coverage: per screen, the share of visible elements that carry text or an interactive
// role and that have an element ID. Info level: it measures how far the ID maps reach.
// A screen is the screen map that was active in the state (geometry idScreens); a state with
// no active screen map is grouped by the first part of its state ID.
// Limits: the geometry has no ARIA role, so "interactive" is declared by classes and tags.
import { visibilityMap, hasClasses } from '../lib/geom-util.mjs';

export const id = 'id.coverage';
export const describe = 'Share of visible text and interactive elements that have an element ID, per screen';

export function check(ctx) {
  const cfg = ctx.ruleData('ids');
  if (!cfg) return ctx.notConfigured('no rules/ids.json');
  if (!ctx.golden) return ctx.notConfigured('needs --golden');
  const withIds = ctx.golden.ids.filter(s => Array.isArray(ctx.golden.geom(s).idScreens));
  if (!withIds.length) return ctx.notConfigured('the golden set has no element IDs (capture it with a project that has ID maps)');
  const tags = new Set(cfg.interactiveTags || ['button', 'a', 'input', 'select', 'textarea']);
  const cls = cfg.interactiveClasses || [];
  const minLetters = cfg.minTextChars ?? 1;
  const screens = new Map();
  for (const sid of withIds) {
    const g = ctx.golden.geom(sid);
    const screen = (g.idScreens && g.idScreens[0]) || 'state:' + sid.split('.')[0];
    let s = screens.get(screen);
    if (!s) screens.set(screen, s = { states: [], candidates: 0, covered: 0, missing: new Map() });
    s.states.push(sid);
    const vis = visibilityMap(g);
    for (const e of g.elements) {
      if (!vis.get(e)) continue;
      const text = (e.text || '').replace(/[\s\p{P}]/gu, '');
      const interactive = tags.has(e.tag) || cls.some(c => hasClasses(e, c));
      if (text.length < minLetters && !interactive) continue;
      s.candidates++;
      if (e.id) s.covered++;
      else { const k = (e.cls || e.tag).split(' ')[0]; s.missing.set(k, (s.missing.get(k) || 0) + 1); }
    }
  }
  const findings = [];
  const threshold = cfg.threshold ?? 0.5;
  const table = {};
  for (const [screen, s] of [...screens].sort()) {
    const share = s.candidates ? s.covered / s.candidates : 1;
    table[screen] = `${(share * 100).toFixed(0)}% of ${s.candidates} in ${s.states.length} states`;
    if (share >= threshold) continue;
    const top = [...s.missing].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => `${k} x${n}`).join(', ');
    findings.push({ severity: 'info', screen, key: screen, message: `ID coverage ${(share * 100).toFixed(0)}% (${s.covered}/${s.candidates}) is under ${(threshold * 100).toFixed(0)}% in ${s.states.length} state(s). Most missing: ${top}` });
  }
  ctx.stat('screens', table);
  return findings;
}
