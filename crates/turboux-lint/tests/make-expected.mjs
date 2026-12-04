// Regenerates tests/expected/*.json from the JavaScript reference (tux/). Run by hand from the
// repository root: node crates/turboux-lint/tests/make-expected.mjs
// Each case of tests/cases.json runs on a fresh copy of examples/live-demo (golden pictures left
// out). The outputs are normalized the same way as in tests/reference.rs: project and output
// folders become <P> and <O>, dates become <date>, timings become <ms>.
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { templateExpression, mappedComponents, anonymousClusters, buildRegistry, stateScreenMap, sanitizeHtml } from '../../../tux/lib/components.mjs';
import { loadIdMaps } from '../../../tux/lib/id-map.mjs';
import { openGolden } from '../../../tux/lib/geom-util.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..', '..');
const demo = join(repo, 'examples', 'live-demo');
const cases = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8')).cases;

const fwd = p => p.split('\\').join('/');
export function normalize(text, proj, out) {
  let t = String(text);
  for (const [p, tag] of [[proj, '<P>'], [out, '<O>']]) {
    for (const v of [p, fwd(p), p.split('/').join('\\')]) t = t.split(v).join(tag);
  }
  t = t.replace(/(<[PO]>)([^\s"'<>]*)/g, (all, tag, rest) => tag + rest.split('\\').join('/'));
  t = t.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z/g, '<date>');
  t = t.replace(/browser pass (\d+) states, \d+ ms/g, 'browser pass $1 states, <ms> ms');
  return t;
}

// Strings (keys and values) are normalized one by one, so the escapes of a JSON text do not matter.
function normJson(v, proj, out) {
  if (typeof v === 'string') return normalize(v, proj, out);
  if (Array.isArray(v)) return v.map(x => normJson(x, proj, out));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[normalize(k, proj, out)] = normJson(x, proj, out);
    return o;
  }
  return v;
}

// Printable ASCII files: every character from U+007F up is written as an escape.
const asciiJson = v => JSON.stringify(v, null, 1).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n';

function copyDemo(dst) {
  cpSync(demo, dst, { recursive: true, filter: s => !/\.png$/i.test(s) });
}

function applyStep(step, proj, out) {
  const at = p => (p.startsWith('@O/') ? join(out, p.slice(3)) : join(proj, p));
  if (step.write) {
    const f = at(step.write);
    mkdirSync(dirname(f), { recursive: true });
    if (step.json !== undefined) writeFileSync(f, JSON.stringify(step.json, null, 2) + '\n');
    else if (step.base64 !== undefined) writeFileSync(f, Buffer.from(step.base64, 'base64'));
    else writeFileSync(f, step.text);
  } else if (step.append) {
    appendFileSync(at(step.append), step.text);
  } else if (step.copy) {
    mkdirSync(dirname(at(step.to)), { recursive: true });
    copyFileSync(at(step.copy), at(step.to));
  } else if (step.geomAppend) {
    const f = join(proj, 'golden', step.geomAppend + '.geom.json');
    const g = JSON.parse(readFileSync(f, 'utf8'));
    g.elements.push(...step.elements);
    writeFileSync(f, JSON.stringify(g, null, 1));
  } else if (step.renameToken || step.removeToken) {
    const f = join(proj, 'tokens', 'tokens.json');
    const reg = JSON.parse(readFileSync(f, 'utf8'));
    const s = step.renameToken || step.removeToken;
    if (step.renameToken) reg.groups[s.group].find(t => t.value === s.value).name = s.name;
    else reg.groups[s.group] = reg.groups[s.group].filter(t => t.value !== s.value);
    writeFileSync(f, JSON.stringify(reg));
  } else if (step.run) {
    const args = step.run.map(a => a.split('@P').join(fwd(proj)).split('@O').join(fwd(out)));
    const r = spawnSync(process.execPath, [join(repo, 'tux', 'bin', 'tux.mjs'), ...args], { cwd: repo, encoding: 'utf8' });
    return { args: step.run, code: r.status, stdout: normalize(r.stdout, proj, out) };
  } else throw new Error('unknown step ' + JSON.stringify(step));
  return null;
}

function readOutput(name, proj, out) {
  const f = name.startsWith('@O/') ? join(out, name.slice(3)) : join(proj, name);
  const text = readFileSync(f, 'utf8');
  if (name.endsWith('.jsonl')) return text.split('\n').filter(Boolean).map(l => normJson(JSON.parse(l), proj, out));
  if (name.endsWith('.json')) return normJson(JSON.parse(text), proj, out);
  return normalize(text, proj, out);
}

mkdirSync(join(here, 'expected'), { recursive: true });
for (const c of cases) {
  const root = mkdtempSync(join(tmpdir(), 'turboux-lint-ref-'));
  const proj = join(root, 'proj');
  const out = join(root, 'out');
  try {
    copyDemo(proj);
    mkdirSync(out, { recursive: true });
    const runs = [];
    for (const s of c.steps) { const r = applyStep(s, proj, out); if (r) runs.push(r); }
    const files = {};
    for (const f of c.files) files[f] = readOutput(f, proj, out);
    writeFileSync(join(here, 'expected', c.name + '.json'), asciiJson({ case: c.name, runs, files }));
    console.log(`${c.name}: ${runs.map(r => r.code).join(' ')}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// Component registry with captured templates (the browser result is given, not captured): the
// reference functions on the demo golden set, as "components extract" assembles them.
{
  const templates = JSON.parse(readFileSync(join(here, 'templates.json'), 'utf8'));
  const maps = loadIdMaps(demo);
  const golden = openGolden(join(demo, 'golden'));
  const ss = stateScreenMap(demo);
  const mapped = mappedComponents(maps, golden, ss);
  const clusters = anonymousClusters(golden, ss, { minRepeat: 3 });
  const components = buildRegistry({ mapped, clusters, templates, projectDir: demo, prev: null });
  const files = {};
  for (const c of components) if (c.template) files[c.template] = (sanitizeHtml(templates[c.id].html) + '\n').replace(/[\u0080-\uffff]/g, ch => `&#${ch.charCodeAt(0)};`);
  const jobs = [];
  for (const c of mapped) if (c.best) jobs.push({ id: c.name.toLowerCase(), selectors: c.selectors, state: c.best.state });
  const some = jobs.slice(0, 2);
  writeFileSync(join(here, 'expected', 'components-templates.json'), asciiJson({ components, files, jobs: some, expression: templateExpression(some, '#stage') }));
  console.log('components-templates: ' + components.length);
}
