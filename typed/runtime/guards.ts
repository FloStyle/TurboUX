// Small type guards for data from outside the runtime (build config, messages, storage, HTTP).
// Each guard checks the type and the bounds; a value that fails is never used.

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Obj = { [k: string]: unknown };

export function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
/** The own property k of o, or undefined (never a value from the prototype chain). */
export function get(o: Obj, k: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
}
/** A string of at most max characters, else null. */
export function text(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.length <= max ? v : null;
}
/** A finite number in [min, max], else null. */
export function num(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;
}
/** An integer in [min, max], else null. */
export function int(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null;
}
/** The first max items of an array (an absent or wrong value gives []). */
export function list(v: unknown, max: number): unknown[] {
  return Array.isArray(v) ? v.slice(0, max) : [];
}
/** The strings of an array, each at most maxLen characters, at most max items. */
export function strings(v: unknown, max: number, maxLen: number): string[] {
  const out: string[] = [];
  for (const x of list(v, max)) if (typeof x === 'string' && x.length <= maxLen) out.push(x);
  return out;
}
/** A deep copy of JSON data, bounded in depth and size; other values give null. */
export function json(v: unknown, depth = 8, budget = { n: 20000 }): Json {
  if (--budget.n < 0 || depth < 0) return null;
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (Array.isArray(v)) return v.slice(0, 10000).map(x => json(x, depth - 1, budget));
  if (isObj(v)) {
    const out: { [k: string]: Json } = {};
    for (const k of Object.keys(v).slice(0, 1000)) { const x = v[k]; if (x !== undefined) out[k] = json(x, depth - 1, budget); }
    return out;
  }
  return null;
}
