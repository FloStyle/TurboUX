// Service client of the overlay (OVERLAY.md "Service mode"): the live API of the application
// server, same origin. The session key comes from GET /api/session and goes in the header
// X-TurboUX-Key (the service also reads the older X-TurboUI-Key). A 401 reads the key again once.
//
// Every answer is data from the network: callers check its shape before use.

import { SERVICE } from './ctx';
import { get, isObj } from '../guards';

export class HttpError extends Error {
  constructor(message: string, readonly status: number, readonly body: unknown = null) { super(message); }
}
export interface Svc {
  key: string | null;
  /** The base text of the last error ('' when the last call passed). */
  error: string;
  lastPoll: number;
  polling: boolean;
  provRev: number | null;
  ovrRev: number;
  ovrBusy: boolean;
  lastOvrPoll: number;
}
export const svc: Svc | null = SERVICE ? { key: null, error: '', lastPoll: 0, polling: false, provRev: null, ovrRev: 0, ovrBusy: false, lastOvrPoll: 0 } : null;

/** Called when the error line changes (the panel renders again). */
export const svcHooks = { changed: (): void => undefined, pendingComments: (): number => 0 };

async function sessionKey(s: Svc, force = false): Promise<string> {
  if (s.key && !force) return s.key;
  const r = await fetch(new URL('/api/session', location.href).href, { cache: 'no-store' });
  if (!r.ok) throw new HttpError('session', r.status);
  const j: unknown = await r.json();
  const key = isObj(j) ? get(j, 'key') : null;
  s.key = typeof key === 'string' && key.length <= 4096 ? key : null;
  return s.key || '';
}
/** A call to the live API. Resolves with the parsed JSON body (or null); rejects with HttpError or a network error. */
export async function api(method: 'GET' | 'POST', path: string, body?: unknown, retried = false): Promise<unknown> {
  if (!svc || !SERVICE) throw new Error('no service');
  const key = await sessionKey(svc);
  const headers: { [k: string]: string } = { 'X-TurboUX-Key': key };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const init: RequestInit = { method, cache: 'no-store', headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await fetch(SERVICE + path, init);
  if (r.status === 401 && !retried) { svc.key = null; return api(method, path, body, true); }
  const t = await r.text();
  let j: unknown = null;
  try { j = t ? JSON.parse(t) as unknown : null; } catch { j = null; }
  if (!r.ok) {
    const err = isObj(j) ? get(j, 'error') : null;
    throw new HttpError(typeof err === 'string' && err ? err.slice(0, 400) : 'HTTP ' + r.status, r.status, j);
  }
  return j;
}
/** A route answers the file content plus its revision; accept { data: ... } too. */
export function bodyOf(j: unknown): unknown {
  if (!isObj(j)) return j;
  const d = get(j, 'data');
  return isObj(d) ? d : j;
}
export function revOf(j: unknown): number | null {
  if (!isObj(j)) return null;
  const r = get(j, 'revision');
  if (typeof r === 'number' && Number.isFinite(r)) return r;
  const d = get(j, 'data');
  const dr = isObj(d) ? get(d, 'revision') : null;
  return typeof dr === 'number' && Number.isFinite(dr) ? dr : null;
}
export function statusOf(e: unknown): number { return e instanceof HttpError ? e.status : 0; }
export function svcOk(): void { if (svc && svc.error) { svc.error = ''; svcHooks.changed(); } }
export function svcFail(e: unknown, what: string): void {
  if (!svc) return;
  svc.error = what + ': ' + (e instanceof HttpError ? e.message : 'the server does not answer');
  svcHooks.changed();
}
/**
 * The error line: the last error and, while comments wait in this browser, their count. The count
 * is read now, so the line is right whatever call failed first.
 */
export function errorText(): string {
  if (!svc || !svc.error) return '';
  const n = svcHooks.pendingComments();
  return svc.error + (n ? '. ' + n + ' comment(s) kept in this browser, sent again later.' : '');
}
