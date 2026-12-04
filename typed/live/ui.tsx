// Shared parts of the live panels. Every class starts with "lv-" (panels.css). Server text goes in as
// React text children, so React escapes it: no part of this module writes HTML.
import { memo, useEffect, useRef, useState, type ReactNode, type ButtonHTMLAttributes, type KeyboardEvent } from 'react';
import type { C } from './views.ts';
import type { JobEntry } from './store.ts';
import type { ApiFailure } from './api.ts';
import { useAuthor, useMsg, useProject, useTopic, type Msg } from './hooks.ts';
import * as M from './model.ts';
import type { JobResultView } from './views.ts';

type BtnProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'className'> & { kind?: 'main' | 'quiet' | 'danger' | ''; icon?: boolean; extra?: string };
export function Btn({ kind = '', icon = false, extra = '', children, ...rest }: BtnProps) {
  const cls = ['lv-btn', kind ? 'lv-btn-' + kind : '', icon ? 'lv-icon' : '', extra].filter(Boolean).join(' ');
  return <button type="button" className={cls} {...rest}>{children}</button>;
}
/** Two-step button: the first press arms it, the second within 4 s does the action. */
export function ConfirmBtn({ label, confirm, onConfirm, kind = 'quiet', ...rest }: { label: string; confirm: string; onConfirm: () => void; kind?: 'quiet' | '' } & Omit<BtnProps, 'onClick' | 'kind' | 'children'>) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return undefined; const t = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(t); }, [armed]);
  return <Btn kind={armed ? 'danger' : kind} {...rest} onClick={() => { if (!armed) { setArmed(true); return; } setArmed(false); onConfirm(); }}>{armed ? confirm : label}</Btn>;
}
export function Chips<T extends string | boolean>({ options, value, onPick, label }: { options: readonly (readonly [T, ReactNode, string?])[]; value: T; onPick: (v: T) => void; label: string }) {
  return <div className="lv-chips" role="group" aria-label={label}>{options.map(([v, text, title]) =>
    <button key={String(v)} type="button" className="lv-chip" aria-pressed={v === value} title={title} onClick={() => onPick(v)}>{text}</button>)}</div>;
}
export const Field = ({ label, children }: { label: ReactNode; children: ReactNode }) => <label className="lv-field">{label}{children}</label>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="lv-empty">{children}</p>;
export const Loading = ({ text = 'Loading' }: { text?: string }) => <p className="lv-loading" role="status">{text}</p>;
export const MsgLine = ({ msg }: { msg: Msg }) => <output className="lv-msg" aria-live="polite" data-kind={msg.kind || undefined}>{msg.text}</output>;
export function ErrorBox({ error, retry }: { error: ApiFailure | Error; retry?: (() => void) | undefined }) {
  const text = 'kind' in error && error.kind === 'network' ? 'The service does not answer. Check that the TurboUX server runs.' : 'Could not load: ' + error.message;
  return <div className="lv-error" role="alert"><div>{text}</div>{retry ? <Btn onClick={retry}>Retry</Btn> : null}</div>;
}
export function Head({ title, sub, onReload, children }: { title: string; sub?: string; onReload?: () => void; children?: ReactNode }) {
  return <div className="lv-head"><h2>{title}</h2>{sub ? <span className="lv-sub">{sub}</span> : null}{children}
    {onReload ? <Btn kind="quiet" icon title={'Reload ' + title.toLowerCase() + ' from the server'} aria-label={'Reload ' + title.toLowerCase()} onClick={onReload}>{'\u21bb'}</Btn> : null}</div>;
}
/** A disclosure. The body renders only while open, so a closed group costs nothing. */
export function Details({ label, count, open, onToggle, children, className = 'lv-details' }: { label: ReactNode; count?: ReactNode; open: boolean; onToggle: (open: boolean) => void; children: ReactNode; className?: string }) {
  return <details className={className} open={open} onToggle={e => { const o = e.currentTarget.open; if (o !== open) onToggle(o); }}>
    <summary><span className="lv-clip">{label}</span>{count != null && count !== '' ? <span className="lv-sum-count">{count}</span> : null}</summary>
    <div>{open ? children : null}</div></details>;
}
export const EvBadge = ({ ev }: { ev: C.Evidence | null }) => <span className="lv-badge" data-ev={ev ?? ''} title={'Evidence ' + (ev ?? 'not set')}>{ev ?? 'E?'}</span>;
export const GameDot = ({ game }: { game: string | null }) => <span className="lv-dot" data-game={game ?? ''} title={'Game: ' + M.liveLabel(game)} role="img" aria-label={'Game: ' + M.liveLabel(game)} />;
export const ProvChip = ({ value }: { value: string }) => <span className="lv-prov" data-prov={value}>{M.liveLabel(value)}</span>;
/** Initials of the other users on a screen (9.10); the full names are in the label. */
export function People({ list }: { list: readonly M.Person[] | undefined }) {
  if (!list?.length) return null;
  return <span className="lv-people" role="img" aria-label={'Here now: ' + list.map(p => p.name).join(', ')} title={list.map(p => p.name + (p.state ? ' (' + p.state + ')' : '')).join('\n')}>
    {list.slice(0, 3).map(p => <span key={p.name} className="lv-person">{p.initials}</span>)}{list.length > 3 ? <span className="lv-person">{'+' + (list.length - 3)}</span> : null}</span>;
}
export const DecisionBadge = ({ d }: { d: M.DecisionShown | null }) => (d ? <span className="lv-badge" data-decision={d.decision} title={M.liveLabel(d.decision) + (d.scope === 'group' ? ' (whole group)' : '') + (d.owner ? ', owner ' + d.owner : '') + (d.reason ? ': ' + d.reason : '')}>{d.decision === 'wontfix' ? 'won\u2019t fix' : d.decision}</span> : null);
/** A list of buttons: arrow keys move the focus along the items, Home and End go to the ends.
 * horizontal: ArrowLeft and ArrowRight move instead of ArrowUp and ArrowDown (a strip). */
export function arrowKeys(e: KeyboardEvent<HTMLElement>, selector: string, horizontal = false) {
  const back = horizontal ? 'ArrowLeft' : 'ArrowUp', forward = horizontal ? 'ArrowRight' : 'ArrowDown';
  if (![back, forward, 'Home', 'End'].includes(e.key)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(selector)];
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, i + (e.key === forward ? 1 : -1)));
  items[next]?.focus();
}
export function StaleNotice({ onReload }: { onReload: () => void }) {
  return <div className="lv-notice" data-stale="" role="status">Newer data is on the server. Your unsaved edit stays until you reload.
    <div className="lv-actions"><Btn onClick={onReload}>Reload and drop my edit</Btn></div></div>;
}

/** A known name takes one quiet line; an unknown one asks for it. */
export function AuthorField() {
  const p = useProject();
  const name = useAuthor();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (editing) input.current?.focus(); }, [editing]);
  if (p.hostUser()) return <div className="lv-small lv-muted lv-clip" style={{ margin: '0 0 6px' }}>{'Changes are saved as ' + name}</div>;
  if (name && !editing) return <div className="lv-small lv-muted lv-item-head" style={{ alignItems: 'center', margin: '0 0 6px' }}><span className="lv-clip" style={{ flex: 1 }}>{'Changes are saved as ' + name}</span><Btn kind="quiet" aria-label="Change your name" onClick={() => { setDraft(name); setEditing(true); }}>Change</Btn></div>;
  const commit = () => { const v = draft.trim(); if (v) { p.setAuthor(v); setEditing(false); } };
  return <Field label="Your name (saved with each change)"><input ref={input} className="lv-input" value={draft} placeholder="Your name" aria-label="Your name, saved with each change" autoComplete="name" maxLength={80}
    onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} /></Field>;
}
/** The author of a write, or an error line when no name is known. */
export function needAuthor(author: string, say: (t: string, k?: 'error') => void): string {
  if (!author) say('Write your name first: the server records who made the change.', 'error');
  return author;
}

// ---------- job control ----------
export type JobButton = readonly [label: string, args: Record<string, C.JsonValue> | (() => Record<string, C.JsonValue> | null), kind?: 'main' | ''];
/**
 * A job control: start buttons, progress line, log tail, result link. One job per project runs on the
 * server; the store keeps the state, so a new mount shows the progress. render(job) draws the result.
 */
export const JobControl = memo(function JobControl({ type, buttons, jobKey = type, showLog = true, render, extraTools }: { type: C.JobType; buttons: readonly JobButton[]; jobKey?: string; showLog?: boolean; render?: (j: JobEntry) => ReactNode; extraTools?: ReactNode }) {
  const p = useProject();
  useTopic('jobs');
  const j = p.jobs().get(type);
  const busy = p.runningJob();
  const mine = j !== undefined && j.key === jobKey;
  const running = mine && (j.status === 'running' || j.status === 'starting');
  return <div className="lv-job">
    {buttons.length || extraTools ? <div className="lv-actions">{buttons.map(([label, args, kind]) => <Btn key={label} kind={kind ?? ''} disabled={!!busy} onClick={() => { const a = typeof args === 'function' ? args() : args; if (a) void p.startJob(type, a, jobKey); }}>{label}</Btn>)}{extraTools}</div> : null}
    <JobLine type={type} j={mine ? j : undefined} busyType={busy?.type ?? null} running={running} />
    {mine && showLog && j.log.length ? <JobLog lines={j.log} open={j.status === 'failed'} /> : null}
    {render && mine && (j.status === 'done' || j.status === 'failed') ? <div className="lv-job-result">{render(j)}</div> : null}
  </div>;
});
function JobLine({ type, j, busyType, running }: { type: C.JobType; j: JobEntry | undefined; busyType: C.JobType | null; running: boolean }) {
  const p = useProject();
  useTopic(running ? 'clock' : 'jobs');
  const blocked = j?.status === 'blocked';
  let body: ReactNode = null;
  if (busyType && !blocked && (!j || busyType !== type)) body = 'A ' + busyType + ' job is running. Start again when it ends.';
  else if (blocked && !busyType) body = 'The other job ended. You can start again.';
  else if (j) {
    switch (j.status) {
      case 'starting': case 'running': body = <><span className="lv-spin" aria-hidden="true" />{'Running ' + type + ', ' + Math.round((Date.now() - j.started) / 1000) + ' s'}</>; break;
      case 'done': body = <>{j.finished ? 'Last run ' + M.liveShortDate(j.finished) + '.' : 'Done.'}<JobResultLink type={type} result={j.result} /></>; break;
      case 'failed': case 'blocked': body = j.error ?? 'Failed.'; break;
      default: M.unreachable(j.status);
    }
  }
  void p;
  return <div className="lv-job-line" role="status" aria-live="polite" data-status={j?.status ?? ''}>{body}</div>;
}
function JobResultLink({ type, result }: { type: C.JobType; result: JobResultView | null }) {
  const p = useProject();
  const link = M.liveJobLink(type, result);
  if (!link) return null;
  const id = p.projectId, api = p.client;
  const file = link.share ?? link.kit ?? link.page;
  const href = link.href ?? (link.share ? api.shareUrl(id, link.share) : link.kit ? api.staticUrl(id, 'kit', link.kit) : link.page ? api.staticUrl(id, 'page', link.page) : api.reportUrl(id, link.report ?? type));
  // Only links of the project are shown: a result cannot point the user to another site.
  if (!/^\/(live|api)\//.test(href.replace(/^https?:\/\/[^/]+/, ''))) return null;
  return <>{typeof result?.bytes === 'number' ? ' ' + (result.bytes / 1048576).toFixed(1) + ' MB' : ''}{' '}
    <a className="lv-btn" href={href} target="_blank" rel="noopener noreferrer" download={file ? link.label : undefined}>{file ? 'Download ' + link.label : 'Open report'}</a></>;
}
function JobLog({ lines, open }: { lines: readonly string[]; open: boolean }) {
  const pre = useRef<HTMLPreElement>(null);
  const [isOpen, setOpen] = useState(open);
  useEffect(() => { if (open) setOpen(true); }, [open]);
  const text = lines.slice(-200).join('\n');
  useEffect(() => { const el = pre.current; if (el && el.scrollTop + el.clientHeight >= el.scrollHeight - 40) el.scrollTop = el.scrollHeight; }, [text]);
  return <details className="lv-small" open={isOpen} onToggle={e => setOpen(e.currentTarget.open)}><summary className="lv-muted">Log</summary><pre ref={pre} className="lv-log" tabIndex={0} aria-label="Job log">{text}</pre></details>;
}
export function useStatusMsg() { return useMsg(); }
