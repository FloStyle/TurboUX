// component.no-anonymous: repeated elements with no element ID and the same class signature, per
// screen (live-contract.md 9.2). Each cluster is a component candidate: map it in ids/<screen>.json
// or accept it as a one-off. Info only, with the ratchet: a new cluster on a screen is a new key.
import { stateScreenMap, anonymousClusters } from '../lib/components.mjs';

export const id = 'component.no-anonymous';
export const describe = 'Repeated unmapped elements with the same class signature (component candidates), per screen';

export function check(ctx) {
  if (!ctx.golden) return ctx.notConfigured('needs --golden (geometry with element IDs)');
  const cfg = ctx.ruleData('components') || {};
  const clusters = anonymousClusters(ctx.golden, stateScreenMap(ctx.projectDir), { minRepeat: cfg.minRepeat || 3 });
  const ignore = new Set(cfg.ignore || []);
  const findings = [];
  let n = 0;
  for (const screen of Object.keys(clusters).sort()) {
    for (const [sig, v] of Object.entries(clusters[screen]).sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (ignore.has(sig)) continue;
      n++;
      findings.push({ severity: 'info', screen, state: v.state, key: `${screen}|${sig}`, message: `${v.count} repeated unmapped "${sig}" on ${screen} (${v.states.length} state(s), for example ${v.state}): map it as a component or accept it as a one-off` });
    }
  }
  ctx.stat('clusters', n);
  ctx.stat('screens', Object.keys(clusters).length);
  return findings;
}
