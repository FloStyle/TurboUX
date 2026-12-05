// Lint engine (SPEC section 11). Generic: each rule is one module in tux/lint/, and every
// project fact comes from PROJ/rules/*.json. The engine loads the data, runs the rules,
// and applies the ratchet baseline (accepted finding keys, with an optional count).
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadStates } from './golden-config.mjs';
import { loadIdMaps } from './id-map.mjs';
import { buildAssetIndex } from './asset-index.mjs';
import { asciiJson, escHtml } from './geom-util.mjs';

const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const RULE_DIR = join(toolDir, 'lint');
export const SEVERITIES = ['error', 'warning', 'info'];
export const BASELINE_FORMAT = 'turboux-lint-baseline';

export async function loadRules(only = []) {
  const files = readdirSync(RULE_DIR).filter(f => f.endsWith('.mjs')).sort();
  const rules = [];
  for (const f of files) {
    const mod = await import(pathToFileURL(join(RULE_DIR, f)).href);
    if (!mod.id || typeof mod.check !== 'function') throw new Error(`lint/${f}: a rule must export id and check()`);
    if (only.length && !only.includes(mod.id)) continue;
    rules.push(mod);
  }
  const unknown = only.filter(o => !rules.some(r => r.id === o));
  if (unknown.length) throw new Error(`unknown rule(s): ${unknown.join(', ')}`);
  return rules;
}

function readJsonIf(file) { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null; }

// Everything a rule may read. Rule data files are read on demand by name: rules/<name>.json.
export function buildContext({ project, projectDir, golden }) {
  const rulesDir = join(projectDir, project.rules || 'rules');
  const cache = new Map();
  let assetIndex = null, states = null;
  return {
    project, projectDir, golden,
    rulesDir,
    ruleData(name) {
      if (!cache.has(name)) cache.set(name, readJsonIf(join(rulesDir, name + '.json')));
      return cache.get(name);
    },
    get states() {
      if (!states) { try { states = loadStates(join(projectDir, project.states || 'states.json')).states; } catch { states = []; } }
      return states;
    },
    idMaps: loadIdMaps(projectDir, project.ids || 'ids'),
    provenance: readJsonIf(join(projectDir, project.provenance || 'provenance.json')),
    get assetIndex() { return assetIndex || (assetIndex = buildAssetIndex(projectDir)); },
  };
}

// Runs the rules. Each rule gets a reporter for "not configured", notes and stats.
export async function runRules(rules, ctx) {
  const findings = [], summary = [];
  for (const rule of rules) {
    const rep = { id: rule.id, describe: rule.describe || '', configured: true, notes: [], stats: {} };
    const rctx = Object.assign(Object.create(ctx), {
      notConfigured(reason) { rep.configured = false; rep.notes.push('not configured: ' + reason); return []; },
      note(t) { rep.notes.push(t); },
      stat(k, v) { rep.stats[k] = v; },
    });
    let out;
    try { out = await rule.check(rctx) || []; }
    catch (e) { rep.notes.push('rule failed: ' + (e && e.message || e)); rep.crashed = true; out = []; }
    for (const f of out) {
      if (!SEVERITIES.includes(f.severity)) throw new Error(`${rule.id}: bad severity ${f.severity}`);
      if (!f.key) throw new Error(`${rule.id}: finding without key: ${f.message}`);
      // The rule id prefix keeps keys unique across rules and lets --only keep other rules' keys.
      findings.push({ rule: rule.id, ...f, key: rule.id + '|' + f.key });
    }
    rep.counts = countBy(out);
    summary.push(rep);
  }
  return { findings, summary };
}

function countBy(list) {
  const c = { error: 0, warning: 0, info: 0, total: list.length };
  for (const f of list) c[f.severity]++;
  return c;
}

// Baseline file: { format, version, date, keys: { key: count | null } }.
export function loadBaseline(file) {
  const j = readJsonIf(file);
  if (!j) return null;
  if (j.format !== BASELINE_FORMAT) throw new Error(`${file}: format must be "${BASELINE_FORMAT}"`);
  return j;
}

export function makeBaseline(findings, extra = {}) {
  const keys = {};
  for (const f of [...findings].sort((a, b) => (a.key < b.key ? -1 : 1))) keys[f.key] = typeof f.count === 'number' ? f.count : null;
  return { format: BASELINE_FORMAT, version: 1, date: new Date().toISOString(), ...extra, keys };
}

// A finding is new when its key is not in the baseline, or when its count grew:
// a count finding (raw values per file) must not get worse, but it may go down.
export function applyRatchet(findings, baseline) {
  const keys = (baseline && baseline.keys) || {};
  const seen = new Set();
  for (const f of findings) {
    seen.add(f.key);
    if (!(f.key in keys)) f.status = 'new';
    else if (typeof f.count === 'number' && typeof keys[f.key] === 'number' && f.count > keys[f.key]) { f.status = 'new'; f.grewFrom = keys[f.key]; }
    else f.status = 'accepted';
  }
  const fixed = Object.keys(keys).filter(k => !seen.has(k));
  return { newCount: findings.filter(f => f.status === 'new').length, fixed };
}

// Lint decisions (live-contract.md 9.6): rules/decisions.json { version, revision, decisions: { <key>: {
// decision: exception|fix|wontfix, owner, reason, date } } }. A key is a finding key or a group key
// "<rule>|<screen>". The finding key wins over the group key. A finding with the decision "exception"
// is not an error and never fails the run (status "exception").
export const DECISIONS = ['exception', 'fix', 'wontfix'];
export function loadDecisions(file) {
  const j = readJsonIf(file);
  if (!j) return null;
  if (!j.decisions || typeof j.decisions !== 'object' || Array.isArray(j.decisions)) throw new Error(`${file}: "decisions" must be an object`);
  for (const [k, v] of Object.entries(j.decisions)) if (!v || !DECISIONS.includes(v.decision)) throw new Error(`${file}: decision of "${k}" must be one of ${DECISIONS.join(', ')}`);
  return j;
}
export function applyDecisions(findings, doc, screenOfState = null) {
  const d = (doc && doc.decisions) || {};
  const used = new Set();
  let exceptions = 0;
  for (const f of findings) {
    if (!f.screen && f.state && screenOfState && screenOfState.get(f.state)) f.screen = screenOfState.get(f.state);
    const groupKey = f.screen ? `${f.rule}|${f.screen}` : null;
    const k = f.key in d ? f.key : groupKey && groupKey in d ? groupKey : null;
    if (!k) continue;
    used.add(k);
    const v = d[k];
    f.decision = { key: k, decision: v.decision, owner: v.owner || null, reason: v.reason || '', date: v.date || null };
    if (v.decision === 'exception') { f.status = 'exception'; exceptions++; }
  }
  return { exceptions, unused: Object.keys(d).filter(k => !used.has(k)) };
}

export function exitCode(findings, { strict = false } = {}) {
  if (strict) return findings.some(f => f.status !== 'exception' && (f.severity === 'error' || f.status === 'new')) ? 1 : 0;
  return findings.some(f => f.status === 'new') ? 1 : 0;
}

export function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, asciiJson(value, 1) + '\n');
}

// One HTML file, no network. Filter by rule, severity and status with plain inline JS.
export function renderReport({ project, golden, summary, findings, ratchet, date }) {
  const rows = findings.map(f => `<tr data-rule="${escHtml(f.rule)}" data-sev="${f.severity}" data-status="${f.status || ''}"><td>${escHtml(f.rule)}</td><td class="sev ${f.severity}">${f.severity}</td><td>${f.status === 'new' ? '<b>new</b>' : escHtml(f.status || 'accepted')}${f.decision ? ' (' + escHtml(f.decision.decision) + (f.decision.reason ? ': ' + escHtml(f.decision.reason) : '') + ')' : ''}</td><td>${escHtml(f.state || f.screen || f.file || '')}</td><td>${escHtml(f.element || '')}</td><td>${escHtml(f.message)}</td></tr>`).join('\n');
  const sum = summary.map(s => `<tr><td><a href="#" data-pick="${escHtml(s.id)}">${escHtml(s.id)}</a></td><td>${s.configured ? 'yes' : '<b>no</b>'}</td><td>${s.counts.error}</td><td>${s.counts.warning}</td><td>${s.counts.info}</td><td>${findings.filter(f => f.rule === s.id && f.status === 'new').length}</td><td>${escHtml(s.describe)}${s.notes.map(n => '<br><i>' + escHtml(n) + '</i>').join('')}${Object.keys(s.stats).length ? '<br><code>' + escHtml(JSON.stringify(s.stats)) + '</code>' : ''}</td></tr>`).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>tux lint ${escHtml(project.id)}</title>
<style>body{font:13px/1.4 system-ui,sans-serif;margin:16px;background:#fff;color:#111}table{border-collapse:collapse;width:100%;margin:8px 0}td,th{border:1px solid #ccc;padding:3px 6px;vertical-align:top;text-align:left}th{background:#eee}.sev.error{color:#b00;font-weight:600}.sev.warning{color:#a60}.sev.info{color:#06a}code{font-size:11px;word-break:break-all}#f select,#f input{margin-right:8px}</style></head><body>
<h1>tux lint: ${escHtml(project.title || project.id)}</h1>
<p>Date ${escHtml(date)}. Golden ${escHtml(golden || '-')}. Findings ${findings.length}, new ${ratchet.newCount}, baseline keys fixed ${ratchet.fixed.length}.</p>
<h2>Rules</h2><table><tr><th>Rule</th><th>Configured</th><th>Errors</th><th>Warnings</th><th>Info</th><th>New</th><th>Notes and stats</th></tr>${sum}</table>
<h2>Findings</h2><div id="f">Rule <select id="fr"><option value="">all</option>${summary.map(s => `<option>${escHtml(s.id)}</option>`).join('')}</select>
Severity <select id="fs"><option value="">all</option><option>error</option><option>warning</option><option>info</option></select>
Status <select id="ft"><option value="">all</option><option>new</option><option>accepted</option><option>exception</option></select> Text <input id="fx" size="30"> <span id="fn"></span></div>
<table id="t"><tr><th>Rule</th><th>Severity</th><th>Status</th><th>Where</th><th>Element</th><th>Message</th></tr>${rows}</table>
${ratchet.fixed.length ? `<h2>Baseline keys not found any more (fixed)</h2><ul>${ratchet.fixed.map(k => `<li><code>${escHtml(k)}</code></li>`).join('')}</ul>` : ''}
<script>
var q=function(i){return document.getElementById(i)};
function apply(){var r=q('fr').value,s=q('fs').value,t=q('ft').value,x=q('fx').value.toLowerCase(),n=0;
document.querySelectorAll('#t tr[data-rule]').forEach(function(tr){var ok=(!r||tr.dataset.rule===r)&&(!s||tr.dataset.sev===s)&&(!t||tr.dataset.status===t)&&(!x||tr.textContent.toLowerCase().indexOf(x)>=0);tr.style.display=ok?'':'none';if(ok)n++;});q('fn').textContent=n+' shown';}
['fr','fs','ft'].forEach(function(i){q(i).onchange=apply});q('fx').oninput=apply;
document.querySelectorAll('[data-pick]').forEach(function(a){a.onclick=function(e){e.preventDefault();q('fr').value=a.dataset.pick;apply();q('f').scrollIntoView();}});apply();
</script></body></html>
`;
}

// One call for commands that need findings (lint, freeze): load, run, apply the baseline.
export async function lintProject({ projectDir, goldenDir = null, only = [], baselineFile = null }) {
  const { loadProject } = await import('./project.mjs');
  const { openGolden } = await import('./geom-util.mjs');
  const project = loadProject(projectDir);
  const golden = goldenDir ? openGolden(goldenDir) : null;
  const ctx = buildContext({ project, projectDir: project.dir, golden });
  const rules = await loadRules(only);
  const { findings, summary } = await runRules(rules, ctx);
  const bFile = baselineFile || join(ctx.rulesDir, 'lint-baseline.json');
  const baseline = loadBaseline(bFile);
  const ratchet = applyRatchet(findings, baseline);
  const decisionsFile = join(ctx.rulesDir, 'decisions.json');
  const decisions = loadDecisions(decisionsFile);
  const { stateScreenMap } = await import('./components.mjs');
  ratchet.decisions = applyDecisions(findings, decisions, stateScreenMap(project.dir));
  ratchet.newCount = findings.filter(f => f.status === 'new').length;
  return { project, golden, ctx, findings, summary, baseline, baselineFile: bFile, ratchet, decisions, decisionsFile };
}
