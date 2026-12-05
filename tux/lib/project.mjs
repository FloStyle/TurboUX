// Project manifest: load, validate and read the side files of a project folder.
// The build and the other commands read project facts only through this module,
// so the tool stays generic and the project folder holds everything specific.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { orderIdMaps, loadFlowOrder } from './id-map.mjs';

export const FORMAT = 'turboux-project';
export const FORMAT_VERSION = 2;
export const KINDS = ['legacy-html'];

// Defaults for a new manifest. They are generic on purpose: the project
// owner sets the real ready / stateKey expressions for the page.
export function defaultManifest({ id, title, sourceFile, sha256, stage = '#stage', width = 1920, height = 1080 } = {}) {
  return {
    format: FORMAT, version: FORMAT_VERSION,
    id: id || 'project', title: title || id || 'project',
    kind: 'legacy-html',
    source: { file: sourceFile, sha256, splitAt: new Date().toISOString() },
    viewport: { width, height },
    stage: { selector: stage, designWidth: width, designHeight: height },
    shell: 'shell.html',
    assetDirs: ['img', 'fonts', 'video', 'vendor'],
    runtime: {
      ready: "document.readyState === 'complete'",
      stateKey: 'location.hash',
      clock: '2026-01-01T12:00:00Z',
    },
    states: 'states.json',
    ids: 'ids',
    provenance: 'provenance.json',
    rules: 'rules',
  };
}

// Throws an Error with every problem found, not only the first one,
// because a manifest is edited by hand and one round trip per typo is slow.
export function validateManifest(m) {
  const errs = [];
  const str = (v, k) => { if (typeof v !== 'string' || !v) errs.push(`${k} must be a non-empty string`); };
  if (!m || typeof m !== 'object') throw new Error('project.json: not a JSON object');
  if (m.format !== FORMAT) errs.push(`format must be "${FORMAT}"`);
  if (m.version !== FORMAT_VERSION) errs.push(`version must be ${FORMAT_VERSION}`);
  str(m.id, 'id'); str(m.title, 'title');
  if (!KINDS.includes(m.kind)) errs.push(`kind must be one of ${KINDS.join(', ')}`);
  if (!m.source || typeof m.source !== 'object') errs.push('source must be an object');
  else { str(m.source.file, 'source.file'); if (m.source.sha256 && !/^[0-9a-f]{64}$/.test(m.source.sha256)) errs.push('source.sha256 must be 64 hex characters'); }
  if (!m.stage || typeof m.stage !== 'object') errs.push('stage must be an object'); else str(m.stage.selector, 'stage.selector');
  str(m.shell, 'shell');
  if (!Array.isArray(m.assetDirs) || m.assetDirs.some(d => typeof d !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(d) || d === '.' || d === '..'))
    errs.push('assetDirs must be an array of plain folder names');
  if (!m.runtime || typeof m.runtime !== 'object') errs.push('runtime must be an object');
  const patches = m.build && m.build.single && m.build.single.patches;
  if (patches !== undefined) {
    if (!Array.isArray(patches)) errs.push('build.single.patches must be an array');
    else patches.forEach((p, i) => {
      if (!p || typeof p.find !== 'string' || !p.find) errs.push(`build.single.patches[${i}].find must be a non-empty string`);
      if (!p || typeof p.replace !== 'string') errs.push(`build.single.patches[${i}].replace must be a string`);
      if (p && p.count !== undefined && !(Number.isInteger(p.count) && p.count >= 0)) errs.push(`build.single.patches[${i}].count must be an integer >= 0`);
    });
  }
  if (errs.length) throw new Error('project.json is not valid:\n  - ' + errs.join('\n  - '));
  return m;
}

// Load and validate PROJ/project.json. Returns the manifest with a non-enumerable
// `dir` (absolute project folder), so JSON.stringify(manifest) stays clean.
export function loadProject(dir) {
  const abs = resolve(dir || '.');
  const file = join(abs, 'project.json');
  if (!existsSync(file)) throw new Error(`no project.json in ${abs}`);
  let m;
  try { m = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { throw new Error(`project.json: ${e.message}`); }
  validateManifest(m);
  Object.defineProperty(m, 'dir', { value: abs, enumerable: false });
  return m;
}

function readJsonIf(file) {
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, 'utf8'));
}

// Side data that other owners write (ids, provenance, rules). Missing files are normal.
export function loadSideData(project) {
  const dir = project.dir;
  const idsDir = join(dir, project.ids || 'ids');
  const ids = [];
  if (existsSync(idsDir) && statSync(idsDir).isDirectory()) {
    const raw = [];
    for (const f of readdirSync(idsDir).filter(f => f.endsWith('.json')).sort()) {
      const v = JSON.parse(readFileSync(join(idsDir, f), 'utf8'));
      for (const m of Array.isArray(v) ? v : [v]) raw.push({ m, f });
    }
    // With flow.json screenOrder, the order of tux/lib/id-map.mjs: the first map that claims an element
    // wins, so a popup map comes before its page. Without it, file-name order as before.
    const flow = loadFlowOrder(dir);
    if (!(flow && Array.isArray(flow.screenOrder) && flow.screenOrder.length)) ids.push(...raw.map(x => x.m));
    else ids.push(...orderIdMaps(raw, flow, x => ({ file: x.f, screen: (x.m && x.m.screen) || x.f.replace(/\.json$/, ''), shared: x.f.startsWith('_') })).map(x => x.m));
  }
  const provenance = readJsonIf(join(dir, project.provenance || 'provenance.json'));
  const grid = readJsonIf(join(dir, project.rules || 'rules', 'grid.json'));
  return { ids, provenance: provenance === undefined ? null : provenance, grid };
}

export function sha256(buf) { return createHash('sha256').update(buf).digest('hex'); }

// Version string stamped in builds. Read from the tool folder so that a
// release bump needs no code change.
export function toolVersion(toolDir) {
  for (const f of [join(toolDir, 'package.json'), join(toolDir, '..', 'package.json')]) {
    try {
      const v = JSON.parse(readFileSync(f, 'utf8')).version;
      if (v) return `tux ${v}`;
    } catch { /* try the next one */ }
  }
  return 'tux 0.0.0-dev';
}
