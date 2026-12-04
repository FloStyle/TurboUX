// The override records of the overlay (Edit mode), with undo and redo.
//
// Base list: the server list (service) or the build list. Local changes: a write queue (service,
// kept until the server takes it) or a map id -> record | null (no service). Every record that
// comes from the config, the storage or the server is validated (records.ts) before use.

import { CFG, live, load, O, post, save, clone } from './ctx';
import { api, bodyOf, revOf, statusOf, svc, svcFail, svcOk } from './service';
import { recordHook } from './page';
import { toast } from './ui';
import { type OverrideRecord, validateRecord, isRecordObject } from '../records';
import { get, isObj } from '../guards';

export interface WriteOp { upsert?: OverrideRecord[]; remove?: string[] }
/** Undo entries and queued writes are bounded: an old entry goes first. */
const UNDO_MAX = 200;
const QUEUE_MAX = 500;
const KEEP = { keepId: true };

function validList(v: unknown): OverrideRecord[] {
  const out: OverrideRecord[] = [];
  if (Array.isArray(v)) for (const r of v.slice(0, 2000)) { const x = validateRecord(r, KEEP); if (x.ok) out.push(x.record); }
  return out;
}
function validOp(v: unknown): WriteOp | null {
  if (!isObj(v)) return null;
  const op: WriteOp = {};
  const up = get(v, 'upsert'), rm = get(v, 'remove');
  if (up !== undefined) { const l = validList(up); if (!Array.isArray(up) || l.length !== up.length) return null; op.upsert = l; }
  if (rm !== undefined) { if (!Array.isArray(rm) || !rm.every(x => typeof x === 'string' && x.length <= 200)) return null; op.remove = rm as string[]; }
  return op.upsert || op.remove ? op : null;
}

const cfgOvr: OverrideRecord[] = CFG.overrides ? validList(CFG.overrides.records) : [];
const ST = {
  base: cfgOvr.slice(),
  queue: [] as WriteOp[],
  local: new Map<string, OverrideRecord | null>(),
  /** A record shown during a drag, not stored. */
  preview: null as OverrideRecord | null,
  undo: [] as { id: string; before: OverrideRecord | null; after: OverrideRecord | null }[],
  redo: [] as { id: string; before: OverrideRecord | null; after: OverrideRecord | null }[],
  lastPushed: '',
};
if (svc) {
  svc.ovrRev = CFG.overrides && CFG.overrides.revision !== null ? CFG.overrides.revision : 0;
  const q = load('ovrQueue', []);
  if (Array.isArray(q)) for (const x of q.slice(0, QUEUE_MAX)) { const op = validOp(x); if (op) ST.queue.push(op); }
} else {
  const l = load('overrides', {});
  if (isRecordObject(l)) for (const id of Object.keys(l).slice(0, 2000)) {
    const r = l[id];
    if (r === null) ST.local.set(id, null);
    else { const v = validateRecord(r, KEEP); if (v.ok && v.record.id === id) ST.local.set(id, v.record); }
  }
}
function saveLocal(): void { const o: { [id: string]: OverrideRecord | null } = {}; ST.local.forEach((r, id) => { o[id] = r; }); save('overrides', o); }

function applyOp(list0: OverrideRecord[], op: WriteOp): OverrideRecord[] {
  let list = list0;
  for (const id of op.remove || []) list = list.filter(r => r.id !== id);
  for (const r of op.upsert || []) {
    const i = list.findIndex(x => x.id === r.id);
    if (i >= 0) list[i] = r; else list.push(r);
  }
  return list;
}
/** The records as the page shows them: base list, then local changes, then the drag preview. */
export function effective(): OverrideRecord[] {
  let list = ST.base.slice();
  if (svc) for (const op of ST.queue) list = applyOp(list, op);
  else ST.local.forEach((r, id) => { list = applyOp(list, r ? { upsert: [r] } : { remove: [id] }); });
  if (ST.preview) list = applyOp(list, { upsert: [ST.preview] });
  return list;
}
export function queued(): number { return ST.queue.length; }
export function hasPreview(): boolean { return !!ST.preview; }
export function setPreview(r: OverrideRecord | null): void { ST.preview = r; }
export function previewRecord(): OverrideRecord | null { return ST.preview; }

/** Give the records to the bridge (it applies them). force: also when they did not change. */
export function pushOverrides(force = false): void {
  const l = live(); if (!l) return;
  const list = effective();
  const s = JSON.stringify(list);
  if (!force && s === ST.lastPushed) return;
  ST.lastPushed = s;
  l.overrides.set(list, svc ? svc.ovrRev : undefined);
  O.dirty = true;
}
export function findRecord(id: string): OverrideRecord | null { return effective().find(r => r.id === id) || null; }
recordHook.find = id => { const r = findRecord(id); return r && r.op === 'insert' ? { component: r.component, screen: r.screen } : null; };

/** Read the server list (service mode); then send the queued writes. */
export function loadOverrides(): Promise<void> {
  const s = svc;
  if (!s || s.ovrBusy) return Promise.resolve();
  s.lastOvrPoll = Date.now();
  return api('GET', '/overrides').then(j => {
    const d = bodyOf(j);
    if (!s.ovrBusy && !ST.preview) {
      const recs = isObj(d) ? get(d, 'records') : null;
      ST.base = Array.isArray(recs) ? validList(recs) : [];
      const r = revOf(j); if (r !== null) s.ovrRev = r;
      pushOverrides();
    }
    svcOk(); O.panelDirty = true;
    return flushOverrides();
  }).catch((e: unknown) => { svcFail(e, 'Overrides'); });
}
function flushOverrides(tries = 0): Promise<void> {
  const s = svc;
  if (!s || s.ovrBusy || !ST.queue.length) return Promise.resolve();
  s.ovrBusy = true;
  const op = ST.queue[0];
  if (!op) { s.ovrBusy = false; return Promise.resolve(); }
  // author: the journal names the user also for a remove (an upsert carries it in the record).
  const bodyOut: { [k: string]: unknown } = { expectedRevision: s.ovrRev };
  if (O.author) bodyOut['author'] = O.author;
  if (op.upsert) bodyOut['upsert'] = op.upsert;
  if (op.remove) bodyOut['remove'] = op.remove;
  return api('POST', '/overrides', bodyOut).then(j => {
    const r = revOf(j);
    s.ovrRev = r !== null ? r : s.ovrRev + 1;
    ST.base = applyOp(ST.base.slice(), op);
    ST.queue.shift(); save('ovrQueue', ST.queue);
    s.ovrBusy = false; svcOk();
    post({ tux: 'changed', what: 'overrides' });
    return flushOverrides();
  }, (e: unknown) => {
    s.ovrBusy = false;
    const st = statusOf(e);
    // Stale revision: read the server list and send the same upsert again (one record per target).
    if (st === 409 && tries < 3) return api('GET', '/overrides').then(j => {
      const d = bodyOf(j);
      const recs = isObj(d) ? get(d, 'records') : null;
      if (Array.isArray(recs)) ST.base = validList(recs);
      const r = revOf(j); if (r !== null) s.ovrRev = r;
      return flushOverrides(tries + 1);
    });
    if (st >= 400 && st < 500 && st !== 409) {
      // The server refused the record: drop it, show why.
      ST.queue.shift(); save('ovrQueue', ST.queue); pushOverrides();
      toast('Override refused: ' + (e instanceof Error ? e.message : String(e)));
    }
    svcFail(e, 'Overrides');
    return undefined;
  });
}
function writeOp(op: WriteOp): void {
  if (svc) {
    ST.queue.push(op);
    if (ST.queue.length > QUEUE_MAX) ST.queue.splice(1, ST.queue.length - QUEUE_MAX);
    save('ovrQueue', ST.queue); void flushOverrides();
  } else {
    for (const id of op.remove || []) { if (cfgOvr.some(r => r.id === id)) ST.local.set(id, null); else ST.local.delete(id); }
    for (const r of op.upsert || []) ST.local.set(r.id, r);
    saveLocal();
    post({ tux: 'changed', what: 'overrides' });
  }
  pushOverrides();
}
/** One record per target and state scope. A "set" record with no CSS and no text is removed. */
export function commitRecord(id: string, before: OverrideRecord | null, after0: OverrideRecord | null, fromUndo = false): void {
  let after = after0;
  if (after && after.op !== 'insert' && !Object.keys(after.css).length && typeof after.text !== 'string') after = null;
  if (after) { const v = validateRecord(after, KEEP); if (!v.ok) { toast('Override not valid: ' + v.errors.join('; ')); pushOverrides(true); return; } after = v.record; }
  if (JSON.stringify(before) === JSON.stringify(after)) { pushOverrides(true); return; }
  writeOp(after ? { upsert: [after] } : { remove: [id] });
  if (!fromUndo) {
    ST.undo.push({ id, before, after });
    if (ST.undo.length > UNDO_MAX) ST.undo.shift();
    ST.redo = [];
  }
  O.panelDirty = true;
}
export function undo(): void {
  const u = ST.undo.pop(); if (!u) { toast('Nothing to undo'); return; }
  ST.redo.push(u); commitRecord(u.id, u.after, u.before, true); toast('Undo');
}
export function redo(): void {
  const u = ST.redo.pop(); if (!u) { toast('Nothing to redo'); return; }
  ST.undo.push(u); commitRecord(u.id, u.before, u.after, true); toast('Redo');
}
/** Merge records of an imported feedback file (no service): a record that is here stays. */
export function importRecords(list: unknown): void {
  for (const r of validList(list)) if (!findRecord(r.id)) ST.local.set(r.id, r);
  saveLocal(); pushOverrides();
}
export function reloadOverrides(): void { if (svc) void loadOverrides(); else pushOverrides(true); }
export { clone };
