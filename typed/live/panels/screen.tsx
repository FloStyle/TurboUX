// Inspector blocks of a live screen: the authored spec (9.5) and the concepts of artists or Figma (9.8).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { LiveData } from '../store.ts';
import { useAuthor, useDirty, useMemoState, useMsg, useProject, useSave, useTopic } from '../hooks.ts';
import { Btn, Details, Empty, Field, JobControl, Loading, MsgLine, needAuthor } from '../ui.tsx';
import * as M from '../model.ts';
import type { C } from '../views.ts';
import type * as V from '../views.ts';
import type { JobEntry } from '../store.ts';
import { isAbsent } from '../api.ts';
import * as G from '../guards.ts';

const IMAGE_TYPES = ['image/png', 'image/jpeg'];
const IMAGE_MAX = 16 * 1048576;

// ---------- spec ----------
export function specSummary(data: LiveData, screen: string): string {
  const s = data.specs.get(screen);
  if (!s || !s.exists) return data.errors[`spec:${screen}`] || s ? 'none' : '?';
  return s.data.length + ' data \u00b7 ' + s.intents.length + ' intents';
}
/** The spec editor of a screen. The parent keys it by the spec revision: new data remounts it. */
export function SpecBlock({ data, screen }: { data: LiveData; screen: string }) {
  const p = useProject();
  const author = useAuthor();
  const err = data.errors[`spec:${screen}`];
  const loaded = data.specs.get(screen) ?? null;
  const base = useMemo(() => M.liveSpecDraft(loaded), [loaded]);
  const before = useMemo(() => JSON.stringify(M.liveSpecBody(base)), [base]);
  const [spec, setSpec] = useState(base);
  const [editing, setEditing] = useState<ReadonlySet<number>>(new Set());
  const [msg, say] = useMsg();
  const save = useSave(say);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(M.liveSpecBody(spec)) !== before;
  useDirty(dirty);
  const focusLast = useRef<'data' | 'intent' | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusLast.current) return;
    const sel = focusLast.current === 'data' ? '.lv-spec-data .lv-issue:last-child input' : '.lv-spec-intents .lv-issue:last-child input';
    box.current?.querySelector<HTMLInputElement>(sel)?.focus();
    focusLast.current = null;
  });
  if (err) return <p className="lv-small lv-muted">{isAbsent(err) ? 'This server gives no screen spec yet.' : 'The spec could not load: ' + err.message}</p>;
  if (!loaded) return <Loading />;
  const setData = (i: number, patch: Partial<C.SpecDataField>) => setSpec(s => ({ ...s, data: s.data.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
  const setIntent = (i: number, patch: Partial<C.Intent>) => setSpec(s => ({ ...s, intents: s.intents.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
  const measured = spec.intents.filter(i => i.source === 'measured').length;
  const go = async () => {
    setBusy(true);
    await save('spec of this screen', [`spec:${screen}`], () => p.client.saveSpec(p.projectId, screen, { expectedRevision: loaded.revision, spec: M.liveSpecBody(spec), ...(author ? { author } : {}) }), 'Spec saved', () => setSpec(base));
    setBusy(false);
  };
  const text = (value: string, label: string, ph: string, set: (v: string) => void) => <Field label={label}><input className="lv-input" value={value} placeholder={ph} aria-label={label} onChange={e => set(e.target.value)} /></Field>;
  return <div className="lv-spec" ref={box}>
    {!loaded.exists ? <p className="lv-small lv-muted" style={{ margin: '0 0 6px' }}>No spec file for this screen yet. Save makes one.</p> : null}
    <div className="lv-sub-head"><span>Data</span><span>{spec.data.length}</span></div>
    <div className="lv-spec-data">{!spec.data.length ? <Empty>No data field.</Empty> : spec.data.map((row, i) => {
      const edit = editing.has(i);
      const inp = (k: 'field' | 'type' | 'owner' | 'read' | 'event' | 'note', label: string, ph: string) => <Field label={label}><input className="lv-input" value={row[k] ?? ''} placeholder={ph} aria-label={label + ' of data field ' + (i + 1)} onChange={e => setData(i, { [k]: e.target.value })} /></Field>;
      return <div key={i} className="lv-issue">
        <div className="lv-item-head" style={{ alignItems: 'center' }}><span className="lv-mono lv-clip" style={{ flex: 1 }} title={row.field}>{row.field || '(no name)'}</span>{row.type ? <span className="lv-badge">{row.type}</span> : null}
          <span className="lv-small lv-muted lv-clip" style={{ maxWidth: '40%' }} title={'Owner ' + (row.owner || 'not set')}>{row.owner || 'no owner'}</span>
          <Btn kind="quiet" aria-label={(edit ? 'Stop editing ' : 'Edit ') + 'data field ' + (row.field || i + 1)} onClick={() => setEditing(s => { const n = new Set(s); if (edit) n.delete(i); else n.add(i); return n; })}>{edit ? 'Done' : 'Edit'}</Btn>
          <Btn kind="quiet" icon title="Remove data field" aria-label={'Remove data field ' + (row.field || i + 1)} onClick={() => { setEditing(new Set()); setSpec(s => ({ ...s, data: s.data.filter((_, j) => j !== i) })); }}>{'\u00d7'}</Btn></div>
        {edit ? <><div className="lv-pair">{inp('field', 'Field', 'player.level')}{inp('type', 'Type', 'int, text, list')}</div><div className="lv-pair">{inp('owner', 'Owner', 'Team or person')}{inp('read', 'Read', 'When it is read')}</div>{inp('event', 'Event', 'Event that changes it')}{inp('note', 'Note', '')}</>
          : row.note || row.read || row.event ? <div className="lv-small lv-muted lv-clamp">{[row.read && 'read ' + row.read, row.event && 'on ' + row.event, row.note].filter(Boolean).join(' \u00b7 ')}</div> : null}
      </div>;
    })}</div>
    <div className="lv-actions" style={{ margin: '2px 0 8px' }}><Btn onClick={() => { const n = spec.data.length; focusLast.current = 'data'; setSpec(s => ({ ...s, data: [...s.data, { field: '', type: '', owner: author, read: '', event: '', note: '' }] })); setEditing(s => new Set([...s, n])); }}>Add data field</Btn></div>
    <div className="lv-sub-head"><span>Intents</span><span>{measured + ' measured, ' + (spec.intents.length - measured) + ' authored'}</span></div>
    <div className="lv-spec-intents">{!spec.intents.length ? <Empty>No intent. Freeze measures them from the action bar.</Empty> : spec.intents.map((it, i) => {
      if (it.source === 'measured') return <div key={i} className="lv-intent" title="Measured by freeze: read-only"><span style={{ flex: 1, minWidth: 0 }}><span className="lv-clip" style={{ display: 'block' }}>{it.label || it.id}</span>
        <span className="lv-mono lv-muted lv-clip" style={{ display: 'block' }}>{[it.pad, it.key].filter(Boolean).join(' / ')}</span></span><span className="lv-badge" title={it.states.length + ' states: ' + it.states.join(', ')}>measured</span></div>;
      const inp = (k: 'label' | 'pad' | 'key', label: string, ph: string, cls = '') => <input className={('lv-input ' + cls).trim()} value={it[k] ?? ''} placeholder={ph} aria-label={label + ' of intent ' + (i + 1)} onChange={e => setIntent(i, { [k]: e.target.value })} />;
      return <div key={i} className="lv-issue">
        <div className="lv-issue-head">{inp('label', 'Label', 'Label, for example Back')}<Btn kind="quiet" icon title="Remove intent" aria-label={'Remove intent ' + (it.label || i + 1)} onClick={() => setSpec(s => ({ ...s, intents: s.intents.filter((_, j) => j !== i) }))}>{'\u00d7'}</Btn></div>
        <div className="lv-pair">{inp('pad', 'Pad', 'Pad button', 'lv-mono')}{inp('key', 'Key', 'Key', 'lv-mono')}</div>
        <StatesInput value={it.states} label={'States of intent ' + (i + 1)} onChange={st => setIntent(i, { states: st as C.StateId[] })} />
      </div>;
    })}</div>
    <div className="lv-actions" style={{ margin: '2px 0 8px' }}><Btn onClick={() => { focusLast.current = 'intent'; setSpec(s => ({ ...s, intents: [...s.intents, { id: '', label: '', pad: '', key: '', states: [], source: 'authored' }] })); }}>Add intent</Btn></div>
    <div className="lv-sub-head"><span>Focus</span></div>
    <div className="lv-pair">{text(spec.focus.onOpen, 'On open', 'Element ID', v => setSpec(s => ({ ...s, focus: { ...s.focus, onOpen: v } })))}{text(spec.focus.afterBack, 'After back', 'Element ID', v => setSpec(s => ({ ...s, focus: { ...s.focus, afterBack: v } })))}</div>
    {text(spec.focus.note, 'Focus note', '', v => setSpec(s => ({ ...s, focus: { ...s.focus, note: v } })))}
    <Field label="Dependencies"><DepsInput value={spec.dependencies} onChange={d => setSpec(s => ({ ...s, dependencies: d }))} /></Field>
    {text(spec.reviewer, 'Reviewer', 'Name', v => setSpec(s => ({ ...s, reviewer: v })))}
    <div className="lv-actions"><Btn kind="main" disabled={!dirty || busy} onClick={() => void go()}>Save spec</Btn><Btn kind="quiet" disabled={!dirty} onClick={() => { setSpec(base); setEditing(new Set()); say(''); }}>Revert</Btn></div>
    <MsgLine msg={msg} />
  </div>;
}
/** A list typed as text: the text stays as typed, the list follows it. */
function StatesInput({ value, label, onChange }: { value: readonly string[]; label: string; onChange: (v: string[]) => void }) {
  const [t, setT] = useState(value.join(', '));
  return <input className="lv-input lv-mono" value={t} placeholder="States, comma separated" aria-label={label} onChange={e => { setT(e.target.value); onChange(M.liveSplitList(e.target.value)); }} />;
}
function DepsInput({ value, onChange }: { value: readonly string[]; onChange: (v: string[]) => void }) {
  const [t, setT] = useState(value.join('\n'));
  return <textarea rows={2} value={t} placeholder="One per line: service, screen, data" aria-label="Dependencies, one per line" onChange={e => { setT(e.target.value); onChange(M.liveSplitList(e.target.value)); }} />;
}

// ---------- concepts ----------
export const conceptCount = (data: LiveData, screen: string) => M.liveConceptRows(data.concepts, screen).filter(c => c.status === 'open').length;
function imageUrl(p: ReturnType<typeof useProject>, c: C.ConceptView): string | null {
  if (c.imageUrl && /^\/live\//.test(c.imageUrl)) return c.imageUrl;
  return c.image ? p.client.staticUrl(p.projectId, 'concept', c.screen, c.id, c.image) : null;
}
function ConceptImage({ url, title }: { url: string | null; title: string }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  if (!url) return <span className="lv-noimg lv-concept-img">No picture</span>;
  if (broken) return <span className="lv-noimg lv-concept-img">Picture not found</span>;
  return <img src={url} alt={'Concept ' + title} loading="lazy" className="lv-concept-img" onError={() => setBroken(true)} />;
}
function ConceptItem({ c, data, screen }: { c: C.ConceptView; data: LiveData; screen: string }) {
  const p = useProject();
  useTopic('concept');
  const author = useAuthor();
  const [msg, say] = useMsg();
  const save = useSave(say);
  const url = imageUrl(p, c);
  const shown = p.concept();
  const on = shown.id === c.id;
  const canShow = !!p.hooks.showConcept && !!url;
  const show = (patch?: Partial<{ opacity: number; blend: 'normal' | 'difference' }>) => { if (url) p.showConcept({ id: c.id, url }, patch); };
  const setStatus = (status: C.ConceptStatus) => void save('concept', ['concepts'], () => p.client.saveConcept(p.projectId, { expectedRevision: c.revision, screen: c.screen, id: c.id, status, ...(author ? { author } : {}) }), 'Concept ' + status);
  return <div className="lv-item lv-concept">
    <div className="lv-item-head"><span className="lv-clip" style={{ flex: 1, fontWeight: 600 }} title={c.title}>{c.title}</span><span className="lv-badge" data-kind={c.status === 'open' ? 'warning' : 'info'}>{M.liveLabel(c.status)}</span></div>
    <div className="lv-small lv-muted">{[c.author, M.liveShortDate(c.date), c.state, c.layers ? 'with layers' : null].filter(Boolean).join(' \u00b7 ')}</div>
    <ConceptImage url={url} title={c.title} />
    <div className="lv-actions">
      <Btn kind={on ? 'main' : ''} disabled={!canShow} aria-pressed={on} title={canShow ? (on ? 'Hide the concept in the Live view' : 'Draw the concept over the Live view') : 'Open the Live view of this screen: the application draws the concept there'} onClick={() => (on ? p.showConcept(null) : show())}>{on ? 'Hide' : 'Show'}</Btn>
      {c.status !== 'applied' ? <Btn kind="quiet" title="Mark the concept as applied" onClick={() => setStatus('applied')}>Applied</Btn> : null}
      {c.status !== 'dropped' ? <Btn kind="quiet" title="Mark the concept as dropped" onClick={() => setStatus('dropped')}>Drop</Btn> : <Btn kind="quiet" onClick={() => setStatus('open')}>Reopen</Btn>}
    </div>
    {on ? <div className="lv-concept-ctl">
      <input type="range" min={0} max={100} step={5} value={Math.round(shown.opacity * 100)} aria-label="Opacity of the concept" onChange={e => show({ opacity: Number(e.target.value) / 100 })} />
      <span className="lv-small lv-muted" style={{ width: '3em', textAlign: 'right' }}>{Math.round(shown.opacity * 100) + ' %'}</span>
      <select aria-label="Blend of the concept" value={shown.blend} onChange={e => show({ blend: e.target.value === 'difference' ? 'difference' : 'normal' })}><option value="normal">Normal</option><option value="difference">Difference</option></select>
    </div> : null}
    <JobControl type="concept-diff" buttons={[['Diff with the screen', { screen, concept: c.id, propose: false }], ['Diff and propose overrides', { screen, concept: c.id, propose: true }]]} jobKey={'concept-diff:' + c.id} render={j => <DiffResult j={j} />} />
    <MsgLine msg={msg} />
    {void data}
  </div>;
}
/** The job result names the diff file (diff.json of tux concept diff); an older result carries the lists. */
function DiffResult({ j }: { j: JobEntry }) {
  const p = useProject();
  const r = j.result;
  const [doc, setDoc] = useState<{ s: 'loading' } | { s: 'error'; message: string } | { s: 'doc'; d: Record<string, unknown> } | null>(null);
  const diffUrl = typeof r?.diff === 'string' && r.diff.startsWith('/') ? r.diff : null;
  useEffect(() => {
    if (!diffUrl) return undefined;
    const ctrl = new AbortController();
    setDoc({ s: 'loading' });
    void p.client.staticJson(diffUrl, ctrl.signal).then(x => { if (!ctrl.signal.aborted) setDoc(x.ok && G.isObj(x.value) ? { s: 'doc', d: x.value } : { s: 'error', message: x.ok ? 'not a diff' : x.message }); });
    return () => ctrl.abort();
  }, [p, diffUrl]);
  if (j.status === 'failed' || !r) return null;
  const d: Record<string, unknown> | null = diffUrl ? (doc?.s === 'doc' ? doc.d : null) : r;
  if (diffUrl && doc?.s === 'loading') return <Loading text="Loading the diff" />;
  if (diffUrl && doc?.s === 'error') return <div className="lv-small lv-muted">{'The diff could not load: ' + doc.message}</div>;
  if (!d) return null;
  const n = (v: unknown) => (Array.isArray(v) ? v.length : typeof v === 'number' ? v : 0);
  const matched = G.list(d['matched'] ?? d['pairs']);
  const changed = matched.filter(m => G.isObj(m) && m['changed'] !== false && (m['changed'] || m['delta']));
  const proposed = n(d['proposed']);
  const name = (x: unknown) => (G.isObj(x) ? G.str(x['nid']) || G.str(x['id']) || G.str(x['name']) || '?' : typeof x === 'string' && x ? x : '?');
  const delta = (v: unknown) => (Array.isArray(v) ? ' ' + v.join(' ') : G.isObj(v) ? ' ' + Object.entries(v).map(([k, x]) => k + ' ' + String(x)).join(' ') : '');
  return <div className="lv-small" style={{ margin: '4px 0 0' }}>
    <div>{[matched.length + ' matched (' + changed.length + ' changed)', n(d['layersOnly'] ?? d['layersWithoutElement']) + ' layers with no element', n(d['elementsOnly'] ?? d['elementsWithoutLayer']) + ' elements with no layer'].join(' \u00b7 ')}</div>
    {proposed ? <div className="lv-muted">{proposed + ' proposed overrides: accept or drop them in Overrides.'}</div> : null}
    {changed.slice(0, 12).map((m, i) => G.isObj(m) ? <div key={i} className="lv-mono lv-muted lv-clip" title={JSON.stringify(m['delta'] ?? '')}>{name(m['element']) + ' <- ' + name(m['layer']) + delta(m['delta'])}</div> : null)}
  </div>;
}
function UploadConcept({ data, screen }: { data: LiveData; screen: string }) {
  const p = useProject();
  const author = useAuthor();
  const [msg, say] = useMsg();
  const s = data.index.byId.get(screen);
  const [title, setTitle] = useState('');
  const [state, setState] = useState(s?.defaultState ?? '');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const go = async () => {
    const f = file.current?.files?.[0];
    const who = needAuthor(author, say);
    if (!who) return;
    if (!f) { say('Choose a PNG or JPEG picture first.', 'error'); return; }
    if (!IMAGE_TYPES.includes(f.type)) { say('The picture must be PNG or JPEG.', 'error'); return; }
    if (f.size > IMAGE_MAX) { say('The picture is larger than 16 MB.', 'error'); return; }
    // The service names a new concept: the POST returns its id, then the picture goes to that id.
    setBusy(true); say('Uploading ' + Math.round(f.size / 1024) + ' KB');
    const made = await p.client.saveConcept(p.projectId, { screen: screen as C.ScreenId, state: (state || null) as C.StateId | null, title: title.trim() || f.name, author: who });
    const fail = (r: { kind: string; message: string } & { ok: false }) => { setBusy(false); say(r.kind === 'conflict' ? 'The concept list changed on the server. Try again.' : r.kind === 'not-found' ? 'This server has no concept upload yet.' : r.message, 'error'); if (r.kind === 'conflict') p.invalidate(['concepts']); };
    if (!made.ok) { fail(made); return; }
    // The revision of the new concept.json: the picture write checks it.
    const up = await p.client.uploadConcept(p.projectId, screen, made.value.id ?? '', f, f.type, who, made.value.revision ?? null);
    if (!up.ok) { fail(up); return; }
    setBusy(false); say(''); setTitle(''); if (file.current) file.current.value = '';
    p.toast('Concept uploaded'); p.changed(['concepts']);
  };
  return <div className="lv-upload">
    <Field label="Title"><input className="lv-input" placeholder="Title, for example Artist pass 2" maxLength={120} aria-label="Title of the new concept" value={title} onChange={e => setTitle(e.target.value)} /></Field>
    <Field label="State"><select aria-label="State of the concept" value={state} onChange={e => setState(e.target.value)}><option value="">Any state</option>{(s?.states ?? []).map(x => <option key={x.id} value={x.id}>{x.title}</option>)}</select></Field>
    <Field label="Picture (PNG or JPEG, 16 MB maximum)"><input ref={file} type="file" accept={IMAGE_TYPES.join(',')} className="lv-file" aria-label="Picture of the concept, PNG or JPEG" /></Field>
    <div className="lv-actions"><Btn kind="main" disabled={busy} onClick={() => void go()}>Upload</Btn></div><MsgLine msg={msg} />
  </div>;
}
export function ConceptsBlock({ data, screen }: { data: LiveData; screen: string }) {
  const p = useProject();
  const [addOpen, setAddOpen] = useMemoState('concepts.add.' + screen, false);
  const err = data.errors.concepts;
  const rows = M.liveConceptRows(data.concepts, screen);
  return <div>
    {err ? <p className="lv-small lv-muted" style={{ margin: '0 0 6px' }}>{isAbsent(err) ? 'This server gives no concepts yet.' : 'Concepts could not load: ' + err.message}</p> : null}
    {!p.hooks.showConcept ? <p className="lv-small lv-muted" style={{ margin: '0 0 6px' }}>Show draws a concept in the Live view; this application gives no concept tool.</p> : null}
    {!rows.length && !err ? <Empty>No concept for this screen.</Empty> : null}
    {rows.map(c => <ConceptItem key={c.screen + '/' + c.id + ':' + c.revision} c={c} data={data} screen={screen} />)}
    <Details label="Add a concept" open={addOpen} onToggle={setAddOpen}><UploadConcept data={data} screen={screen} /></Details>
  </div>;
}
export type { V };
