// Design sections: the token registry (9.1), the component registry (9.2), the Elements palette of a
// live project (9.12) and the contracts. A component template is page HTML from the project: it is
// shown as text in a <pre>, which React escapes, and never enters the application page as markup.
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { Kind, LiveData } from '../store.ts';
import { useAuthor, useDirty, useMemoState, useMsg, useProject, useSave } from '../hooks.ts';
import { Btn, Chips, Details, Empty, ErrorBox, JobControl, Loading, MsgLine, arrowKeys } from '../ui.tsx';
import * as M from '../model.ts';
import { isAbsent, type ApiFailure } from '../api.ts';
import { SectionHead, View, stateOf } from './common.tsx';

export const LIVE_COMPONENT_MIME = 'application/x-turboux-component';
const GROUP_TITLES: Readonly<Record<string, string>> = { color: 'Colors', fontSize: 'Font sizes', radius: 'Radii', fontFamily: 'Font families' };

/** A sample of a token value. Values go through style properties, never through a style attribute text. */
function Sample({ t }: { t: Pick<M.TokenRow, 'group' | 'value'> }) {
  const style: CSSProperties = {};
  let cls = 'lv-tok-sample', text = '';
  if (t.group === 'color') { cls += ' lv-tok-color'; style.background = t.value; }
  else if (t.group === 'radius') { cls += ' lv-tok-radius'; style.borderRadius = t.value; }
  else if (t.group === 'fontSize') { text = 'Aa'; const px = parseFloat(t.value); style.fontSize = Math.max(8, Math.min(18, px > 40 ? 18 : px || 12)) + 'px'; }
  else if (t.group === 'fontFamily') { text = 'Aa'; style.fontFamily = t.value; }
  return <span className={cls} aria-hidden="true" style={style}>{text}</span>;
}

// ---------- tokens ----------
export const TOKEN_KINDS: readonly Kind[] = ['summary', 'tokens'];
export function TokensSection() {
  return <View kinds={TOKEN_KINDS}>{(data, reload) => <TokensBody data={data} reload={reload} />}</View>;
}
function RenameBox({ t, data, onDone }: { t: M.TokenRow; data: LiveData; onDone: (name: string | null) => void }) {
  const p = useProject();
  const author = useAuthor();
  const [msg, say] = useMsg();
  const save = useSave(say);
  const [name, setName] = useState(t.name);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  useDirty(name.trim() !== t.name);
  const go = async () => {
    const to = name.trim();
    const err = M.liveTokenRenameError(data.tokens, t.name, to);
    if (err) { say(err, 'error'); return; }
    setBusy(true);
    const done = await save('token registry', ['tokens'], () => p.client.renameToken(p.projectId, { expectedRevision: data.tokens?.revision ?? 0, from: t.name, to, ...(author ? { author } : {}) }), 'Token renamed: ' + to, () => setName(to));
    setBusy(false);
    if (done) onDone(to);
  };
  return <div><div className="lv-issue-head"><input ref={input} className="lv-input lv-mono" value={name} spellCheck={false} aria-label={'New name of token ' + t.name}
    onChange={e => { setName(e.target.value); say(''); }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void go(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onDone(null); } }} />
    <Btn kind="main" disabled={busy} onClick={() => void go()}>Rename</Btn></div><MsgLine msg={msg} /></div>;
}
const TokenRowItem = memo(function TokenRowItem({ t, expanded, onOpen, data }: { t: M.TokenRow; expanded: boolean; onOpen: (name: string | null) => void; data: LiveData | null }) {
  return <div data-token={t.name} role="listitem">
    <button type="button" className="lv-row lv-tok" aria-expanded={expanded} title={t.name + ' = ' + t.value} onClick={() => onOpen(expanded ? null : t.name)}>
      <Sample t={t} /><span className="lv-mono lv-clip" style={{ flex: 1 }}>{t.name}</span><span className="lv-mono lv-muted lv-clip lv-tok-value">{t.value}</span><span className="lv-num" title={t.uses + ' uses'}>{t.uses}</span></button>
    {expanded && data ? <div className="lv-panel"><RenameBox key={data.tokens?.revision ?? 0} t={t} data={data} onDone={n => onOpen(n)} />
      <div className="lv-small lv-muted" style={{ margin: '6px 0 2px' }}>{t.uses + ' uses in ' + t.files.length + ' files' + (t.states ? ', ' + t.states + ' states' : '')}</div>
      {t.files.slice(0, 12).map((f, i) => <div key={f + i} className="lv-mono lv-muted lv-clip" title={f}>{f}</div>)}{t.files.length > 12 ? <div className="lv-small lv-muted">{(t.files.length - 12) + ' more files'}</div> : null}</div> : null}
  </div>;
});
function TokensBody({ data, reload }: { data: LiveData; reload: () => void }) {
  const doc = data.tokens;
  const groups = useMemo(() => M.liveTokenGroups(doc), [doc]);
  const [query, setQuery] = useMemoState('tokens.query', '');
  const [open, setOpen] = useMemoState<string | null>('tokens.open', null);
  const [openGroups, setOpenGroups] = useMemoState<readonly string[]>('tokens.groups', ['color']);
  const count = groups.reduce((a, g) => a + g.tokens.length, 0);
  const err = data.errors.tokens;
  const head = <><SectionHead title="Tokens" sub={doc ? count + ' tokens \u00b7 r' + doc.revision : ''} reload={reload} />
    <p className="lv-small lv-muted" style={{ margin: '0 0 4px' }}>Derived from the project sources. A rename keeps the value; the sources do not change.</p>
    <JobControl type="tokens" buttons={[['Extract tokens', {}, doc ? '' : 'main']]} /></>;
  if (err && err.status !== 404) return <>{head}<ErrorBox error={err} retry={reload} /></>;
  if (!doc || !groups.length) return <>{head}<Empty>{(err && isAbsent(err)) || doc?.exists === false ? 'No token registry yet. Extract tokens makes it.' : 'The registry has no token.'}</Empty></>;
  const q = query.trim().toLowerCase();
  const byName = new Map(groups.flatMap(g => g.tokens.map(t => [t.name, t] as const)));
  const toggleGroup = (g: string, o: boolean) => setOpenGroups(l => (o ? [...l, g] : l.filter(x => x !== g)));
  const jump = (name: string, group: string) => { setOpen(name); setOpenGroups(l => (l.includes(group) ? l : [...l, group])); setQuery(''); };
  let any = false;
  return <>
    {head}
    <input className="lv-input lv-search" type="search" placeholder="Find a token name or value" value={query} aria-label="Find a token" onChange={e => setQuery(e.target.value)} />
    {doc.near.length ? <Details label="Merge candidates" count={String(doc.near.length)} open={openGroups.includes('#near')} onToggle={o => toggleGroup('#near', o)}>
      <p className="lv-small lv-muted" style={{ margin: '0 0 4px' }}>Pairs of almost equal values. Merging is a source change: make it in the modules.</p>
      {doc.near.slice(0, 60).map((pr, i) => { const a = byName.get(pr.a) ?? { name: pr.a, value: '', group: pr.group }, b = byName.get(pr.b) ?? { name: pr.b, value: '', group: pr.group };
        const link = (t: { name: string; value: string; group: string }) => <button type="button" className="lv-link lv-mono lv-clip" title={'Show ' + t.name + ' = ' + t.value} onClick={() => jump(t.name, t.group)}>{t.name}</button>;
        return <div key={i} className="lv-near"><Sample t={a} />{link(a)}<span className="lv-muted">~</span><Sample t={b} />{link(b)}<span className="lv-num" title="Distance">{Math.round(pr.distance * 100) / 100}</span></div>; })}
    </Details> : null}
    <div>{groups.map(g => {
      const shown = q ? g.tokens.filter(t => (t.name + ' ' + t.value).toLowerCase().includes(q)) : g.tokens;
      if (!shown.length) return null;
      any = true;
      return <Details key={g.group} label={GROUP_TITLES[g.group] ?? M.liveLabel(g.group)} count={shown.length + ' \u00b7 ' + g.uses + ' uses'} open={!!q || openGroups.includes(g.group)} onToggle={o => toggleGroup(g.group, o)}>
        <div role="list" aria-label={GROUP_TITLES[g.group] ?? g.group} onKeyDown={e => arrowKeys(e, '.lv-tok')}>{shown.map(t => <TokenRowItem key={t.name} t={t} expanded={open === t.name} onOpen={setOpen} data={open === t.name ? data : null} />)}</div>
      </Details>;
    })}{!any ? <Empty>No token matches.</Empty> : null}</div>
  </>;
}

// ---------- components ----------
export const COMPONENT_KINDS: readonly Kind[] = ['summary', 'flow', 'components'];
function TemplateBox({ row }: { row: M.ComponentRow }) {
  const p = useProject();
  const [state, setState] = useState<{ s: 'idle' } | { s: 'loading' } | { s: 'text'; text: string } | { s: 'error'; message: string }>({ s: 'idle' });
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  if (!row.template) return <div className="lv-small lv-muted">No template was captured.</div>;
  const load = async () => {
    setState({ s: 'loading' });
    const r = await p.client.templateText(p.projectId, row.id);
    if (!alive.current) return;
    setState(r.ok ? { s: 'text', text: r.value.slice(0, 20000) } : { s: 'error', message: r.status === 404 ? 'No template for this component.' : r.message });
  };
  switch (state.s) {
    case 'idle': return <Btn kind="quiet" onClick={() => void load()}>Show template</Btn>;
    case 'loading': return <Loading text="Loading template" />;
    case 'text': return <pre className="lv-log" tabIndex={0} aria-label={'Template of ' + row.title}>{state.text}</pre>;
    case 'error': return <div className="lv-small lv-muted">{state.message}</div>;
    default: return M.unreachable(state);
  }
}
function InsertBtn({ row }: { row: M.ComponentRow }) {
  const p = useProject();
  if (!p.hooks.insertComponent) return null;
  return <Btn title={'Insert ' + row.title + ' in the Live view (Edit mode)'} aria-label={'Insert ' + row.title} onClick={() => insert(p, row.id)}>Insert</Btn>;
}
function insert(p: ReturnType<typeof useProject>, id: string) {
  try { p.hooks.insertComponent?.(id); } catch (e) { p.toast('Insert failed: ' + (e instanceof Error ? e.message : String(e))); }
}
export function ComponentsSection() {
  return <View kinds={COMPONENT_KINDS}>{(data, reload) => <ComponentsBody data={data} reload={reload} />}</View>;
}
function ComponentsBody({ data, reload }: { data: LiveData; reload: () => void }) {
  const p = useProject();
  const doc = data.components;
  const res = useMemo(() => M.liveComponentRows(doc, data.index), [doc, data.index]);
  const [filter, setFilter] = useMemoState<'mapped' | 'candidate' | 'all'>('comp.filter', 'mapped');
  const [open, setOpen] = useMemoState<string | null>('comp.open', null);
  const [query, setQuery] = useMemoState('comp.query', '');
  const err = data.errors.components;
  const head = <><SectionHead title="Components" sub={doc ? res.rows.length + ' \u00b7 r' + doc.revision : ''} reload={reload} /><JobControl type="components" buttons={[['Extract components', {}, doc ? '' : 'main']]} /></>;
  if (err && err.status !== 404) return <>{head}<ErrorBox error={err} retry={reload} /></>;
  if (!res.rows.length) return <>{head}<Empty>{err || doc?.exists === false ? 'No component registry yet. Extract components makes it.' : 'The registry has no component.'}</Empty></>;
  const q = query.trim().toLowerCase();
  const shown = res.rows.filter(r => (filter === 'all' || r.status === filter) && (!q || (r.id + ' ' + r.title + ' ' + r.pattern).toLowerCase().includes(q)));
  return <>
    {head}
    <Chips options={[['mapped', 'Mapped ' + res.mapped], ['candidate', 'Candidates ' + res.candidate], ['all', 'All ' + res.rows.length]] as const} value={filter} onPick={setFilter} label="Filter components" />
    {filter === 'candidate' ? <p className="lv-small lv-muted" style={{ margin: '0 0 4px' }}>Repeated elements with no component name. Each one can be a one-off.</p> : null}
    <input className="lv-input lv-search" type="search" placeholder="Find a component" value={query} aria-label="Find a component" onChange={e => setQuery(e.target.value)} />
    <div role="list" aria-label="Components" onKeyDown={e => arrowKeys(e, ':scope > [role=listitem] > .lv-row')}>{!shown.length ? <Empty>No component matches.</Empty> : shown.map(r => {
      const expanded = open === r.id;
      return <div key={r.id} role="listitem" data-component={r.id}>
        <button type="button" className="lv-row" aria-expanded={expanded} title={r.title + ' (' + r.id + ')'} onClick={() => setOpen(expanded ? null : r.id)}>
          <span style={{ flex: 1, minWidth: 0 }}><span className="lv-clip" style={{ display: 'block' }}>{r.title}</span><span className="lv-mono lv-muted lv-clip" style={{ display: 'block' }}>{r.id + (r.pattern ? ' \u00b7 ' + r.pattern : '')}</span></span>
          {r.status === 'candidate' ? <span className="lv-badge" data-kind="warning" title="Candidate: no component name yet" aria-label="Candidate">?</span> : null}
          <span className="lv-num" title={r.total + ' instances on ' + r.screens.length + ' screens'}>{r.total}</span></button>
        {expanded ? <div className="lv-panel">
          <div className="lv-actions" style={{ margin: '0 0 6px' }}><InsertBtn row={r} /><span className="lv-small lv-muted">{r.screens.length + ' screens'}</span></div>
          {r.screens.length ? <div className="lv-chips">{r.screens.map(s => <button key={s.screen} type="button" className="lv-chip" title={'Open ' + s.title} onClick={() => p.open(s.screen, stateOf(data, s.screen))}>{s.title + ' ' + s.n}</button>)}</div> : null}
          {r.props.length ? <div className="lv-small" style={{ margin: '2px 0' }}><span className="lv-muted">Props: </span>{r.props.map(pr => pr.name + ' (' + pr.kind + ')').join(', ')}</div> : null}
          {r.selectors.length ? <div className="lv-mono lv-muted" style={{ margin: '2px 0', overflowWrap: 'anywhere' }}>{r.selectors.slice(0, 4).join(', ')}</div> : null}
          {r.recipe ? <p className="lv-small lv-muted" style={{ margin: '2px 0' }}>{r.recipe}</p> : null}
          <TemplateBox row={r} />
        </div> : null}
      </div>;
    })}</div>
  </>;
}

// ---------- palette (9.12) ----------
export function Palette() {
  return <View kinds={COMPONENT_KINDS}>{data => <PaletteBody data={data} />}</View>;
}
function PaletteBody({ data }: { data: LiveData }) {
  const p = useProject();
  const res = useMemo(() => M.liveComponentRows(data.components, data.index), [data.components, data.index]);
  const [query, setQuery] = useMemoState('palette.query', '');
  const [candidates, setCandidates] = useMemoState('palette.candidates', false);
  const err: ApiFailure | undefined = data.errors.components;
  const can = !!p.hooks.insertComponent;
  const onDrag = useCallback((e: React.DragEvent<HTMLButtonElement>, id: string) => { e.dataTransfer.setData(LIVE_COMPONENT_MIME, id); e.dataTransfer.setData('text/plain', id); e.dataTransfer.effectAllowed = 'copy'; }, []);
  const head = <div className="lv-head"><h2>Components</h2><span className="lv-sub">{res.rows.length ? String(res.mapped) : ''}</span></div>;
  if (!res.rows.length) return <>{head}<Empty>{err && err.status !== 404 ? 'Components could not load: ' + err.message : 'No component registry yet. Run Extract components in the Components section.'}</Empty></>;
  const q = query.trim().toLowerCase();
  const shown = res.rows.filter(r => (candidates || r.status === 'mapped') && (!q || (r.id + ' ' + r.title + ' ' + r.pattern).toLowerCase().includes(q)));
  return <>
    {head}
    <p className="lv-small lv-muted" style={{ margin: '0 0 6px' }}>{can ? 'Click or drag a component into the Live view in Edit mode.' : 'The application gives no insert tool.'}</p>
    <input className="lv-input lv-search" type="search" placeholder="Find a component" value={query} aria-label="Find a component" onChange={e => setQuery(e.target.value)} />
    <label className="lv-small lv-muted lv-check"><input type="checkbox" checked={candidates} onChange={e => setCandidates(e.target.checked)} />{'Show candidates (' + res.candidate + ')'}</label>
    <div className="lv-palette" role="list" aria-label="Components to insert" onKeyDown={e => arrowKeys(e, '.lv-pal')}>{!shown.length ? <Empty>No component matches.</Empty> : shown.map(r =>
      <div key={r.id} role="listitem" style={{ display: 'contents' }}><button type="button" className="lv-pal" draggable={can} data-status={r.status} title={r.title + ' (' + r.id + '), ' + r.total + ' instances'} aria-label={'Insert ' + r.title} disabled={!can}
        onClick={() => insert(p, r.id)} onDragStart={e => onDrag(e, r.id)}><span className="lv-clip">{r.title}</span><span className="lv-mono lv-muted lv-clip">{r.id}</span></button></div>)}</div>
  </>;
}

// ---------- contracts ----------
export const CONTRACT_KINDS: readonly Kind[] = ['summary', 'flow', 'contracts'];
type Shown = { kind: 'diff' | 'pack'; screen: string } | null;
function DiffView({ screen, rev }: { screen: string; rev: number }) {
  const p = useProject();
  const [state, setState] = useState<{ s: 'loading' } | { s: 'error'; e: ApiFailure } | { s: 'diff'; d: M.ContractDiff }>({ s: 'loading' });
  useEffect(() => {
    const ctrl = new AbortController();
    void Promise.all([p.client.contract(p.projectId, screen, rev - 1, ctrl.signal), p.client.contract(p.projectId, screen, rev, ctrl.signal)]).then(([a, b]) => {
      if (ctrl.signal.aborted) return;
      if (!a.ok) setState({ s: 'error', e: a }); else if (!b.ok) setState({ s: 'error', e: b }); else setState({ s: 'diff', d: M.liveContractDiff(a.value, b.value) });
    });
    return () => ctrl.abort();
  }, [p, screen, rev]);
  if (state.s === 'loading') return <Loading text={'Comparing r' + (rev - 1) + ' and r' + rev} />;
  if (state.s === 'error') return <ErrorBox error={state.e} />;
  const d = state.d;
  if (d.same) return <Empty>{'No change between r' + (rev - 1) + ' and r' + rev + '.'}</Empty>;
  const line = (label: string, l: readonly string[]) => (l.length ? <div className="lv-small" style={{ margin: '2px 0' }}><b>{label + ' (' + l.length + '): '}</b><span className="lv-mono">{l.join(', ')}</span></div> : null);
  return <>{line('States added', d.statesAdded)}{line('States removed', d.statesRemoved)}{line('Elements added', d.added)}{line('Elements removed', d.removed)}
    {d.changed.length ? <><div className="lv-small" style={{ margin: '4px 0 2px' }}><b>{'Changed (' + d.changed.length + ')'}</b></div>
      {d.changed.slice(0, 60).map((ch, i) => <div key={i} className="lv-item lv-small"><div className="lv-mono lv-clip" title={ch.id}>{ch.id + ' @ ' + ch.state}</div>{ch.fields.map((f, k) => <div key={k} className="lv-mono lv-muted" style={{ overflowWrap: 'anywhere' }}>{f.field + ': ' + f.from + ' -> ' + f.to}</div>)}</div>)}
      {d.changed.length > 60 ? <div className="lv-small lv-muted">{(d.changed.length - 60) + ' more changes: see the pack.'}</div> : null}</> : null}</>;
}
function PackView({ screen, rev }: { screen: string; rev: number }) {
  const p = useProject();
  const [state, setState] = useState<{ s: 'loading' } | { s: 'error'; e: ApiFailure } | { s: 'text'; text: string; url: string }>({ s: 'loading' });
  useEffect(() => {
    const ctrl = new AbortController();
    let url = '';
    void p.client.pack(p.projectId, screen, rev, ctrl.signal).then(r => {
      if (ctrl.signal.aborted) return;
      if (!r.ok) { setState({ s: 'error', e: r }); return; }
      url = URL.createObjectURL(new Blob([r.value], { type: 'text/markdown' }));
      setState({ s: 'text', text: r.value, url });
    });
    // The object URL of the download goes with the view.
    return () => { ctrl.abort(); if (url) URL.revokeObjectURL(url); };
  }, [p, screen, rev]);
  if (state.s === 'loading') return <Loading text="Loading pack" />;
  if (state.s === 'error') return <ErrorBox error={state.e} />;
  const copy = async () => { try { await navigator.clipboard.writeText(state.text); p.toast('Pack copied'); } catch { p.toast('Copy is blocked; select the text'); } };
  return <><div className="lv-actions" style={{ margin: '0 0 4px' }}><Btn onClick={() => void copy()}>Copy</Btn><a className="lv-btn" href={state.url} download={screen + '-rev-' + rev + '.md'}>Download .md</a></div>
    <pre className="lv-log lv-pack" tabIndex={0} aria-label={'Work pack of ' + screen}>{state.text}</pre></>;
}
export function ContractTools({ row }: { row: M.ContractRow }) {
  const [shown, setShown] = useMemoState<Shown>('contract.shown.' + row.id, null);
  const rev = row.contract?.revision ?? 0;
  const tools = rev ? <>
    <Btn disabled={rev < 2} aria-pressed={shown?.kind === 'diff'} title={rev < 2 ? 'Only one revision: nothing to compare' : 'Compare r' + (rev - 1) + ' and r' + rev} onClick={() => setShown(shown?.kind === 'diff' ? null : { kind: 'diff', screen: row.id })}>Diff</Btn>
    <Btn aria-pressed={shown?.kind === 'pack'} title={'Show the work pack of r' + rev} onClick={() => setShown(shown?.kind === 'pack' ? null : { kind: 'pack', screen: row.id })}>Pack</Btn></> : null;
  return <div><JobControl type="freeze" buttons={[['Freeze', { screen: row.id }]]} jobKey={'freeze:' + row.id} extraTools={tools} />
    <div>{rev && shown?.kind === 'diff' ? <DiffView screen={row.id} rev={rev} /> : rev && shown?.kind === 'pack' ? <PackView screen={row.id} rev={rev} /> : null}</div></div>;
}
export function ContractsSection() {
  return <View kinds={CONTRACT_KINDS}>{(data, reload) => <ContractsBody data={data} reload={reload} />}</View>;
}
function ContractsBody({ data, reload }: { data: LiveData; reload: () => void }) {
  const p = useProject();
  const rows = useMemo(() => M.liveContractRows(data.index, data.contracts), [data.index, data.contracts]);
  const [restOpen, setRestOpen] = useMemoState('contracts.rest', false);
  const frozen = rows.filter(r => r.contract), rest = rows.filter(r => !r.contract);
  return <>
    <SectionHead title="Contracts" sub={frozen.length + ' of ' + rows.length + ' frozen'} reload={reload} />
    {data.errors.contracts ? <ErrorBox error={data.errors.contracts} retry={() => p.invalidate(['contracts'])} /> : null}
    {!frozen.length ? <Empty>No screen is frozen. Freeze a screen to make its contract and work pack.</Empty> : null}
    {frozen.map(r => <div key={r.id} className="lv-item"><div className="lv-item-head"><button type="button" className="lv-link lv-clip" style={{ flex: 1, fontWeight: 600 }} title={'Open ' + r.title} onClick={() => p.open(r.id, stateOf(data, r.id))}>{r.title}</button><span className="lv-badge">{'r' + (r.contract?.revision ?? 0)}</span></div>
      <div className="lv-small lv-muted">{M.liveShortDate(r.contract?.date) || 'No date'}</div><ContractTools row={r} /></div>)}
    {rest.length ? <Details label="Not frozen" count={String(rest.length)} open={restOpen} onToggle={setRestOpen}>
      {rest.map(r => <div key={r.id} className="lv-item"><div className="lv-item-head"><span className="lv-clip" style={{ flex: 1 }} title={r.id}>{r.title}</span></div><JobControl type="freeze" buttons={[['Freeze', { screen: r.id }]]} jobKey={'freeze:' + r.id} /></div>)}
    </Details> : null}
  </>;
}
