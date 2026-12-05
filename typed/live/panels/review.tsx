// Review sections: AI content (provenance, 9.7), comments, overrides (9.3).
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import type { Kind, LiveData } from '../store.ts';
import { useAuthor, useDirty, useMemoState, useMsg, useProject, useSave } from '../hooks.ts';
import { AuthorField, Btn, Chips, ConfirmBtn, Details, Empty, ErrorBox, Field, JobControl, MsgLine, ProvChip, needAuthor } from '../ui.tsx';
import * as M from '../model.ts';
import type { C } from '../views.ts';
import type { JobEntry } from '../store.ts';
import { CommentItem, KindError, OverrideItem, ScreenLinks, SectionHead, TextAction, View, stateOf, useOverrideWrite } from './common.tsx';
import * as G from '../guards.ts';

// ---------- AI content ----------
export const PROV_KINDS: readonly Kind[] = ['summary', 'flow', 'provenance', 'measure', 'lint'];
/** The origin of one record or element, with the save control. */
export function ProvenanceEditor({ row, data, title, withAuthor = true }: { row: Pick<M.ProvRow, 'provenance' | 'note' | 'match'> & { target: C.ProvenanceTarget | null }; data: LiveData; title?: string; withAuthor?: boolean }) {
  const p = useProject();
  const author = useAuthor();
  const [msg, say] = useMsg();
  const save = useSave(say);
  const [value, setValue] = useState<C.ProvenanceValue>(row.provenance);
  const [note, setNote] = useState(row.note);
  const [busy, setBusy] = useState(false);
  useDirty(value !== row.provenance || note !== row.note);
  const go = async () => {
    const reviewer = needAuthor(author, say);
    if (!reviewer) return;
    const target = row.target;
    if (!target) { say('This element has no selector, so no rule can name it.', 'error'); return; }
    setBusy(true);
    await save('provenance file', ['provenance', 'measure'], () => p.client.saveProvenance(p.projectId, { expectedRevision: data.provenance?.revision ?? 0, target, provenance: value, note: note.trim(), reviewer }), 'Provenance saved: ' + M.liveLabel(value));
    setBusy(false);
  };
  return <div>
    <Field label="Origin"><select aria-label={'Provenance of ' + (title || row.match)} value={value} onChange={e => { const v = M.LIVE_PROVENANCE.find(x => x === e.target.value); if (v) setValue(v); }}>{M.LIVE_PROVENANCE.map(v => <option key={v} value={v}>{M.liveLabel(v)}</option>)}</select></Field>
    <Field label="Note"><textarea rows={2} value={note} placeholder="Why: source, file, decision" aria-label="Review note" onChange={e => setNote(e.target.value)} /></Field>
    {withAuthor ? <AuthorField /> : null}
    <div className="lv-actions"><Btn kind="main" disabled={busy} onClick={() => void go()}>Save</Btn></div>
    <MsgLine msg={msg} />
  </div>;
}
export function ProvenanceSection() {
  return <View kinds={PROV_KINDS}>{(data, reload) => <ProvenanceBody data={data} reload={reload} />}</View>;
}
function ProvenanceBody({ data, reload }: { data: LiveData; reload: () => void }) {
  const p = useProject();
  const rows = data.provRows;
  const [filter, setFilter] = useMemoState<M.ProvFilterValue>('prov.filter', 'review');
  const [open, setOpen] = useMemoState<string | null>('prov.open', null);
  const [folder, setFolder] = useMemoState('prov.folder', '');
  const [screen, setScreen] = useMemoState('prov.screen', '');
  const [query, setQuery] = useMemoState('prov.query', '');
  const [selected, setSelected] = useMemoState<ReadonlySet<string>>('prov.selected', new Set());
  // The text filter waits for a pause in the typing: hundreds of rows are drawn again at most every 250 ms.
  const [typed, setTyped] = useState(query);
  useEffect(() => { const t = setTimeout(() => setQuery(typed), 250); return () => clearTimeout(t); }, [typed, setQuery]);
  const shown = useMemo(() => M.liveProvFilter(rows, { value: filter, folder, screen, query }), [rows, filter, folder, screen, query]);
  // Keep only the selected records that the filter still shows.
  const shownKeys = useMemo(() => new Set(shown.map(r => r.key)), [shown]);
  const picked = useMemo(() => new Set([...selected].filter(k => shownKeys.has(k))), [selected, shownKeys]);
  const toggle = useCallback((key: string, on: boolean) => setSelected(s => { const n = new Set(s); if (on) n.add(key); else n.delete(key); return n; }), [setSelected]);
  const head = <SectionHead title="AI content" sub={rows.length + ' records'} reload={reload} />;
  if (data.errors.provenance) return <>{head}<ErrorBox error={data.errors.provenance} retry={() => p.invalidate(['provenance'])} /></>;
  const noRule = M.liveNoRuleCount(data.provenance, data.lint);
  const count = (v: C.ProvenanceValue) => rows.filter(r => r.provenance === v).length;
  const review = rows.filter(r => M.LIVE_REVIEW.includes(r.provenance)).length;
  const measured = rows.some(r => r.screens);
  const folders = M.liveProvFolders(rows);
  const screens = measured ? data.index.screens.filter(s => rows.some(r => r.screens?.includes(s.id))) : [];
  const options: [M.ProvFilterValue, string][] = [['review', 'To review ' + review], ['all', 'All ' + rows.length], ...M.LIVE_PROVENANCE.filter(v => count(v)).map((v): [M.ProvFilterValue, string] => [v, M.liveLabel(v) + ' ' + count(v)])];
  return <>
    {head}
    {noRule.count ? <NoRule count={noRule.count} files={noRule.files} /> : noRule.count === 0 ? <div className="lv-small lv-muted" style={{ margin: '0 0 6px' }}>Every asset file has a provenance rule.</div> : null}
    {!rows.length ? <Empty>The project has no provenance record.</Empty> : <>
      <Chips<M.ProvFilterValue> options={options} value={filter} onPick={setFilter} label="Filter by origin" />
      <div className={measured ? 'lv-pair' : ''} style={{ margin: '0 0 6px' }}>
        <select aria-label="Filter by folder" value={folder} onChange={e => setFolder(e.target.value)}><option value="">All folders</option>{folders.map(f => <option key={f.folder} value={f.folder}>{f.folder + ' (' + f.count + ')'}</option>)}{folder && !folders.some(f => f.folder === folder) ? <option value={folder}>{folder}</option> : null}</select>
        {measured ? <select aria-label="Filter by screen" value={screen} onChange={e => setScreen(e.target.value)}><option value="">All screens</option>{screens.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}</select> : null}
      </div>
      <input className="lv-input lv-search" type="search" placeholder="Find a pattern, selector or note" value={typed} aria-label="Find a provenance record" onChange={e => setTyped(e.target.value)} />
      {!measured ? <><div className="lv-small lv-muted" style={{ margin: '0 0 4px' }}>Screen use is not measured yet.</div><JobControl type="tracker" buttons={[['Measure screen use', {}]]} jobKey="tracker-prov" /></> : null}
      <BulkBar shown={shown} picked={picked} data={data} setSelected={setSelected} />
      {!shown.length ? <Empty>No record matches.</Empty> : (['element', 'asset'] as const).map(kind => {
        const list = shown.filter(r => r.kind === kind);
        if (!list.length) return null;
        return <div key={kind} role="list" aria-label={kind === 'asset' ? 'Asset files' : 'Elements'}>
          <div className="lv-group" role="presentation"><span>{kind === 'asset' ? 'Asset files' : 'Elements'}</span><span>{list.length}</span></div>
          {list.map(r => <ProvRowItem key={r.key} r={r} expanded={open === r.key} checked={picked.has(r.key)} toggle={toggle} onOpen={setOpen} data={open === r.key ? data : null} />)}
        </div>;
      })}
    </>}
  </>;
}
const ProvRowItem = memo(function ProvRowItem({ r, expanded, checked, toggle, onOpen, data }: { r: M.ProvRow; expanded: boolean; checked: boolean; toggle: (k: string, on: boolean) => void; onOpen: (k: string | null) => void; data: LiveData | null }) {
  return <div className="lv-sel-row" role="listitem">
    <div className="lv-finding-row"><input type="checkbox" className="lv-check-box" checked={checked} data-key={r.key} aria-label={'Select ' + (r.standsFor || r.match)} onChange={e => toggle(r.key, e.target.checked)} />
      <button type="button" className="lv-row" style={{ alignItems: 'flex-start' }} aria-expanded={expanded} onClick={() => onOpen(expanded ? null : r.key)}>
        <span style={{ flex: 1, minWidth: 0 }}><span className="lv-clamp">{r.standsFor || r.match}</span><span className="lv-mono lv-muted lv-clip" style={{ display: 'block' }} title={r.match}>{r.match}</span>
          {r.screens ? <span className="lv-small lv-muted" style={{ display: 'block' }}>{r.screens.length + ' screens'}</span> : null}</span><ProvChip value={r.provenance} /></button></div>
    {expanded && data ? <div className="lv-panel">
      {r.hint ? <p className="lv-small lv-muted" style={{ margin: '0 0 6px' }}>{r.hint}</p> : null}
      {r.reviewer ? <p className="lv-small" style={{ margin: '0 0 6px' }}>{'Reviewed by ' + r.reviewer + (r.date ? ', ' + M.liveShortDate(r.date) : '')}</p> : null}
      {r.screens ? <ScreenLinks data={data} ids={r.screens} /> : null}
      <ProvenanceEditor key={r.key + ':' + (data.provenance?.revision ?? 0)} row={r} data={data} />
    </div> : null}
  </div>;
});
function NoRule({ count, files }: { count: number; files: readonly string[] }) {
  const [open, setOpen] = useState(false);
  return <div className="lv-notice lv-norule" role="status"><div><b>{count}</b> asset files have no provenance rule.</div>
    <p className="lv-small lv-muted" style={{ margin: '2px 0 0' }}>Fill adds one &quot;unknown&quot; rule per folder or name pattern, with a hint. It never sets another value.</p>
    <JobControl type="provenance-fill" buttons={[['Fill with unknown rules', {}]]} jobKey="provenance-fill" />
    {files.length ? <Details label="Files" count={String(files.length)} open={open} onToggle={setOpen}>{files.slice(0, 60).map(f => <div key={f} className="lv-mono lv-muted lv-clip" title={f}>{f}</div>)}{files.length > 60 ? <div className="lv-small lv-muted">{(files.length - 60) + ' more'}</div> : null}</Details> : null}
  </div>;
}
/** Bulk set (9.7): one write with every selected target. */
function BulkBar({ shown, picked, data, setSelected }: { shown: readonly M.ProvRow[]; picked: ReadonlySet<string>; data: LiveData; setSelected: (s: ReadonlySet<string>) => void }) {
  const p = useProject();
  const author = useAuthor();
  const [msg, say] = useMsg();
  const save = useSave(say);
  const [value, setValue] = useMemoState<C.ProvenanceValue>('prov.bulkValue', 'authored');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useDirty(!!note.trim() && picked.size > 0);
  const n = picked.size;
  const all = shown.length > 0 && shown.every(r => picked.has(r.key));
  const go = async () => {
    const reviewer = needAuthor(author, say);
    if (!reviewer) return;
    const targets = data.provRows.filter(r => picked.has(r.key)).map(r => r.target);
    setBusy(true);
    const done = await save('provenance file', ['provenance', 'measure'], () => p.client.saveProvenance(p.projectId, { expectedRevision: data.provenance?.revision ?? 0, targets, provenance: value, note: note.trim(), reviewer }), targets.length + ' records set to ' + M.liveLabel(value), () => setNote(''));
    setBusy(false);
    if (done) setSelected(new Set());
  };
  return <div className={'lv-bulk' + (n ? ' lv-bulk-on' : '')}>
    <label className="lv-check lv-small"><input type="checkbox" checked={all} aria-label={'Select all ' + shown.length + ' shown records'} onChange={e => setSelected(e.target.checked ? new Set(shown.map(r => r.key)) : new Set())} />{n ? n + ' selected' : 'Select all ' + shown.length}</label>
    {n ? <>
      <div className="lv-issue-head" style={{ marginTop: 4 }}><select aria-label="Origin to set on the selected records" value={value} onChange={e => { const v = M.LIVE_PROVENANCE.find(x => x === e.target.value); if (v) setValue(v); }}>{M.LIVE_PROVENANCE.map(v => <option key={v} value={v}>{M.liveLabel(v)}</option>)}</select><Btn kind="main" disabled={busy} onClick={() => void go()}>{'Set ' + n}</Btn></div>
      <input className="lv-input" placeholder="Note for all" value={note} aria-label="Note for the selected records" onChange={e => setNote(e.target.value)} />
      <Btn kind="quiet" onClick={() => setSelected(new Set())}>Clear selection</Btn>
      <MsgLine msg={msg} />
    </> : null}
  </div>;
}

// ---------- comments ----------
export const COMMENT_KINDS: readonly Kind[] = ['summary', 'flow', 'feedback', 'ids'];
export function CommentsSection() {
  return <View kinds={COMMENT_KINDS}>{(data, reload) => <CommentsBody data={data} reload={reload} />}</View>;
}
function CommentsBody({ data, reload }: { data: LiveData; reload: () => void }) {
  const p = useProject();
  const [open, setOpen] = useMemoState('comments.open', true);
  const res = useMemo(() => M.liveCommentGroups(data.feedback, data.index, data.idScreens, { open }), [data.feedback, data.index, data.idScreens, open]);
  if (data.errors.feedback) return <><SectionHead title="Comments" reload={reload} /><ErrorBox error={data.errors.feedback} retry={() => p.invalidate(['feedback'])} /></>;
  return <>
    <SectionHead title="Comments" sub={res.counts.open + ' open of ' + res.counts.total} reload={reload} />
    <Chips<boolean> options={[[true, 'Open ' + res.counts.open], [false, 'All ' + res.counts.total]]} value={open} onPick={setOpen} label="Filter comments" />
    <AuthorField />
    {!res.groups.length ? <Empty>{res.counts.total ? 'No open comment.' : 'No comment yet. Comment on an element in the Live view.'}</Empty> : res.groups.map(g => <div key={g.id} role="list" aria-label={'Comments on ' + g.title}>
      <div className="lv-group" role="presentation">{g.screen ? <button type="button" className="lv-link lv-clip" title={'Open ' + g.title} onClick={() => g.screen && p.open(g.screen, stateOf(data, g.screen))}>{g.title}</button> : <span>{g.title}</span>}<span>{g.comments.length}</span></div>
      {g.comments.map(c => <div key={c.id} role="listitem"><CommentItem c={c} data={data} /></div>)}
    </div>)}
  </>;
}

// ---------- overrides ----------
export const OVERRIDE_KINDS: readonly Kind[] = ['summary', 'flow', 'overrides'];
export function OverridesSection() {
  return <View kinds={OVERRIDE_KINDS}>{(data, reload) => <OverridesBody data={data} reload={reload} />}</View>;
}
/** The verdict of a verify job: the source gives the wanted result, or the states that differ. */
export function VerifyResult({ j }: { j: JobEntry }) {
  const r = j.result;
  if (j.status === 'failed' && !r) return null;
  const okv = typeof r?.ok === 'boolean' ? r.ok : r?.exitCode === 0;
  const regress = G.list(r?.['regressions'] ?? r?.['regressed']);
  const bad = G.list(r?.['mismatches'] ?? r?.['different'] ?? r?.['failed']);
  const report = typeof r?.report === 'string' && r.report.startsWith('/') ? r.report : null;
  return <div className="lv-small" style={{ margin: '4px 0 0' }}>
    <div><span className="lv-badge" data-kind={okv ? 'ok' : 'error'}>{okv ? 'source matches' : 'not yet'}</span>{' '}
      {okv ? 'The source gives the wanted result and no other state changed.' : [bad.length ? bad.length + ' states differ from the source (A with the records, B from the source)' : '', regress.length ? regress.length + ' states regressed' : ''].filter(Boolean).join(', ') || 'See the log.'}</div>
    {[...bad.map(x => ['A != B', x] as const), ...regress.map(x => ['regression', x] as const)].slice(0, 20).map(([kind, x], i) => typeof x === 'string' ? <div key={i} className="lv-mono lv-muted lv-clip">{x}</div>
      : <div key={i} className="lv-verify-diff" style={{ margin: '4px 0' }}><div className="lv-mono" style={{ overflowWrap: 'anywhere' }}>{kind + ' ' + (G.isObj(x) ? G.str(x['id']) || G.str(x['state']) || '?' : '?') + (G.isObj(x) && G.list(x['notes']).length ? ': ' + G.list(x['notes']).map(String).join('; ') : '') + (G.isObj(x) && typeof x['pixels'] === 'number' ? ' (' + x['pixels'] + ' px)' : '')}</div>
        {G.isObj(x) ? G.list(x['diffs']).slice(0, 8).map((d, k) => <div key={k} className="lv-mono lv-muted" style={{ overflowWrap: 'anywhere', paddingLeft: 8 }}>{String(d)}</div>) : null}</div>)}
    {report ? <a className="lv-btn" href={report} target="_blank" rel="noopener noreferrer">Open report</a> : null}
  </div>;
}
function OverridesBody({ data, reload }: { data: LiveData; reload: () => void }) {
  const p = useProject();
  const [selected, setSelected] = useMemoState<ReadonlySet<string>>('ov.selected', new Set());
  const [openGroups, setOpenGroups] = useMemoState<readonly string[]>('ov.open', ['proposed', 'pending', 'requested']);
  const res = useMemo(() => M.liveOverrideGroups(data.overrides, data.index), [data.overrides, data.index]);
  const known = useMemo(() => new Set(res.groups.flatMap(g => g.rows.map(r => r.id as string))), [res]);
  const picked = res.groups.flatMap(g => g.rows).filter(r => selected.has(r.id) && known.has(r.id));
  const onSelect = useCallback((id: string, on: boolean) => setSelected(s => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; }), [setSelected]);
  const head = <SectionHead title="Overrides" sub={data.overrides ? 'r' + data.overrides.revision : ''} reload={reload} />;
  if (data.errors.overrides) return <>{head}<ErrorBox error={data.errors.overrides} retry={() => p.invalidate(['overrides'])} /></>;
  return <>
    {head}
    <div className="lv-answers"><div className="lv-answer" style={{ cursor: 'default' }}><b>{res.counts.pending + res.counts.requested}</b><span>Pending source changes</span><small>{res.counts.requested + ' handed to an agent. An agent turns each record into source, then removes it.'}</small></div></div>
    {!res.total ? <Empty>No override. Use Edit in the Live view to make one.</Empty> : <>
      <SelectionBar picked={picked} data={data} clear={() => setSelected(new Set())} />
      {res.groups.map(g => g.rows.length ? <Details key={g.status} label={M.liveLabel(g.status)} count={String(g.rows.length)} open={openGroups.includes(g.status)} onToggle={o => setOpenGroups(l => (o ? [...l, g.status] : l.filter(x => x !== g.status)))}>
        <OverrideGroupBody g={g} data={data} selected={selected} onSelect={onSelect} selectAll={() => setSelected(s => new Set([...s, ...g.rows.map(r => r.id as string)]))} />
      </Details> : null)}
    </>}
  </>;
}
function OverrideGroupBody({ g, data, selected, onSelect, selectAll }: { g: M.OverrideGroup; data: LiveData; selected: ReadonlySet<string>; onSelect: (id: string, on: boolean) => void; selectAll: () => void }) {
  const [msg, say] = useMsg();
  const { setStatus } = useOverrideWrite(data, say);
  let screen: string | null | undefined;
  return <>
    <div className="lv-actions" style={{ margin: '0 0 4px' }}><Btn kind="quiet" aria-label={'Select every ' + g.status + ' override'} onClick={selectAll}>{'Select ' + g.rows.length}</Btn>
      {g.status === 'pending' ? <TextAction label="Hand all pending to agent" placeholder="Note for the agent, for every pending record" required={null} say={say} run={note => setStatus(g.rows, 'requested', note)} /> : null}</div>
    <MsgLine msg={msg} />
    {g.rows.map(r => {
      const head = r.screen !== screen ? (screen = r.screen, <div className="lv-subgroup">{r.screen ? data.index.byId.get(r.screen)?.title ?? r.screen : 'No screen'}</div>) : null;
      return <div key={r.id}>{head}<OverrideItem r={r} data={data} selectable selected={selected.has(r.id)} onSelect={onSelect} grouped /></div>;
    })}
  </>;
}
function SelectionBar({ picked, data, clear }: { picked: readonly M.OverrideRow[]; data: LiveData; clear: () => void }) {
  const [msg, say] = useMsg();
  const { write, setStatus } = useOverrideWrite(data, say);
  const ids = picked.map(r => r.id);
  // The verdict of the last verify stays in view: Verify and close removes the records, and the selection with them.
  if (!picked.length) return <div className="lv-bulk"><div className="lv-small lv-muted">Select records to accept, drop or verify them together.</div><JobControl type="overrides-verify" buttons={[]} jobKey="overrides-verify" showLog={false} render={j => <VerifyResult j={j} />} /></div>;
  const proposed = picked.filter(r => r.status === 'proposed');
  return <div className="lv-bulk lv-bulk-on">
    <div className="lv-small">{picked.length + ' selected'}</div>
    <div className="lv-actions">
      {proposed.length ? <Btn kind="main" onClick={() => void setStatus(proposed, 'pending')}>{'Accept ' + proposed.length}</Btn> : null}
      {proposed.length ? <ConfirmBtn label={'Drop ' + proposed.length} confirm={'Confirm drop ' + proposed.length} onConfirm={() => void write({ remove: proposed.map(r => r.id) }, proposed.length + ' proposed overrides dropped')} /> : null}
      <Btn kind="quiet" onClick={clear}>Clear</Btn>
    </div>
    {/* Verify and close removes the records when the source gives the same result (tux overrides verify --close). */}
    <JobControl type="overrides-verify" buttons={[['Verify ' + picked.length + ' against the source', () => ({ records: ids.slice(0, 50) })], ['Verify and close', () => ({ records: ids.slice(0, 50), close: true })]]} jobKey="overrides-verify" render={j => <VerifyResult j={j} />} />
    <MsgLine msg={msg} />
  </div>;
}
/** Override records of a screen or an element, for the inspectors. */
export function OverrideList({ rows, data, empty }: { rows: readonly M.OverrideRow[]; data: LiveData; empty: string }) {
  return rows.length ? <>{rows.map(r => <OverrideItem key={r.id} r={r} data={data} />)}</> : <Empty>{empty}</Empty>;
}
export { KindError };
