// Game bindings of a live project (spec 9.4): screen and element bindings, resolved against the
// read-only Unreal index of the server. The panel only names game assets; it never writes the game tree.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { LiveData } from '../store.ts';
import { useAuthor, useDirty, useMsg, useProject, useSave, type Say } from '../hooks.ts';
import { Btn, ConfirmBtn, Empty, Field, JobControl, MsgLine } from '../ui.tsx';
import * as M from '../model.ts';
import type * as V from '../views.ts';
import { isAbsent } from '../api.ts';
import { stateOf } from './common.tsx';

export const bindingCoverage = (data: LiveData) => M.liveBindingCoverage(data.maps, data.bindings);
export function screenBindingSummary(data: LiveData, screen: string): string {
  const b = M.liveBindingScreen(data.bindings, screen);
  return b.bound ? (b.widget || b.class || b.definition).split('/').pop() ?? 'bound' : 'none';
}
export function elementBindingSummary(data: LiveData, id: string): string {
  const b = id ? M.liveBindingElement(data.bindings, id) : null;
  return b?.bound ? b.verdict ?? 'bound' : 'none';
}

type Shown = { status: 'checking' } | { status: 'unknown' } | { status: 'no-index' } | { status: 'inner' } | { status: 'found'; path: string; modified: string | null } | { status: 'ambiguous'; candidates: V.IndexHit[] } | { status: 'missing' } | { status: 'empty' };
const badgeKind = (s: string) => (s === 'found' ? 'ok' : s === 'ambiguous' ? 'warning' : s === 'missing' ? 'error' : 'info');
/** Resolution of one name: the server answer for the saved name, else a search of the index from here. */
function StatusLine({ data, scope, entryKey, field, name, onPick }: { data: LiveData; scope: string; entryKey: string; field: string; name: string; onPick: (v: string) => void }) {
  const p = useProject();
  const doc = data.bindings;
  const savedEntry = scope === 'screens' ? doc?.screens[entryKey] : scope === 'elements' ? doc?.elements[entryKey] : undefined;
  const saved = typeof savedEntry === 'string' ? (field === 'widget' ? savedEntry : '') : savedEntry ? String((savedEntry as Record<string, unknown>)[field] ?? '') : '';
  const server = name && name === saved ? M.liveBindingStatus(doc, scope, entryKey, field) : null;
  const inner = !server && name && name === saved && M.liveHasResolution(doc);
  const [found, setFound] = useState<Shown>({ status: 'checking' });
  useEffect(() => {
    if (!name || server || inner) return undefined;
    let live = true;
    setFound({ status: 'checking' });
    void p.searchIndex(name).then(r => {
      if (!live) return;
      if (!r.ok) setFound(isAbsent(r) ? { status: 'no-index' } : { status: 'unknown' });
      else if (r.value.noIndex) setFound({ status: 'no-index' });
      else { const res = M.liveResolveName(name, r.value.hits); setFound(res.status === 'found' ? { status: 'found', path: res.path, modified: res.modified } : res.status === 'ambiguous' ? { status: 'ambiguous', candidates: res.candidates } : res.status === 'empty' ? { status: 'empty' } : { status: 'missing' }); }
    });
    return () => { live = false; };
  }, [p, name, server, inner]);
  if (!name) return null;
  const shown: Shown = server ? (server.status === 'found' ? { status: 'found', path: server.path, modified: server.modified } : server.status === 'ambiguous' ? { status: 'ambiguous', candidates: server.candidates } : server.status === 'inner' ? { status: 'inner' } : server.status === 'no-index' ? { status: 'no-index' } : { status: 'missing' }) : inner ? { status: 'inner' } : found;
  const badge = (s: string, title: string) => <span className="lv-badge" data-kind={badgeKind(s)} title={title}>{s}</span>;
  let body;
  switch (shown.status) {
    case 'checking': body = <span className="lv-small lv-muted">Checking the game index</span>; break;
    case 'found': body = <>{badge('found', 'found')}<span className="lv-mono lv-muted lv-clip" title={shown.path}>{shown.path || 'in the index'}</span>{shown.modified ? <span className="lv-small lv-muted" style={{ flex: 'none' }}>{M.liveShortDate(shown.modified).slice(0, 10)}</span> : null}</>; break;
    case 'ambiguous': body = <>{badge('ambiguous', 'Several game files have this name')}<span className="lv-small lv-muted">Pick one:</span>
      <div className="lv-cands">{shown.candidates.slice(0, 8).map(c => <Btn key={c.path + c.name} kind="quiet" extra="lv-cand" title={'Use ' + (c.path || c.name)} onClick={() => onPick(c.path || c.name)}><span className="lv-mono lv-clip">{c.path || c.name}</span></Btn>)}</div></>; break;
    case 'missing': body = <>{badge('missing', 'No game file or class has this name')}<span className="lv-small lv-muted lv-clip">Not in the game index</span></>; break;
    case 'inner': body = <>{badge('inner', 'A widget inside its Widget Blueprint: not a file, so the index cannot check it')}<span className="lv-small lv-muted lv-clip">Widget inside the Blueprint</span></>; break;
    case 'no-index': body = <>{badge('?', 'Not checked')}<span className="lv-small lv-muted lv-clip">No Unreal index: run the index job</span></>; break;
    case 'unknown': case 'empty': body = <>{badge('?', 'Not checked')}<span className="lv-small lv-muted lv-clip">Could not check the name</span></>; break;
    default: M.unreachable(shown);
  }
  return <div className="lv-bind-status" aria-live="polite">{body}</div>;
}

/** A name input with a search of the index: results show under it, a click takes one. */
function NameField({ label, value, onChange, data, scope, entryKey, field, placeholder }: { label: string; value: string; onChange: (v: string) => void; data: LiveData; scope: string; entryKey: string; field: string; placeholder: string }) {
  const p = useProject();
  const [hits, setHits] = useState<V.IndexHit[] | null>(null);
  const [note, setNote] = useState('');
  const [checked, setChecked] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  useEffect(() => {
    const q = value.trim();
    if (q.length < 2 || q === checked) { setHits(null); return undefined; }
    let live = true;
    const t = setTimeout(() => {
      void p.searchIndex(q).then(r => {
        if (!live) return;
        if (!r.ok) { setNote(isAbsent(r) ? 'No game index route on this server.' : 'Search failed: ' + r.message); setHits([]); return; }
        setNote(r.value.hits.length ? '' : r.value.noIndex ? 'No Unreal index yet: run the index job in Tracker, Missing game names.' : 'No game name matches.');
        setHits(r.value.hits);
      });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [p, value, checked]);
  const pick = (v: string) => { onChange(v); setChecked(v); setHits(null); input.current?.focus(); };
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const list = [...(e.currentTarget.closest('.lv-name')?.querySelectorAll<HTMLButtonElement>('.lv-hit') ?? [])];
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape' && hits) { e.preventDefault(); e.stopPropagation(); setHits(null); input.current?.focus(); }
    else if (e.key === 'ArrowDown' && hits && list.length) { e.preventDefault(); list[Math.min(list.length - 1, i + 1)]?.focus(); }
    else if (e.key === 'ArrowUp' && i >= 0) { e.preventDefault(); (i > 0 ? list[i - 1] : input.current)?.focus(); }
  };
  return <div className="lv-field lv-name" onKeyDown={onKey}>{label}
    <input ref={input} className="lv-input lv-mono" value={value} placeholder={placeholder} spellCheck={false} autoComplete="off" aria-label={label} aria-controls={hits ? listId : undefined} aria-expanded={!!hits}
      onChange={e => onChange(e.target.value)} onBlur={e => { if (!e.currentTarget.closest('.lv-name')?.contains(e.relatedTarget as Node | null)) setChecked(value.trim()); }} />
    {hits ? <div id={listId} className="lv-hits" role="listbox" aria-label={'Game names for ' + label}>
      {note ? <div className="lv-small lv-muted" style={{ padding: '3px 4px' }}>{note}</div> : null}
      {hits.slice(0, 12).map(r => <button key={r.kind + r.path + r.name} type="button" className="lv-hit" role="option" aria-selected={false} title={r.path} onClick={() => pick(r.name)}>
        <span className="lv-mono lv-clip">{r.name}</span><span className="lv-badge" style={{ marginLeft: 'auto' }}>{r.kind}</span><span className="lv-mono lv-muted lv-clip lv-hit-path">{r.path + (r.line ? ':' + r.line : '')}</span></button>)}
    </div> : null}
    <StatusLine data={data} scope={scope} entryKey={entryKey} field={field} name={checked} onPick={pick} />
  </div>;
}
function useBindingWrite(data: LiveData, say: Say) {
  const p = useProject();
  const author = useAuthor();
  const save = useSave(say);
  return (scope: 'screens' | 'elements', key: string, binding: Record<string, string | null> | null, okText: string, saved: () => void) =>
    save('bindings file', ['bindings'], () => p.client.saveBindings(p.projectId, { expectedRevision: data.bindings?.revision ?? 0, ...M.liveBindingBody(scope, key, binding), ...(author ? { author } : {}) }), okText, saved);
}
function Unavailable({ data }: { data: LiveData }) {
  const e = data.errors.bindings;
  return e ? <p className="lv-small lv-muted" style={{ margin: '0 0 6px' }}>{isAbsent(e) ? 'This server gives no bindings yet.' : 'Bindings could not load: ' + e.message}</p> : null;
}

/** Inspector block of a screen: widget, class, definition, note. */
export function ScreenBindings({ data, screen }: { data: LiveData; screen: string }) {
  const before = useMemo(() => M.liveBindingScreen(data.bindings, screen), [data.bindings, screen]);
  const [draft, setDraft] = useState(before);
  const [msg, say] = useMsg();
  const [busy, setBusy] = useState(false);
  const write = useBindingWrite(data, say);
  const dirty = (['widget', 'class', 'definition', 'note'] as const).some(k => draft[k] !== before[k]);
  useDirty(dirty);
  const save = async (binding: Record<string, string> | null, okText: string) => { setBusy(true); const done = await write('screens', screen, binding, okText, () => setDraft(before)); setBusy(false); return done; };
  const field = (k: 'widget' | 'class' | 'definition', label: string, placeholder: string) => <NameField label={label} value={draft[k]} onChange={v => setDraft(d => ({ ...d, [k]: v }))} data={data} scope="screens" entryKey={screen} field={k} placeholder={placeholder} />;
  return <div>
    <Unavailable data={data} />
    {field('widget', 'Widget Blueprint', 'WBP_ name or asset path')}{field('class', 'C++ class', 'UCLASS name')}{field('definition', 'Definition (data asset)', 'DA_ or DT_ name')}
    <Field label="Note"><textarea rows={2} value={draft.note} placeholder="Why this binding, what differs" aria-label="Binding note" onChange={e => setDraft(d => ({ ...d, note: e.target.value }))} /></Field>
    <div className="lv-actions"><Btn kind="main" disabled={!dirty || busy} onClick={() => void save({ widget: draft.widget.trim(), class: draft.class.trim(), definition: draft.definition.trim(), note: draft.note.trim() }, 'Screen binding saved')}>Save</Btn>
      {before.bound ? <ConfirmBtn label="Remove" confirm="Confirm remove" onConfirm={() => void save(null, 'Screen binding removed')} /> : null}</div>
    <MsgLine msg={msg} />
  </div>;
}

/** Element block: widget, class, asset, verdict, note. */
export function ElementBinding({ data, id }: { data: LiveData; id: string }) {
  const before = useMemo(() => M.liveBindingElement(data.bindings, id), [data.bindings, id]);
  const [draft, setDraft] = useState(before);
  const [msg, say] = useMsg();
  const [busy, setBusy] = useState(false);
  const write = useBindingWrite(data, say);
  const dirty = (['widget', 'class', 'asset', 'verdict', 'note'] as const).some(k => (draft[k] ?? '') !== (before[k] ?? ''));
  useDirty(dirty);
  const save = async (binding: Record<string, string | null> | null, okText: string) => { setBusy(true); const done = await write('elements', id, binding, okText, () => setDraft(before)); setBusy(false); return done; };
  const field = (k: 'widget' | 'class' | 'asset', label: string, placeholder: string) => <NameField label={label} value={draft[k]} onChange={v => setDraft(d => ({ ...d, [k]: v }))} data={data} scope="elements" entryKey={id} field={k} placeholder={placeholder} />;
  const titles = { REUSE: 'The game widget exists and fits', EXTEND: 'The game widget exists and needs a change', NEW: 'The game has no widget for this' } as const;
  return <div>
    <Unavailable data={data} />
    {field('widget', 'Widget', 'Widget name in the Blueprint')}{field('class', 'Class', 'UCLASS name')}{field('asset', 'Asset', 'T_, M_, MI_ name')}
    <div className="lv-field">Verdict<div className="lv-chips" role="group" aria-label="Verdict">{M.LIVE_VERDICTS.map(v => <button key={v} type="button" className="lv-chip" aria-pressed={draft.verdict === v} title={titles[v]} onClick={() => setDraft(d => ({ ...d, verdict: d.verdict === v ? null : v }))}>{v}</button>)}</div></div>
    <Field label="Note"><textarea rows={2} value={draft.note} placeholder="What to reuse, extend or make" aria-label="Binding note of the element" onChange={e => setDraft(d => ({ ...d, note: e.target.value }))} /></Field>
    <div className="lv-actions"><Btn kind="main" disabled={!dirty || busy} onClick={() => void save({ widget: draft.widget.trim(), class: draft.class.trim(), asset: draft.asset.trim(), verdict: draft.verdict, note: draft.note.trim() }, 'Element binding saved')}>Save</Btn>
      {before.bound ? <ConfirmBtn label="Remove" confirm="Confirm remove" onConfirm={() => void save(null, 'Element binding removed')} /> : null}</div>
    <MsgLine msg={msg} />
  </div>;
}

/** Tracker: the names that the game index does not have. */
export function MissingNames({ data }: { data: LiveData }) {
  const p = useProject();
  const err = data.errors.bindings;
  const doc = data.bindings;
  if (err) return <div className="lv-panel" style={{ borderRadius: 'var(--radius,.375rem)' }}><Empty>{isAbsent(err) ? 'This server gives no bindings yet.' : 'Bindings could not load.'}</Empty></div>;
  const list = M.liveMissingNames(doc);
  const resolved = M.liveHasResolution(doc);
  const noIndex = doc?.indexPresent === false;
  const groups: [string, V.MissingName[]][] = [['Bindings', list.filter(m => m.scope !== 'native')], ['Native names of the tracker', list.filter(m => m.scope === 'native')]];
  return <div className="lv-panel" style={{ borderRadius: 'var(--radius,.375rem)' }}>
    <div className="lv-small lv-muted" style={{ margin: '0 0 4px' }}>{noIndex ? 'No Unreal index yet: every name is unchecked. Run the index job (it needs project.json game.root).' : resolved ? 'Game names that the Unreal index does not have, or has more than once.' : 'The server gives no resolution yet. Run the index job, then reload.'}</div>
    {resolved && !noIndex && !list.length ? <Empty>Every bound name is in the game index.</Empty> : null}
    {groups.map(([title, items]) => {
      if (!items.length) return null;
      // Ambiguous names first: one pick fixes them.
      const sorted = items.slice().sort((a, b) => (a.status === b.status ? 0 : a.status === 'ambiguous' ? -1 : 1));
      return <div key={title}>
        <div className="lv-subgroup">{title + ' (' + items.length + ')'}</div>
        {sorted.slice(0, 80).map(m => {
          const screen = m.scope === 'screens' ? m.key : m.scope === 'elements' ? data.idScreens.get(M.liveNormId(m.key)) ?? null : m.key && data.index.byId.has(m.key) ? m.key : null;
          const where = m.scope === 'native' ? (screen ? data.index.byId.get(screen)?.title ?? screen : 'native name') : m.field + ' of ' + m.key;
          const body = <><span className="lv-sev" data-sev={m.status === 'ambiguous' ? 'warning' : 'error'} title={m.status} /><span style={{ flex: 1, minWidth: 0 }}><span className="lv-mono lv-clip" style={{ display: 'block' }} title={m.name}>{m.name}</span><span className="lv-small lv-muted lv-clip" style={{ display: 'block' }} title={where}>{m.status + ' \u00b7 ' + where}</span></span></>;
          const k = m.scope + '|' + m.key + '|' + m.field + '|' + m.name;
          return screen ? <button key={k} type="button" className="lv-row" style={{ alignItems: 'stretch' }} title={'Open ' + where} onClick={() => { p.open(screen, stateOf(data, screen)); if (m.scope === 'elements') p.selectElement(m.key); }}>{body}</button>
            : <div key={k} className="lv-row" style={{ alignItems: 'stretch', cursor: 'default' }}>{body}</div>;
        })}
        {items.length > 80 ? <div className="lv-small lv-muted">{(items.length - 80) + ' more.'}</div> : null}
      </div>;
    })}
    <JobControl type="unreal-index" buttons={[['Index the game again', {}]]} jobKey="unreal-index:tracker" />
  </div>;
}
