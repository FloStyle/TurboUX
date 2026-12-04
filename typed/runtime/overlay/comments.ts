// Comments (OVERLAY.md "Comments"), the feedback file, and the provenance writes of the service.

import { CFG, EMBED, O, PROJECT, type Comment, asComments, load, post, save } from './ctx';
import { activeMaps, query, resolve, stageEl } from './page';
import { setProvenanceFrom } from './facts';
import { api, bodyOf, revOf, statusOf, svc, svcFail, svcHooks, svcOk, errorText } from './service';
import { effective, importRecords } from './store';
import { toast } from './ui';
import { type Json, get, isObj, json } from '../guards';

const MAX_PENDING = 500;
const localComments: Comment[] = asComments(load('comments', []));
let srvComments: Comment[] = [];
// Comments that the server did not take yet (service mode): kept in the browser, sent again.
const pending: Comment[] = svc ? asComments(load('pending', [])) : [];
let comments: Comment[] = localComments;
svcHooks.pendingComments = () => pending.length;

export function allComments(): Comment[] { return comments; }
export function pendingCount(): number { return pending.length; }
export { errorText };

export function cNum(c: Comment): number { const n = c['n']; return typeof n === 'number' && Number.isFinite(n) ? n : 0; }
export function cStr(c: Comment, k: string): string { const v = c[k]; return typeof v === 'string' ? v : ''; }

function rebuildComments(): void {
  if (!svc) return;
  comments = srvComments.concat(pending.map(c => ({ ...c, pending: true })));
}
rebuildComments();

function flushPending(): Promise<void> {
  const c = pending[0];
  if (!c) return Promise.resolve();
  return api('POST', '/feedback', { action: 'add', comment: c, author: cStr(c, 'author') || O.author }).then(() => {
    pending.shift(); save('pending', pending);
    post({ tux: 'changed', what: 'feedback' });
    return flushPending();
  });
}
/** Send the waiting comments, then read the comment list of the server. */
export function pollFeedback(): void {
  const s = svc;
  if (!s || s.polling) return;
  s.polling = true; s.lastPoll = Date.now();
  flushPending().then(() => api('GET', '/feedback')).then(j => {
    const d = bodyOf(j);
    const list = isObj(d) ? get(d, 'comments') : d;
    srvComments = asComments(Array.isArray(list) ? list.filter(Boolean) : []);
    svcOk(); rebuildComments(); O.panelDirty = true;
  }).catch((e: unknown) => { svcFail(e, 'Comments'); rebuildComments(); }).then(() => { s.polling = false; }, () => { s.polling = false; });
}
function commentAction(c: Comment, action: 'resolve' | 'reopen' | 'delete'): void {
  if (!svc || c['pending']) {
    if (svc) { // not on the server yet: change the local copy
      const p = pending.find(x => x['uid'] === c['uid']);
      if (p) { if (action === 'delete') pending.splice(pending.indexOf(p), 1); else p['status'] = action === 'resolve' ? 'done' : 'open'; save('pending', pending); rebuildComments(); }
    }
    return;
  }
  const ref = cStr(c, 'uid') || cStr(c, 'id') || String(cNum(c));
  api('POST', '/feedback', { action, commentId: ref, author: O.author || 'anonymous' })
    .then(() => { svcOk(); post({ tux: 'changed', what: 'feedback' }); pollFeedback(); })
    .catch((e: unknown) => { svcFail(e, 'Comment not changed'); toast(errorText()); });
}

// ---------------------------------------------------------------- provenance (service)
export function loadProvenance(): Promise<void> {
  const s = svc;
  if (!s) return Promise.resolve();
  return api('GET', '/provenance').then(j => { s.provRev = revOf(j); setProvenanceFrom(bodyOf(j)); svcOk(); O.panelDirty = true; })
    .catch((e: unknown) => { svcFail(e, 'Provenance'); });
}
export function saveProvenance(target: { match: string } | { selector: string | null }, value: string, note: string): void {
  const s = svc;
  if (!s) return;
  if (!O.author) { toast('Write your name first'); return; }
  api('POST', '/provenance', { expectedRevision: s.provRev, target, provenance: value, note: note || '', reviewer: O.author })
    .then(() => { toast('Provenance saved'); post({ tux: 'changed', what: 'provenance' }); return loadProvenance(); })
    .catch((e: unknown) => {
      if (statusOf(e) === 409) { toast('Provenance changed on the server. It is read again: check, then save again.'); void loadProvenance(); }
      else { svcFail(e, 'Provenance not saved'); toast(errorText()); }
    });
}

// ---------------------------------------------------------------- comments of the page
export function nextN(): number { return comments.reduce((m, c) => Math.max(m, cNum(c)), 0) + 1; }
function uid(): string { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
/** Add a comment on an element. Service: kept in the browser first, so it is never lost. */
export function addCommentRecord(c: Comment): void {
  if (svc) {
    pending.push(c);
    if (pending.length > MAX_PENDING) pending.splice(0, pending.length - MAX_PENDING);
    save('pending', pending); rebuildComments(); pollFeedback();
  } else { localComments.push(c); save('comments', localComments); }
}
export function newComment(fields: { elementId: string; idSource: string; selector: string | null; stateKey: string; rect: Json }, text: string): Comment {
  return { n: nextN(), elementId: fields.elementId, idSource: fields.idSource, selector: fields.selector, stateKey: fields.stateKey, rect: fields.rect,
    viewport: [innerWidth, innerHeight], text, status: 'open', createdAt: new Date().toISOString(), author: O.author, uid: uid() };
}
export function feedbackDoc(): { [k: string]: Json } {
  const doc: { [k: string]: Json } = { format: 'turboux-feedback', version: 1, project: PROJECT.id || null, build: CFG.build === null ? {} : CFG.build,
    author: O.author || 'anonymous', exportedAt: new Date().toISOString(),
    comments: comments.map(c => { const x: Comment = { ...c }; delete x['pending']; return x; }) };
  // Without a server the Edit records live in this browser: the export carries them.
  if (!svc) doc['overrides'] = json(effective());
  return doc;
}
export function exportComments(rootEl: Node): void {
  const doc = feedbackDoc();
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (PROJECT.id || 'page') + '-feedback-' + (O.author || 'anonymous').replace(/[^\w-]+/g, '_') + '-' + String(doc['exportedAt']).slice(0, 10) + '.json';
  rootEl.appendChild(a); a.click(); a.remove();
  const href = a.href;
  window.setTimeout(() => { URL.revokeObjectURL(href); }, 5000);
}
// Merge: a comment that is already here (same uid, or same author + time + text) is not added twice.
export function mergeComments(doc: unknown): number {
  if (!isObj(doc) || doc['format'] !== 'turboux-feedback' || doc['version'] !== 1 || !Array.isArray(doc['comments'])) throw new Error('not a turboux-feedback v1 file');
  const project = doc['project'];
  if (typeof project === 'string' && project && PROJECT.id && project !== PROJECT.id && !confirm('This file is for project "' + project + '", not "' + PROJECT.id + '". Import anyway?')) return 0;
  const sig = (c: Comment): string => cStr(c, 'uid') || [cStr(c, 'author'), cStr(c, 'createdAt'), cStr(c, 'text')].join('|');
  const have = new Set(comments.map(sig));
  let added = 0;
  const docAuthor = typeof doc['author'] === 'string' ? doc['author'] : '';
  for (const c of asComments(doc['comments'])) {
    const cc: Comment = { ...(json(c) as Comment), author: cStr(c, 'author') || docAuthor };
    if (have.has(sig(cc))) continue;
    if (comments.some(x => cNum(x) === cNum(cc)) || !cNum(cc)) cc['n'] = nextN();
    if (svc) { pending.push(cc); rebuildComments(); } else { localComments.push(cc); comments = localComments; }
    have.add(sig(cc)); added++;
  }
  if (svc) { save('pending', pending); pollFeedback(); } else save('comments', localComments);
  if (!svc && Array.isArray(doc['overrides'])) importRecords(doc['overrides']);
  return added;
}
export function findComment(ref: string | null): Comment | undefined {
  return comments.find(c => String(cStr(c, 'uid') || cNum(c)) === String(ref) || String(cNum(c)) === String(ref));
}
/** The element of a comment: its path, else (a unique mapped ID) its map selector. */
export function commentEl(c: Comment): Element | null {
  const sel = cStr(c, 'selector');
  const el = sel ? resolve(sel) : null;
  if (el) return el;
  // The auto path broke (the page changed). A unique mapped ID still finds the element.
  const id = cStr(c, 'elementId');
  if (c['idSource'] === 'map' && !/\[\*\]/.test(id)) {
    for (const m of activeMaps()) for (const e of m.elements) {
      if (e.id === id) { const st = stageEl(); const x = query(e.selector); if (x && st && st.contains(x)) return x; }
    }
  }
  return null;
}
/** Toggle done / open, or delete a comment (no service: in this browser). */
export function commentChange(c: Comment, a: 'status' | 'del'): void {
  if (svc) { commentAction(c, a === 'del' ? 'delete' : c['status'] === 'done' ? 'reopen' : 'resolve'); return; }
  if (a === 'status') c['status'] = c['status'] === 'done' ? 'open' : 'done';
  if (a === 'del') { const i = localComments.indexOf(c); if (i >= 0) localComments.splice(i, 1); }
  save('comments', localComments);
}
/** The author name: the application sends it (embedded: memory only), or the user types it. */
export function setAuthor(name: string, store: boolean): void { O.author = name; if (store && !EMBED) save('author', O.author); }
