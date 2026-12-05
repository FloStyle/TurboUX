// Parts that several panels share: the shell of a section, screen links, the lists of comments and
// override records with their actions.
import { memo, useState, type ReactNode } from 'react';
import type { Kind, LiveData } from '../store.ts';
import { useAuthor, useMsg, useProject, useSave, useShownData, failText, type Say } from '../hooks.ts';
import { Btn, ConfirmBtn, ErrorBox, Head, Loading, MsgLine, StaleNotice, needAuthor } from '../ui.tsx';
import * as M from '../model.ts';
import type { C } from '../views.ts';

/** The state to open: the wanted state when the screen has it, else the default state. */
export function stateOf(data: LiveData, screen: string, wanted?: string | null): string | null {
  const s = data.index.byId.get(screen);
  if (!s) return wanted ?? null;
  return wanted && s.states.some(x => x.id === wanted) ? wanted : s.defaultState;
}

/**
 * The shell of a view: loads the kinds, shows the loading line, the fatal error with its retry, and
 * the "newer data" notice while a form of the region holds an edit.
 */
export function View({ kinds, children }: { kinds: readonly Kind[]; children: (data: LiveData, reload: () => void) => ReactNode }) {
  const p = useProject();
  const { data, stale, adopt } = useShownData(kinds);
  const reload = () => p.invalidate(kinds);
  if (data.fatal) return <ErrorBox error={data.fatal} retry={reload} />;
  if (data.loading && !data.summary) return <Loading />;
  return <>{stale ? <StaleNotice onReload={adopt} /> : null}{children(data, reload)}</>;
}
export function SectionHead({ title, sub, reload }: { title: string; sub?: string; reload: () => void }) {
  return <Head title={title} {...(sub ? { sub } : {})} onReload={reload} />;
}
/** The error of one kind with its retry, or nothing. */
export function KindError({ data, kind }: { data: LiveData; kind: Kind }) {
  const p = useProject();
  const e = data.errors[kind];
  return e ? <ErrorBox error={e} retry={() => p.invalidate([kind])} /> : null;
}
export function ScreenLinks({ data, ids }: { data: LiveData; ids: readonly string[] }) {
  const p = useProject();
  if (!ids.length) return <div className="lv-small lv-muted">Used on no measured screen</div>;
  return <div className="lv-chips" style={{ margin: '3px 0 0' }}>{ids.map(id => <button key={id} type="button" className="lv-chip" title={'Open ' + id} onClick={() => p.open(id, stateOf(data, id))}>{data.index.byId.get(id)?.title ?? id}</button>)}</div>;
}

// ---------- comments ----------
export const CommentItem = memo(function CommentItem({ c, data, showElement = true }: { c: M.CommentRow; data: LiveData; showElement?: boolean }) {
  const p = useProject();
  const author = useAuthor();
  const [msg, say] = useMsg();
  const isOpen = M.liveCommentOpen(c);
  const go = () => { if (c.screenId) p.open(c.screenId, stateOf(data, c.screenId, c.state)); if (c.elementId) p.selectElement(c.elementId); };
  async function act(action: C.FeedbackAction) {
    const who = needAuthor(author, say);
    if (!who) return;
    say('Saving');
    const r = await p.client.saveFeedback(p.projectId, { action, commentId: c.id, author: who });
    if (r.ok) { p.toast('Comment ' + (action === 'resolve' ? 'resolved' : action === 'reopen' ? 'reopened' : 'deleted')); p.changed(['feedback']); }
    else say(failText(r), 'error');
  }
  return <div className="lv-item" data-comment={c.id}>
    {showElement ? <div className="lv-item-head"><button type="button" className="lv-link lv-mono lv-clip" style={{ flex: 1 }} title={'Open ' + (c.screenId ?? 'screen') + ' and select ' + c.elementId} onClick={go}>{c.elementId || 'No element'}</button>{isOpen ? null : <span className="lv-badge">Resolved</span>}</div> : null}
    <p className="lv-comment-text">{c.text}</p>
    <div className="lv-small lv-muted">{[c.author || 'Anonymous', M.liveShortDate(c.createdAt), c.state || c.stateKey].filter(Boolean).join(' \u00b7 ')}</div>
    <div className="lv-actions">{isOpen ? <Btn onClick={() => void act('resolve')}>Resolve</Btn> : <Btn onClick={() => void act('reopen')}>Reopen</Btn>}
      {showElement ? null : <Btn kind="quiet" onClick={go}>Show</Btn>}
      {c.editable ? <ConfirmBtn label="Delete" confirm="Confirm delete" onConfirm={() => void act('delete')} /> : null}</div>
    <MsgLine msg={msg} />
  </div>;
});

// ---------- override records (9.3) ----------
// proposed -> pending (Accept) -> requested (Hand to agent, with a note) -> removed when an agent applied
// it; rejected with a reason. Every change is one revision-checked write.
export function useOverrideWrite(data: LiveData, say: Say) {
  const p = useProject();
  const save = useSave(say);
  const author = useAuthor();
  const write = (body: Omit<C.OverridesBody, 'expectedRevision'>, okText: string) => save('override file', ['overrides'], () => p.client.saveOverrides(p.projectId, { expectedRevision: data.overrides?.revision ?? 0, ...body }, author || null), okText);
  const setStatus = (records: readonly M.OverrideRow[], status: C.RecordStatus, note?: string) =>
    write({ status: M.liveStatusChanges(records, status, note ?? '') }, records.length === 1 ? 'Override ' + M.liveLabel(status).toLowerCase() : records.length + ' overrides ' + M.liveLabel(status).toLowerCase());
  return { write, setStatus };
}
/** A status change that needs a text: the button opens a small form under the record. */
export function TextAction({ label, placeholder, required, run, say }: { label: string; placeholder: string; required: string | null; run: (text: string) => Promise<boolean>; say: (t: string, k?: 'error') => void }) {
  const author = useAuthor();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (required && !text.trim()) { say('Write the ' + required + ' first.', 'error'); return; }
    if (!needAuthor(author, say)) return;
    setBusy(true);
    const okDone = await run(text.trim());
    setBusy(false);
    if (okDone) { setOpen(false); setText(''); }
  };
  return <>
    <Btn aria-expanded={open} onClick={() => setOpen(!open)}>{label}</Btn>
    {open ? <div className="lv-inline-form" style={{ flexBasis: '100%' }}>
      <textarea rows={2} maxLength={2000} placeholder={placeholder} aria-label={placeholder} value={text} autoFocus onChange={e => setText(e.target.value)} />
      <div className="lv-actions"><Btn kind="main" disabled={busy} onClick={() => void go()}>{label}</Btn><Btn kind="quiet" onClick={() => setOpen(false)}>Cancel</Btn></div></div> : null}
  </>;
}
export const OverrideItem = memo(function OverrideItem({ r, data, selectable = false, selected = false, onSelect, grouped = false }: { r: M.OverrideRow; data: LiveData; selectable?: boolean; selected?: boolean; onSelect?: (id: string, on: boolean) => void; grouped?: boolean }) {
  const p = useProject();
  const [msg, say] = useMsg();
  const { write, setStatus } = useOverrideWrite(data, say);
  const status = r.status;
  const reason = M.liveOverrideReason(r);
  const remove = () => void write({ remove: [r.id] }, 'Override removed');
  const source = r.source?.['concept'];
  return <div className="lv-item lv-ov" data-status={status} data-override={r.id}>
    <div className="lv-item-head">
      {selectable ? <input type="checkbox" className="lv-check-box" checked={selected} aria-label={'Select override of ' + (r.element || r.id)} onChange={e => onSelect?.(r.id, e.target.checked)} /> : null}
      <button type="button" className="lv-link lv-mono lv-clip" style={{ flex: 1 }} title={'Open and select ' + r.element} onClick={() => { if (r.screen) p.open(r.screen, stateOf(data, r.screen, r.state)); p.selectElement(r.target.id ?? r.element); }}>{r.element || 'No target'}</button>
      {grouped ? null : <span className="lv-badge" data-status={status}>{M.liveLabel(status)}</span>}
    </div>
    <div className="lv-mono" style={{ margin: '2px 0', overflowWrap: 'anywhere' }}>{M.liveDescribeOverride(r)}</div>
    {r.note ? <p className="lv-comment-text lv-muted">{r.note}</p> : null}
    {reason ? <p className="lv-comment-text"><span className="lv-muted">{(status === 'rejected' ? 'Reason' : status === 'requested' ? 'For the agent' : 'Note') + ': '}</span>{reason}</p> : null}
    <div className="lv-small lv-muted">{[r.author, M.liveShortDate(r.date), r.state, typeof source === 'string' ? 'from concept ' + source : null].filter(Boolean).join(' \u00b7 ')}</div>
    <div className="lv-actions">
      {status === 'proposed' ? <>
        <Btn kind="main" title="Accept: the record becomes a pending source change" onClick={() => void setStatus([r], 'pending')}>Accept</Btn>
        <ConfirmBtn label="Drop" confirm="Confirm drop" onConfirm={remove} />
      </> : <>
        {status === 'pending' ? <TextAction label="Hand to agent" placeholder="Note for the agent: what to change, where" required={null} say={say} run={note => setStatus([r], 'requested', note)} /> : null}
        {status === 'requested' || status === 'rejected' ? <Btn kind="quiet" onClick={() => void setStatus([r], 'pending')}>Back to pending</Btn> : null}
        {status !== 'rejected' ? <TextAction label="Reject" placeholder="Reason of the reject" required="reason" say={say} run={reason2 => setStatus([r], 'rejected', reason2)} /> : null}
        <ConfirmBtn label="Remove" confirm="Confirm remove" onConfirm={remove} />
      </>}
    </div>
    <MsgLine msg={msg} />
  </div>;
});
