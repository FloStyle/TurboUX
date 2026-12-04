// Project facts for the golden runner: read PROJ/project.json when it exists,
// and let flags replace each value (so the runner works before the manifest exists).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseSize } from './args.mjs';

// Defaults when neither project.json nor a flag gives a value. Generic values only.
export const DEFAULTS = {
  stage: 'body',
  design: [1920, 1080],
  viewport: null, // null = start at the design size, then fit (see golden-capture fitViewport)
  ready: "document.readyState === 'complete'",
  stateKey: null,
  clock: '2026-12-01T12:00:00Z',
  seed: 1,
  settleMs: 400,
  locale: 'en-US',
  timezone: 'UTC',
};

export function loadProject(projectDir) {
  if (!projectDir) return null;
  const f = join(projectDir, 'project.json');
  if (!existsSync(f)) return null;
  return JSON.parse(readFileSync(f, 'utf8'));
}

// flags: parsed CLI flags. Returns one flat config object.
export function resolveConfig(flags = {}, cwd = process.cwd()) {
  const projectDir = flags.project ? resolve(cwd, String(flags.project)) : null;
  const p = loadProject(projectDir) || {};
  const rt = p.runtime || {};
  const stage = p.stage || {};
  const cfg = { ...DEFAULTS, projectDir, project: p.id ? { id: p.id, title: p.title } : null };
  if (stage.selector) cfg.stage = stage.selector;
  if (stage.designWidth && stage.designHeight) cfg.design = [stage.designWidth, stage.designHeight];
  if (p.viewport && p.viewport.width) cfg.viewport = [p.viewport.width, p.viewport.height];
  if (rt.ready) cfg.ready = rt.ready;
  if (rt.stateKey) cfg.stateKey = rt.stateKey;
  if (rt.clock) cfg.clock = rt.clock;
  if (rt.seed != null) cfg.seed = rt.seed;
  if (p.source && p.source.file) cfg.sourceFile = p.source.file;
  cfg.statesFile = projectDir ? join(projectDir, typeof p.states === 'string' ? p.states : 'states.json') : null;
  // Flags win over the manifest.
  if (typeof flags.stage === 'string') cfg.stage = flags.stage;
  if (flags.design) { const s = parseSize(flags.design); if (!s) throw new Error(`bad --design "${flags.design}" (use 1920x1080)`); cfg.design = s; }
  if (flags.viewport) { const s = parseSize(flags.viewport); if (!s) throw new Error(`bad --viewport "${flags.viewport}"`); cfg.viewport = s; }
  if (typeof flags.ready === 'string') cfg.ready = flags.ready;
  if (typeof flags['state-key'] === 'string') cfg.stateKey = flags['state-key'];
  if (typeof flags.clock === 'string') cfg.clock = flags.clock;
  if (flags.seed !== undefined && flags.seed !== true) cfg.seed = Number(flags.seed);
  if (typeof flags.states === 'string') cfg.statesFile = resolve(cwd, flags.states);
  if (typeof flags.locale === 'string') cfg.locale = flags.locale;
  if (typeof flags.timezone === 'string') cfg.timezone = flags.timezone;
  cfg.fit = flags.fit !== false;
  if (Number.isNaN(Date.parse(cfg.clock))) throw new Error(`bad clock "${cfg.clock}"`);
  return cfg;
}

// states.json -> { defaults, states }. Validates the parts the runner depends on.
export function loadStates(file) {
  if (!file || !existsSync(file)) throw new Error(`states file not found: ${file || '(none: give --project or --states)'}`);
  const j = JSON.parse(readFileSync(file, 'utf8'));
  return normalizeStates(j);
}

export function normalizeStates(j) {
  if (!j || !Array.isArray(j.states)) throw new Error('states.json: "states" must be an array');
  const defaults = { settleMs: DEFAULTS.settleMs, before: [], ...(j.defaults || {}) };
  const seen = new Set();
  const states = j.states.map((s, i) => {
    if (!s || typeof s.id !== 'string' || !/^[A-Za-z0-9._-]+$/.test(s.id)) throw new Error(`states.json: state ${i} has a bad id (letters, digits, . _ - only): ${s && s.id}`);
    if (seen.has(s.id)) throw new Error(`states.json: duplicate id ${s.id}`);
    seen.add(s.id);
    const setup = s.setup == null ? [] : Array.isArray(s.setup) ? s.setup : [s.setup];
    for (const step of setup) checkStep(step, s.id);
    const before = s.before === undefined ? defaults.before : s.before;
    for (const step of before) checkStep(step, s.id);
    return {
      ...s,
      setup,
      before,
      settleMs: s.settleMs ?? defaults.settleMs,
      mask: s.mask || [],
      pixel: s.pixel !== false,
      tolerance: Number(s.tolerance ?? defaults.tolerance ?? 0),
      maxPixels: Number(s.maxPixels ?? defaults.maxPixels ?? 0),
    };
  });
  return { version: j.version || 1, defaults, states };
}

// A setup step is a JS string, or one of: {advance: ms}, {key: name}, {wait: expr, timeout?}, {idle: true}.
function checkStep(step, id) {
  if (typeof step === 'string') return;
  if (step && typeof step === 'object' && (typeof step.advance === 'number' || typeof step.key === 'string' || typeof step.wait === 'string' || step.idle === true)) return;
  throw new Error(`states.json: state ${id} has a bad setup step: ${JSON.stringify(step)}`);
}

export function selectStates(states, only) {
  if (!only || !only.length) return states;
  const want = new Set(only);
  const out = states.filter(s => want.has(s.id) || only.some(o => o.endsWith('*') && s.id.startsWith(o.slice(0, -1))));
  const missing = only.filter(o => !o.endsWith('*') && !states.some(s => s.id === o));
  if (missing.length) throw new Error(`unknown state id(s): ${missing.join(', ')}`);
  return out;
}
