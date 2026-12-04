// window.__TUX__: the configuration that the build writes into the page (live-contract.md 6.1).
//
// The config is data from a build: the runtime treats it as untrusted. parseConfig checks each
// field (type, bounds, enum values) and drops a bad part; it never throws.
//
// Trust boundary of expressions. The project gives JavaScript expressions: runtime.ready,
// runtime.stateKey, screens[].when, ids[].when, the steps of states[].setup and .before, expect
// and wait. They are code by design: the project is trusted content of the page itself, like its
// own scripts. Such a value has the type ProjectExpression, and ONLY this module can make one
// (the brand is private). A message from the application can name a state ID (a plain string),
// never an expression: see messages.ts.

import { type Json, type Obj, get, int, isObj, json, list, num, strings, text } from './guards';

declare const expressionBrand: unique symbol;
/** A JavaScript expression of the project. Made only by parseConfig. */
export type ProjectExpression = string & { readonly [expressionBrand]: true };

const EXPR_MAX = 200000;
function expression(v: unknown): ProjectExpression | null {
  // The string is project code (see the header); only its type and size are checked.
  return typeof v === 'string' && v && v.length <= EXPR_MAX ? v as ProjectExpression : null;
}

/** Run a project expression in the page global scope. A failure gives undefined. */
export function evalProject(e: ProjectExpression | null): unknown {
  if (!e) return undefined;
  try { return (0, eval)(e); } catch { return undefined; }
}
/** Run a project expression; a failure throws (state entry needs the error). */
export function runProject(e: ProjectExpression): unknown {
  return (0, eval)(e);
}

/** One step of a state entry, normalized from the project form. */
export type Step =
  | { kind: 'eval'; code: ProjectExpression }
  | { kind: 'advance'; ms: number }
  | { kind: 'key'; key: string }
  | { kind: 'idle'; ms: number }
  | { kind: 'wait'; cond: ProjectExpression; timeout: number }
  | { kind: 'none' };

function step(v: unknown): Step {
  const code = expression(v);
  if (code) return { kind: 'eval', code };
  if (!isObj(v)) return { kind: 'none' };
  // The same order of tests as the reference bridge: advance, key, idle, wait.
  const adv = get(v, 'advance');
  if (typeof adv === 'number') return { kind: 'advance', ms: Number.isFinite(adv) ? Math.max(0, adv) : 0 };
  const key = get(v, 'key');
  if (key) return { kind: 'key', key: String(key).slice(0, 40) };
  const timeout = Number(get(v, 'timeout'));
  if (get(v, 'idle')) return { kind: 'idle', ms: Math.min(timeout || 300, 2000) };
  const cond = expression(get(v, 'wait'));
  if (cond) return { kind: 'wait', cond, timeout: timeout || 10000 };
  return { kind: 'none' };
}
function steps(v: unknown): Step[] { return list(v, 1000).map(step); }

export interface StageConfig {
  selector: string;
  designWidth: number | null;
  designHeight: number | null;
  /** Embed mode: selectors to hide and a style text. */
  chrome: { hide: string[]; css: string };
}
export interface ProjectConfig {
  id: string | null;
  title: string | null;
  stage: StageConfig;
  runtime: { ready: ProjectExpression | null; stateKey: ProjectExpression | null };
  /** project.overlay.interactive: a CSS selector that replaces the coverage heuristic. */
  interactive: string | null;
  /** Older builds put the grid here. */
  grid: unknown;
}
export interface StateConfig {
  id: string;
  title: string;
  screen: string | null;
  setup: Step[];
  /** Own "before" steps: they replace stateDefaults.before. */
  before: Step[] | null;
  settleMs: number | null;
  expect: ProjectExpression | null;
}
export interface ScreenConfig {
  id: string;
  title: string;
  default: string | null;
  states: string[];
  keys: string[];
  when: ProjectExpression | null;
}
export interface IdEntry { id: string; selector: string; component: string | null }
/** when: an expression; 'always' for an absent `when`; 'shared' for true / "true" (tried last); 'never'. */
export type MapWhen = { kind: 'expr'; expr: ProjectExpression } | { kind: 'always' } | { kind: 'shared' } | { kind: 'never' };
export interface IdMapConfig { screen: string | null; when: MapWhen; elements: IdEntry[] }
export interface ProvRule { provenance: string; hint: string | null; standsFor: string | null; match: string | null; selector: string | null }
export interface ProvenanceConfig { assets: ProvRule[]; elements: ProvRule[] }
export interface ComponentProp { name: string; kind: 'text' | 'image'; selector: string | null }
export interface ComponentConfig { id: string; title: string; template: string; props: ComponentProp[] }
export interface Token { name: string; value: string }
export interface TokensConfig { color: Token[]; fontSize: Token[]; radius: Token[]; fontFamily: Token[] }

export interface TuxConfig {
  project: ProjectConfig;
  ids: IdMapConfig[];
  provenance: ProvenanceConfig;
  grid: unknown;
  states: StateConfig[];
  stateDefaults: { before: Step[]; settleMs: number };
  screens: ScreenConfig[];
  screenOrder: string[];
  overrides: { revision: number | null; records: unknown[] } | null;
  components: ComponentConfig[];
  tokens: TokensConfig | null;
  /** The live API base: a same-origin path. */
  service: { base: string } | null;
  build: Json;
  /** Single-file builds: blob URL -> asset path. */
  assetMap: { [url: string]: string };
}

const SEL_MAX = 2000;
const ID_MAX = 300;

function prov(v: unknown, kind: 'match' | 'selector'): ProvRule | null {
  if (!isObj(v)) return null;
  const key = text(get(v, kind), SEL_MAX);
  const value = text(get(v, 'provenance'), 60);
  if (key === null || value === null) return null;
  return { provenance: value, hint: text(get(v, 'hint'), 2000), standsFor: text(get(v, 'standsFor'), 2000),
    match: kind === 'match' ? key : null, selector: kind === 'selector' ? key : null };
}
/** Parse a provenance document (config or service). Bad rules are dropped. */
export function parseProvenance(v: unknown): ProvenanceConfig {
  const o = isObj(v) ? v : {};
  const assets: ProvRule[] = [], elements: ProvRule[] = [];
  for (const r of list(get(o, 'assets'), 5000)) { const p = prov(r, 'match'); if (p) assets.push(p); }
  for (const r of list(get(o, 'elements'), 5000)) { const p = prov(r, 'selector'); if (p) elements.push(p); }
  return { assets, elements };
}
function tokenList(v: unknown): Token[] {
  const out: Token[] = [];
  for (const t of list(v, 600)) {
    if (!isObj(t)) continue;
    const name = text(get(t, 'name'), 120), value = text(get(t, 'value'), 120);
    if (name && value !== null && !/[\x00-\x1f\x7f<>{}]/.test(name) && !/url\(|expression|@import|[<>{};\\]|\/\*|[\x00-\x1f\x7f]/i.test(value)) out.push({ name, value });
  }
  return out;
}
function mapWhen(o: Obj): MapWhen {
  if (!Object.prototype.hasOwnProperty.call(o, 'when') || o['when'] === undefined) return { kind: 'always' };
  const w = o['when'];
  if (w === true || w === 'true') return { kind: 'shared' };
  const e = expression(w);
  return e ? { kind: 'expr', expr: e } : { kind: 'never' };
}

/** Parse window.__TUX__ (or any value). Never throws; a missing or bad field gets its default. */
export function parseConfig(raw: unknown): TuxConfig {
  const o = isObj(raw) ? raw : {};
  const p = isObj(get(o, 'project')) ? get(o, 'project') as Obj : {};
  const st = isObj(get(p, 'stage')) ? get(p, 'stage') as Obj : {};
  const rt = isObj(get(p, 'runtime')) ? get(p, 'runtime') as Obj : {};
  const ov = isObj(get(p, 'overlay')) ? get(p, 'overlay') as Obj : {};
  const chromeRaw = get(st, 'chrome');
  const chrome = Array.isArray(chromeRaw) ? { hide: strings(chromeRaw, 200, SEL_MAX), css: '' }
    : isObj(chromeRaw) ? { hide: strings(get(chromeRaw, 'hide'), 200, SEL_MAX), css: text(get(chromeRaw, 'css'), 20000) || '' } : { hide: [], css: '' };
  const selector = text(get(st, 'selector'), SEL_MAX);
  const project: ProjectConfig = {
    id: text(get(p, 'id'), ID_MAX),
    title: text(get(p, 'title'), 500),
    stage: { selector: selector || 'body', designWidth: num(get(st, 'designWidth'), 1, 100000), designHeight: num(get(st, 'designHeight'), 1, 100000), chrome },
    runtime: { ready: expression(get(rt, 'ready')), stateKey: expression(get(rt, 'stateKey')) },
    interactive: text(get(ov, 'interactive'), SEL_MAX),
    grid: get(p, 'grid'),
  };

  const ids: IdMapConfig[] = [];
  for (const m of list(get(o, 'ids'), 2000)) {
    if (!isObj(m) || !Array.isArray(get(m, 'elements'))) continue;
    const elements: IdEntry[] = [];
    for (const e of list(get(m, 'elements'), 20000)) {
      if (!isObj(e)) continue;
      const id = text(get(e, 'id'), ID_MAX), sel = text(get(e, 'selector'), SEL_MAX);
      if (id && sel) elements.push({ id, selector: sel, component: text(get(e, 'component'), 200) || null });
    }
    ids.push({ screen: text(get(m, 'screen'), ID_MAX), when: mapWhen(m), elements });
  }

  const states: StateConfig[] = [];
  for (const s of list(get(o, 'states'), 10000)) {
    if (!isObj(s)) continue;
    const id = text(get(s, 'id'), ID_MAX);
    if (!id) continue;
    states.push({ id, title: text(get(s, 'title'), 500) || '', screen: text(get(s, 'screen'), ID_MAX),
      setup: steps(get(s, 'setup')), before: Array.isArray(get(s, 'before')) ? steps(get(s, 'before')) : null,
      settleMs: num(get(s, 'settleMs'), 0, 600000), expect: expression(get(s, 'expect')) });
  }
  const dRaw = isObj(get(o, 'stateDefaults')) ? get(o, 'stateDefaults') as Obj : {};
  const stateDefaults = { before: steps(get(dRaw, 'before')), settleMs: num(get(dRaw, 'settleMs'), 0, 600000) || 0 };

  const screens: ScreenConfig[] = [];
  for (const s of list(get(o, 'screens'), 5000)) {
    if (!isObj(s)) continue;
    const id = text(get(s, 'id'), ID_MAX);
    if (!id) continue;
    screens.push({ id, title: text(get(s, 'title'), 500) || id, default: text(get(s, 'default'), ID_MAX),
      states: strings(get(s, 'states'), 10000, ID_MAX), keys: strings(get(s, 'keys'), 10000, 2000), when: expression(get(s, 'when')) });
  }

  const ovr = get(o, 'overrides');
  const overrides = isObj(ovr) ? { revision: int(get(ovr, 'revision'), 0, Number.MAX_SAFE_INTEGER), records: list(get(ovr, 'records'), 2000) } : null;

  const components: ComponentConfig[] = [];
  for (const c of list(get(o, 'components'), 1000)) {
    if (!isObj(c)) continue;
    const id = text(get(c, 'id'), 120), template = text(get(c, 'template'), 65536);
    if (!id || template === null) continue;
    const props: ComponentProp[] = [];
    for (const pr of list(get(c, 'props'), 20)) {
      if (!isObj(pr)) continue;
      const name = text(get(pr, 'name'), 40), kind = get(pr, 'kind');
      if (name && (kind === 'text' || kind === 'image')) props.push({ name, kind, selector: text(get(pr, 'selector'), 200) });
    }
    components.push({ id, title: text(get(c, 'title'), 200) || id, template, props });
  }

  const tk = get(o, 'tokens');
  const tokens: TokensConfig | null = isObj(tk) ? { color: tokenList(get(tk, 'color')), fontSize: tokenList(get(tk, 'fontSize')), radius: tokenList(get(tk, 'radius')), fontFamily: tokenList(get(tk, 'fontFamily')) } : null;

  // The overlay sends the session key with each call to the service: the base must be a path on
  // this origin, never another host ("//host" is a host).
  const svc = get(o, 'service');
  const base = isObj(svc) ? text(get(svc, 'base'), 500) : null;
  const service = base && /^\/(?![/\\])[\x21-\x7e]*$/.test(base) ? { base: base.replace(/\/+$/, '') } : null;

  const assetMap: { [url: string]: string } = {};
  const am = get(o, 'assetMap');
  if (isObj(am)) for (const k of Object.keys(am).slice(0, 100000)) { const v = text(am[k], 2000); if (v !== null && k.length <= 2000) assetMap[k] = v; }

  return {
    project, ids, provenance: parseProvenance(get(o, 'provenance')), grid: get(o, 'grid'), states, stateDefaults, screens,
    screenOrder: strings(get(o, 'screenOrder'), 5000, ID_MAX), overrides, components, tokens, service,
    build: json(get(o, 'build') === undefined ? null : get(o, 'build')), assetMap,
  };
}
