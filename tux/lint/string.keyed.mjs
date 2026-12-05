// string.keyed: a text that is the same in two languages, and has letters, is a candidate
// for a string with no key (the page did not translate it). The project lists pairs of
// states (the same setup in two languages) and an allow-list of texts that stay the same.
// Limits: a candidate is not a proof. A word can be the same in both languages ("Menu").
// Elements are paired by their geometry path, so a state pair with another structure is skipped.
import { visibilityMap } from '../lib/geom-util.mjs';

export const id = 'string.keyed';
export const describe = 'Texts identical in two languages are candidates for strings with no key';

export function check(ctx) {
  const cfg = ctx.ruleData('strings');
  if (!cfg || !Array.isArray(cfg.pairs)) return ctx.notConfigured('no rules/strings.json with "pairs"');
  if (!ctx.golden) return ctx.notConfigured('needs --golden');
  const allow = new Set((cfg.allow || []).map(s => s.toLowerCase()));
  const allowRe = (cfg.allowPatterns || []).map(p => new RegExp(p, 'i'));
  const minLetters = cfg.minLetters ?? 2;
  const letters = s => (s.match(/\p{L}/gu) || []).length;
  const findings = [];
  let compared = 0, same = 0, translated = 0, skipped = 0, allowed = 0;
  const has = new Set(ctx.golden.ids);
  for (const [a, b] of cfg.pairs) {
    if (!has.has(a) || !has.has(b)) { skipped++; ctx.note(`pair ${a} / ${b}: state missing in the golden set`); continue; }
    const ga = ctx.golden.geom(a), gb = ctx.golden.geom(b);
    const va = visibilityMap(ga), vb = visibilityMap(gb);
    const byPath = new Map(gb.elements.map(e => [e.path, e]));
    const seen = new Set();
    for (const ea of ga.elements) {
      const eb = byPath.get(ea.path);
      if (!eb || eb.tag !== ea.tag || !ea.text || !eb.text || !va.get(ea) || !vb.get(eb)) continue;
      if (letters(ea.text) < minLetters) continue;
      compared++;
      if (ea.text !== eb.text) { translated++; continue; }
      same++;
      const t = ea.text.trim();
      if (allow.has(t.toLowerCase()) || allowRe.some(re => re.test(t))) { allowed++; continue; }
      if (seen.has(t)) continue;
      seen.add(t);
      findings.push({
        severity: cfg.severity || 'warning', state: b, element: ea.id || ea.path,
        key: `${b}|${t}`,
        message: `"${t}" is the same in ${a} and ${b}: no translation, maybe no string key`,
      });
    }
  }
  ctx.stat('pairs', cfg.pairs.length - skipped);
  ctx.stat('textsCompared', compared);
  ctx.stat('translated', translated);
  ctx.stat('identical', same);
  ctx.stat('identicalAllowed', allowed);
  return findings;
}
