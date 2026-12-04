// Tracker section and the tracker editor of a screen (rail and inspector).
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import type { Kind, LiveData } from '../store.ts';
import { useAuthor, useDirty, useMemoState, useMsg, useProject } from '../hooks.ts';
import { Btn, Chips, Empty, ErrorBox, EvBadge, Field, GameDot, MsgLine, People, ProvChip } from '../ui.tsx';
import * as M from '../model.ts';
import type { C } from '../views.ts';
import { KindError, ScreenLinks, SectionHead, View } from './common.tsx';
import { MissingNames, bindingCoverage } from './game.tsx';
import { isAbsent } from '../api.ts';

export const TRACKER_KINDS: readonly Kind[] = ['summary', 'flow', 'tracker', 'provenance', 'measure', 'bindings', 'ids', 'presence'];
const SHADES: Record<C.Evidence | 'none', string> = { E0: '#555', E1: '#5b6a60', E2: '#647f6c', E3: '#6f9479', E4: '#7aa985', E5: '#8bc095', none: '#2a2a2a' };
const draftOf = (row: M.TrackerRow): M.TrackerDraft => ({ evidence: row.evidence, game: row.game, native: row.native.slice(), notes: row.notes, issues: row.issues.map(i => ({ ...i })) });

/** The tracker fields of one screen. The parent keys it by the tracker revision: new data remounts it. */
export function TrackerEditor({ row, data }: { row: M.TrackerRow; data: LiveData }) {
  const p = useProject();
  const author = useAuthor();
  const before = useMemo(() => draftOf(row), [row]);
  const [draft, setDraft] = useState<M.TrackerDraft>(before);
  const [kept, setKept] = useState<M.TrackerDraft | null>(() => p.trackerConflicts.get(row.id) ?? null);
  const [editing, setEditing] = useState<ReadonlySet<number>>(new Set());
  const [msg, say] = useMsg();
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(before);
  useDirty(dirty);
  // The native list keeps the text as typed (a new line in progress); the draft keeps the names.
  const [nativeText, setNativeText] = useState(before.native.join('\n'));
  const set = (patch: Partial<M.TrackerDraft>) => setDraft(d => ({ ...d, ...patch }));
  const reset = (d: M.TrackerDraft) => { setDraft(d); setNativeText(d.native.join('\n')); };
  const setIssue = (i: number, patch: Partial<C.TrackerIssue>) => setDraft(d => ({ ...d, issues: d.issues.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
  const lastText = useRef<HTMLTextAreaElement | null>(null);
  async function save() {
    const patch = M.liveTrackerPatch(before, draft);
    if (patch.issues) patch.issues = patch.issues.filter(i => i.text.trim());
    if (!Object.keys(patch).length) { say('No change.'); return; }
    setBusy(true); say('Saving');
    const r = await p.client.saveTracker(p.projectId, { expectedRevision: data.tracker?.revision ?? 0, screen: row.screen.id as C.ScreenId, patch }, author || null);
    setBusy(false);
    if (r.ok) { reset(before); p.toast('Tracker saved: ' + row.title); p.changed(['tracker']); return; }
    if (r.kind === 'conflict') {
      // Keep the draft: the editor that comes with the newer data offers to apply it again.
      p.trackerConflicts.set(row.id, draft);
      reset(before);
      p.toast('Tracker changed on the server: reloaded');
      p.changed(['tracker']);
      return;
    }
    say(r.message, 'error');
  }
  const openCount = draft.issues.filter(M.liveIssueOpen).length;
  return <div className="lv-tracker-edit">
    {data.errors.tracker ? <ErrorBox error={data.errors.tracker} /> : null}
    {kept ? <div className="lv-notice" role="alert">Someone saved this screen before you. These fields show the server values now.
      <div className="lv-actions"><Btn onClick={() => { p.trackerConflicts.delete(row.id); reset(kept); setKept(null); }}>Reapply my edit</Btn><Btn kind="quiet" onClick={() => { p.trackerConflicts.delete(row.id); setKept(null); }}>Keep server values</Btn></div></div> : null}
    <div className="lv-pair lv-pair-ev">
      <Field label="Evidence"><select aria-label="Evidence level" value={draft.evidence ?? ''} onChange={e => set({ evidence: M.LIVE_EVIDENCE.find(x => x === e.target.value) ?? null })}>
        <option value="">Not set</option>{M.LIVE_EVIDENCE.map(e => <option key={e} value={e}>{e}</option>)}</select></Field>
      <Field label="Game"><select aria-label="Game status" value={draft.game ?? ''} onChange={e => set({ game: e.target.value || null })}>
        <option value="">Not set</option>{M.LIVE_GAME_VALUES.map(g => <option key={g} value={g}>{M.liveLabel(g)}</option>)}
        {draft.game && !M.LIVE_GAME_VALUES.includes(draft.game) ? <option value={draft.game}>{draft.game}</option> : null}</select></Field>
    </div>
    <Field label="Native assets, one per line"><textarea rows={2} spellCheck={false} aria-label="Native assets, one per line" value={nativeText} onChange={e => { setNativeText(e.target.value); set({ native: M.liveSplitList(e.target.value) }); }} /></Field>
    <Field label="Notes"><textarea rows={3} aria-label="Notes" value={draft.notes} onChange={e => set({ notes: e.target.value })} /></Field>
    <div className="lv-field">{'Issues (' + openCount + ' open)'}</div>
    <div>{draft.issues.map((issue, i) => {
      const edit = editing.has(i);
      return <div key={issue.id + ':' + i} className={'lv-issue' + (M.liveIssueOpen(issue) ? '' : ' lv-closed')}>
        <div className="lv-issue-head">
          <select className="lv-issue-state" aria-label={'State of issue ' + issue.id} value={issue.state ?? 'open'} onChange={e => { const st = M.LIVE_ISSUE_STATES.find(s => s === e.target.value); if (st) setIssue(i, { state: st }); }}>
            {M.LIVE_ISSUE_STATES.map(s => <option key={s} value={s}>{M.liveLabel(s)}</option>)}</select>
          {issue.class && !edit ? <span className="lv-badge" title={'Class ' + issue.class}>{issue.class}</span> : null}
          <span className="lv-mono lv-muted lv-clip" style={{ flex: 1 }} title={issue.source ?? issue.id}>{issue.id}</span>
          <Btn kind="quiet" aria-label={(edit ? 'Stop editing issue ' : 'Edit issue ') + issue.id} onClick={() => setEditing(s => { const n = new Set(s); if (edit) n.delete(i); else n.add(i); return n; })}>{edit ? 'Done' : 'Edit'}</Btn>
          <Btn kind="quiet" icon title={'Remove issue ' + issue.id} aria-label={'Remove issue ' + issue.id} onClick={() => { setEditing(new Set()); setDraft(d => ({ ...d, issues: d.issues.filter((_, j) => j !== i) })); }}>{'\u00d7'}</Btn>
        </div>
        {edit ? <>
          <textarea ref={i === draft.issues.length - 1 ? lastText : undefined} rows={3} value={issue.text} placeholder="What is wrong, where" aria-label={'Text of issue ' + issue.id} onChange={e => setIssue(i, { text: e.target.value })} />
          <Field label="Class"><input className="lv-input" value={issue.class ?? ''} maxLength={8} aria-label={'Class of issue ' + issue.id} placeholder="Class, for example G" onChange={e => setIssue(i, { class: e.target.value.trim() || null })} /></Field>
          {issue.source ? <div className="lv-small lv-muted" style={{ overflowWrap: 'anywhere' }}>{'Source: ' + issue.source}</div> : null}
        </> : <div className="lv-clamp lv-small" title={issue.text}>{issue.text || <span className="lv-muted">No text</span>}</div>}
      </div>;
    })}</div>
    <div className="lv-actions"><Btn onClick={() => { const n = draft.issues.length; setDraft(d => ({ ...d, issues: [...d.issues, { id: M.liveNextIssueId(d.issues, row.id), class: null, state: 'open', text: '' }] })); setEditing(s => new Set([...s, n])); requestAnimationFrame(() => lastText.current?.focus()); }}>Add issue</Btn></div>
    <div className="lv-actions"><Btn kind="main" disabled={!dirty || busy} onClick={() => void save()}>Save</Btn><Btn kind="quiet" disabled={!dirty} onClick={() => { setEditing(new Set()); reset(before); say(''); }}>Revert</Btn></div>
    <MsgLine msg={msg} />
  </div>;
}

type Filter = M.TrackerFilter;
export function TrackerSection() {
  return <View kinds={TRACKER_KINDS}>{(data, reload) => <TrackerBody data={data} reload={reload} />}</View>;
}
function TrackerBody({ data, reload }: { data: LiveData; reload: () => void }) {
  const p = useProject();
  const author = useAuthor();
  const [filter, setFilter] = useMemoState<Filter>('tracker.filter', 'all');
  const [query, setQuery] = useMemoState('tracker.query', '');
  const [open, setOpen] = useMemoState<string | null>('tracker.open', null);
  const rows = useMemo(() => M.liveTrackerRows(data.index, data.tracker), [data.index, data.tracker]);
  const ans = useMemo(() => M.liveTrackerAnswers(rows, data.provRows), [rows, data.provRows]);
  const cover = useMemo(() => bindingCoverage(data), [data]);
  const presence = useMemo(() => M.livePresenceByScreen(data.presence, author), [data.presence, author]);
  const pick = (f: Filter) => setFilter(filter === f ? 'all' : f);
  const toggle = useCallback((id: string) => setOpen(o => (o === id ? null : id)), [setOpen]);
  const rev = data.tracker ? 'r' + data.tracker.revision : '';
  const head = <SectionHead title="Tracker" sub={rows.length + ' screens' + (rev ? ' \u00b7 ' + rev : '')} reload={reload} />;
  if (!rows.length) return <>{head}<KindError data={data} kind="tracker" /><Empty>The project has no screen.</Empty></>;
  const gameParts = Object.entries(ans.inGame.byGame).sort((a, b) => b[1] - a[1]).map(([g, n]) => n + ' ' + M.liveLabel(g).toLowerCase());
  const reviewSub = ans.review.unknown + ' unknown, ' + ans.review.ai + ' AI placeholder' + (ans.review.screens ? ', on ' + ans.review.screens.size + ' screens' : '');
  let bound = 0, mapped = 0;
  for (const x of cover.values()) { bound += x.bound; mapped += x.total; }
  const boundLine = mapped ? bound + ' of ' + mapped + ' mapped elements bound on ' + cover.size + ' screens' : 'No element map';
  const bindErr = data.errors.bindings;
  const answer = (f: Filter, n: number | string, label: string, sub: string, title: string) =>
    <button type="button" className="lv-answer" aria-pressed={filter === f} title={title} onClick={() => pick(f)}><b>{n}</b><span>{label}</span><small>{sub}</small></button>;
  const shown = M.liveFilterRows(rows, { filter: filter === 'names' ? 'all' : filter, query }, ans.review.screens);
  return <>
    {head}
    <KindError data={data} kind="tracker" />
    <div className="lv-answers">
      {answer('game', ans.inGame.count, 'In the game', gameParts.join(', ') || 'No screen has a game status', 'Screens with a game version. Select to list them.')}
      {answer('missing', ans.missing.count, 'Missing in the game', 'No game screen is known', 'Screens with no known game screen. Select to list them.')}
      {answer('review', ans.review.count, 'Content to review', reviewSub, 'Provenance records with no reviewed origin. Select to list them.')}
      {answer('issues', ans.issues.open, 'Open issues', 'on ' + ans.issues.screens + ' screens', 'Screens with open issues. Select to list them.')}
      {bindErr && isAbsent(bindErr) ? null : answer('names', bindErr ? '?' : M.liveMissingNames(data.bindings).length, 'Missing game names', boundLine, 'Bound names that the Unreal index does not have. Select to list them.')}
    </div>
    <div className="lv-small lv-muted">Evidence</div>
    <div className="lv-evbar" role="img" aria-label={'Evidence levels: ' + M.LIVE_EVIDENCE.map(e => e + ' ' + ans.evidence[e]).join(', ') + ', no level ' + ans.evidence.none}>
      {([...M.LIVE_EVIDENCE, 'none'] as const).filter(e => ans.evidence[e]).map(e => <i key={e} style={{ flex: ans.evidence[e], background: SHADES[e] }} title={(e === 'none' ? 'No level' : e) + ': ' + ans.evidence[e]} />)}
    </div>
    <div className="lv-legend">{([...M.LIVE_EVIDENCE, 'none'] as const).filter(e => ans.evidence[e]).map(e => <span key={e}>{e === 'none' ? <span>no level</span> : <EvBadge ev={e} />}{' ' + ans.evidence[e]}</span>)}</div>
    {filter === 'review' ? <ReviewList data={data} /> : null}
    {filter === 'names' ? <MissingNames data={data} /> : null}
    <input className="lv-input lv-search" type="search" placeholder="Find a screen, asset or note" value={query} aria-label="Find a screen" onChange={e => setQuery(e.target.value)} />
    <Chips<Filter> options={[['all', 'All'], ['game', 'In game'], ['missing', 'Missing'], ['issues', 'Issues'], ['review', 'Review']]} value={filter} onPick={pick} label="Filter screens" />
    <div className="lv-legend" aria-hidden="true">{['in-progress', 'older-version', 'none-known'].map(g => <span key={g}><GameDot game={g} />{M.liveLabel(g)}</span>)}<span><span className="lv-badge" data-kind="issue">!</span>open issues</span></div>
    <div role="list" aria-label="Screens">
      {!shown.length ? <Empty>{filter === 'review' && !ans.review.screens ? 'Screen use of the content is not measured. Run the tracker job in Share.' : 'No screen matches.'}</Empty> : <>
        {data.index.groups.map(g => { const inGroup = shown.filter(r => r.group === g.id); return inGroup.length ? <GroupRows key={g.id} title={g.title} rows={inGroup} data={data} open={open} toggle={toggle} presence={presence} cover={cover} /> : null; })}
        {(() => { const loose = shown.filter(r => !data.index.groups.some(g => g.id === r.group)); return loose.length ? <GroupRows title="Other" rows={loose} data={data} open={open} toggle={toggle} presence={presence} cover={cover} /> : null; })()}
      </>}
    </div>
  </>;
  void p;
}
function GroupRows({ title, rows, data, open, toggle, presence, cover }: { title: string; rows: M.TrackerRow[]; data: LiveData; open: string | null; toggle: (id: string) => void; presence: Map<string, M.Person[]>; cover: Map<string, { total: number; bound: number }> }) {
  return <>
    <div className="lv-group" role="presentation"><span>{title}</span><span>{rows.length}</span></div>
    {rows.map(r => <TrackerRowItem key={r.id} r={r} expanded={open === r.id} toggle={toggle} people={presence.get(r.id)} cover={cover.get(r.id)} data={open === r.id ? data : null} />)}
  </>;
}
const TrackerRowItem = memo(function TrackerRowItem({ r, expanded, toggle, people, cover, data }: { r: M.TrackerRow; expanded: boolean; toggle: (id: string) => void; people: M.Person[] | undefined; cover: { total: number; bound: number } | undefined; data: LiveData | null }) {
  const p = useProject();
  return <div role="listitem" data-screen={r.id}>
    <button type="button" className="lv-row" aria-expanded={expanded} title={r.title + ' (' + r.id + ')'} onClick={() => toggle(r.id)}>
      <span className="lv-clip">{r.title}</span><People list={people} />
      {cover ? <span className="lv-cover" title={cover.bound + ' of ' + cover.total + ' mapped elements have a game binding'}>{cover.bound + '/' + cover.total}</span> : null}
      {r.openIssues ? <span className="lv-badge" data-kind="issue" title={r.openIssues + ' open issues'}>{'!' + r.openIssues}</span> : null}
      <EvBadge ev={r.evidence} /><GameDot game={r.game} />
    </button>
    {expanded && data ? <div className="lv-panel">
      <div className="lv-actions" style={{ margin: '0 0 6px' }}><Btn onClick={() => p.open(r.id, r.screen.defaultState)}>Open screen</Btn><span className="lv-small lv-muted lv-clip">{r.screen.states.length + ' states \u00b7 ' + r.id}</span></div>
      <TrackerEditor key={r.id + ':' + (data.tracker?.revision ?? 0)} row={r} data={data} />
    </div> : null}
  </div>;
});
function ReviewList({ data }: { data: LiveData }) {
  const rows = data.provRows.filter(r => M.LIVE_REVIEW.includes(r.provenance));
  return <div className="lv-panel" style={{ borderRadius: 'var(--radius,.375rem)' }}>
    <div className="lv-small lv-muted" style={{ margin: '0 0 4px' }}>Content with no reviewed origin. Set it in AI content.</div>
    {!rows.length ? <Empty>All content has a reviewed origin.</Empty> : rows.map(r => <div key={r.key} className="lv-item">
      <div className="lv-item-head"><span className="lv-clip" style={{ flex: 1 }} title={r.standsFor}>{r.standsFor || r.match}</span><ProvChip value={r.provenance} /></div>
      <div className="lv-mono lv-muted lv-clip" title={r.match}>{r.match}</div>{r.screens ? <ScreenLinks data={data} ids={r.screens} /> : null}</div>)}
  </div>;
}
