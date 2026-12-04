// Exchange with the outside: the kit and the intake of a page made with it (9.9), the sync with the
// source page and the page to publish (9.11), and the Share section. An intake page is untrusted: the
// panel links to its sandboxed route and shows its report as text.
import { useEffect, useRef, useState } from 'react';
import type { JobEntry, Kind, LiveData } from '../store.ts';
import { useAuthor, useMemoState, useMsg, useProject } from '../hooks.ts';
import { Btn, Details, Empty, ErrorBox, Field, JobControl, Loading, MsgLine, needAuthor } from '../ui.tsx';
import * as M from '../model.ts';
import { isAbsent } from '../api.ts';
import { SectionHead, View } from './common.tsx';
import type { C } from '../views.ts';

const PAGE_MAX = 16 * 1048576;
const size = (n: number | null) => (n == null ? '' : n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const sameSite = (u: string) => /^\/live\//.test(u);

// ---------- intake ----------
export const INTAKE_KINDS: readonly Kind[] = ['summary', 'intake'];
export function IntakeSection() {
  return <View kinds={INTAKE_KINDS}>{(data, reload) => <IntakeBody data={data} reload={reload} />}</View>;
}
function ReportView({ name, revision }: { name: string; revision: number }) {
  const p = useProject();
  const [state, setState] = useState<{ s: 'loading' } | { s: 'none'; text: string } | { s: 'report'; checks: M.IntakeCheck[] }>({ s: 'loading' });
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const ctrl = new AbortController();
    void p.client.intakeItem(p.projectId, name, ctrl.signal).then(r => {
      if (ctrl.signal.aborted) return;
      if (!r.ok) { setState({ s: 'none', text: r.status === 404 ? 'No report yet. Run the check.' : 'The report could not load: ' + r.message }); return; }
      const checks = M.liveIntakeSummary(r.value.report);
      setState(checks.length ? { s: 'report', checks } : { s: 'none', text: 'No report yet. Run the check.' });
    });
    return () => ctrl.abort();
  }, [p, name, revision]);
  if (state.s === 'loading') return <Loading text="Loading the report" />;
  if (state.s === 'none') return <Empty>{state.text}</Empty>;
  return <div className="lv-intake-report">{state.checks.map(ch => {
    const bad = ch.ok === false || (ch.ok == null && ch.count > 0);
    return <Details key={ch.check} label={<><span className="lv-sev" data-sev={bad ? 'warning' : 'ok'} role="img" aria-label={bad ? 'To check' : 'OK'} />{' ' + M.liveLabel(ch.check.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase())}</>} count={String(ch.count)} open={open.has(ch.check)} onToggle={o => setOpen(s => { const n = new Set(s); if (o) n.add(ch.check); else n.delete(ch.check); return n; })}>
      {ch.items.map((x, i) => <div key={i} className="lv-mono lv-muted" style={{ overflowWrap: 'anywhere' }}>{M.liveItemText(x)}</div>)}</Details>;
  })}</div>;
}
function UploadPage({ data, onUploaded }: { data: LiveData; onUploaded: (name: string) => void }) {
  const p = useProject();
  const author = useAuthor();
  const [msg, say] = useMsg();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const go = async () => {
    const f = file.current?.files?.[0];
    if (!f) { say('Choose the HTML page first.', 'error'); return; }
    if (f.size > PAGE_MAX) { say('The page is larger than 16 MB.', 'error'); return; }
    const n = M.liveSafeName(name, '');
    if (!n) { say('Write a name: letters, digits and dashes.', 'error'); return; }
    if (!needAuthor(author, say)) return;
    setBusy(true); say('Uploading ' + size(f.size));
    // A name that exists replaces its page: the revision of that page goes with the upload (409 when stale).
    const known = M.liveIntakeRows(data.intake).find(r => r.name === n);
    const r = await p.client.uploadIntake(p.projectId, n, f, author, known ? known.revision : 0);
    setBusy(false);
    if (r.ok) { say(''); setName(''); if (file.current) file.current.value = ''; p.toast('Intake page uploaded: ' + n); onUploaded(n); p.changed(['intake']); }
    else say(isAbsent(r) ? 'This server has no intake upload yet.' : r.kind === 'conflict' ? 'The page changed on the server. Reload, then upload again.' : r.message, 'error');
  };
  return <div className="lv-upload">
    <Field label="Page (HTML, 16 MB maximum)"><input ref={file} type="file" accept=".html,.htm,text/html" className="lv-file" aria-label="HTML page made with the kit" onChange={e => { const f = e.target.files?.[0]; if (f && !name.trim()) setName(M.liveSafeName(f.name.replace(/\.html?$/i, ''), 'page')); }} /></Field>
    <Field label="Name"><input className="lv-input lv-mono" placeholder="name, for example shop-v2" maxLength={40} spellCheck={false} aria-label="Name of the intake page" value={name} onChange={e => setName(e.target.value)} /></Field>
    <div className="lv-actions"><Btn kind="main" disabled={busy} onClick={() => void go()}>Upload</Btn></div><MsgLine msg={msg} />
  </div>;
}
function IntakeBody({ data, reload }: { data: LiveData; reload: () => void }) {
  const p = useProject();
  const rows = M.liveIntakeRows(data.intake);
  const [open, setOpen] = useMemoState<string | null>('intake.open', null);
  const err = data.errors.intake;
  return <>
    <SectionHead title="Intake" sub={rows.length ? rows.length + (rows.length === 1 ? ' page' : ' pages') : ''} reload={reload} />
    <div className="lv-group">Kit</div><p className="lv-small lv-muted" style={{ margin: '4px 0' }}>One HTML file for a colleague who prototypes with a model: stage, grid, tokens, fonts, components and the rules.</p>
    <JobControl type="kit" buttons={[['Make the kit', {}]]} />
    <div className="lv-group">Upload a page</div><p className="lv-small lv-muted" style={{ margin: '4px 0' }}>The page runs in a sandbox with no access to this server.</p>
    <UploadPage data={data} onUploaded={setOpen} />
    <div className="lv-group"><span>Pages</span><span>{rows.length}</span></div>
    {err && err.status !== 404 ? <ErrorBox error={err} retry={() => p.invalidate(['intake'])} /> : !rows.length ? <Empty>{err ? 'This server lists no intake page yet.' : 'No page yet.'}</Empty>
      : <div role="list" aria-label="Intake pages">{rows.map(r => <IntakeRow key={r.name} r={r} expanded={open === r.name} toggle={() => setOpen(open === r.name ? null : r.name)} />)}</div>}
  </>;
}
function IntakeRow({ r, expanded, toggle }: { r: C.IntakeEntry; expanded: boolean; toggle: () => void }) {
  const p = useProject();
  const sandbox = r.url && sameSite(r.url) ? r.url : p.client.staticUrl(p.projectId, 'intake', r.name);
  const [checks, setChecks] = useState(0);
  return <div data-intake={r.name} role="listitem">
    <button type="button" className="lv-row" aria-expanded={expanded} onClick={toggle}><span style={{ flex: 1, minWidth: 0 }}><span className="lv-mono lv-clip" style={{ display: 'block' }}>{r.name}</span>
      <span className="lv-small lv-muted" style={{ display: 'block' }}>{[M.liveShortDate(r.date), size(r.bytes), r.checked ? 'checked' : 'not checked'].filter(Boolean).join(' \u00b7 ')}</span></span></button>
    {expanded ? <div className="lv-panel">
      <div className="lv-actions" style={{ margin: '0 0 6px' }}><a className="lv-btn" href={sandbox} target="_blank" rel="noopener noreferrer" title="Open the page in a sandboxed tab">Open in a tab</a>
        {p.hooks.openIntake ? <Btn onClick={() => p.hooks.openIntake?.(r.name)}>Open in TurboUX</Btn> : null}</div>
      {r.reports.filter(sameSite).length ? <div className="lv-actions" style={{ margin: '0 0 6px' }}>{r.reports.filter(sameSite).map(u => <a key={u} className="lv-btn lv-btn-quiet" href={u} target="_blank" rel="noopener noreferrer" title={'Open ' + (u.split('/').pop() ?? u)}>{u.split('/').pop()}</a>)}</div> : null}
      <JobControl type="intake-check" buttons={[['Run the check', { name: r.name }]]} jobKey={'intake-check:' + r.name} render={j => <CheckDone j={j} onDone={() => setChecks(n => n + 1)} />} />
      <div className="lv-small lv-muted" style={{ margin: '6px 0 2px' }}>Report: grid edges, double navigation, raw values, fonts</div>
      <ReportView name={r.name} revision={r.revision * 1000 + checks} />
    </div> : null}
  </div>;
}
/** A finished check: the report view reads the report again. */
function CheckDone({ j, onDone }: { j: JobEntry; onDone: () => void }) {
  const seen = useRef<string | null>(null);
  useEffect(() => { const id = (j.jobId ?? '') + j.status; if (seen.current !== id) { seen.current = id; onDone(); } }, [j, onDone]);
  return null;
}

// ---------- sync ----------
export const SYNC_KINDS: readonly Kind[] = ['summary', 'flow'];
export function SyncSection() {
  return <View kinds={SYNC_KINDS}>{(data, reload) => <SyncBody data={data} reload={reload} />}</View>;
}
function List({ title, items, render }: { title: string; items: readonly string[]; render: (x: string) => React.ReactNode }) {
  const [open, setOpen] = useState(items.length <= 8);
  return items.length ? <Details label={title} count={String(items.length)} open={open} onToggle={setOpen}>{items.slice(0, 200).map((x, i) => <div key={x + i}>{render(x)}</div>)}</Details> : null;
}
function SyncResult({ j, data }: { j: JobEntry; data: LiveData }) {
  const p = useProject();
  if (!j.result) return null;
  const r = M.liveSyncResult(j.result);
  // A conflict stops the sync: the list shows whatever the job status (an older server fails the job).
  if (j.status !== 'done' && !r.conflicts.length) return null;
  return <div className="lv-sync-result">
    {r.conflicts.length ? <div className="lv-notice" role="alert">{r.conflicts.length + ' modules changed in the project and in the page since the last split. The sync stopped. Decide per module: keep theirs or ours (tux split --theirs or --ours).'}</div> : null}
    {!r.conflicts.length && !r.changedModules.length && !r.changedStates.length ? <Empty>The page has no change since the last sync.</Empty> : null}
    <List title="Conflicts" items={r.conflicts} render={m => <div className="lv-mono" style={{ color: 'var(--chrome-error,#f2a79d)', overflowWrap: 'anywhere' }}>{m}</div>} />
    <List title="Changed modules" items={r.changedModules} render={m => <div className="lv-mono lv-clip" title={m}>{m}</div>} />
    <List title="Changed states" items={r.changedStates} render={s => { const screen = data.index.stateScreen.get(s); return screen ? <button type="button" className="lv-link lv-mono lv-clip" style={{ display: 'block' }} title={'Open ' + s} onClick={() => p.open(screen, s)}>{s}</button> : <div className="lv-mono lv-clip">{s}</div>; }} />
  </div>;
}
function PublishResult({ j }: { j: JobEntry }) {
  const p = useProject();
  if (j.status !== 'done' || !j.result) return null;
  const sha = M.liveSyncResult(j.result).sha256;
  if (!sha) return null;
  const copy = async () => { try { await navigator.clipboard.writeText(sha); p.toast('sha256 copied'); } catch { p.toast('Copy is blocked; select the text'); } };
  return <div className="lv-small" style={{ margin: '4px 0 0' }}><div className="lv-muted">sha256</div><code className="lv-mono lv-sha" tabIndex={0} title="sha256 of the page">{sha}</code>
    <div className="lv-actions"><Btn kind="quiet" onClick={() => void copy()}>Copy sha256</Btn></div></div>;
}
function SyncBody({ data, reload }: { data: LiveData; reload: () => void }) {
  const src = data.summary?.source ?? null;
  return <>
    <SectionHead title="Sync" reload={reload} />
    <div className="lv-group">Source page</div>
    {src && (src.path || src.file) ? <dl className="lv-kv">
      <dt>Path</dt><dd className="lv-mono">{src.path ?? src.file}</dd>
      {src.sha256 ? <><dt>sha256</dt><dd className="lv-mono"><span className="lv-clip" style={{ display: 'block' }} title={src.sha256}>{src.sha256}</span></dd></> : null}
      {src.splitAt ? <><dt>Split</dt><dd>{M.liveShortDate(src.splitAt)}</dd></> : null}
    </dl> : <p className="lv-small lv-muted" style={{ margin: '4px 0' }}>The project names no source page (project.json source.path), or the server does not give it.</p>}
    <p className="lv-small lv-muted" style={{ margin: '4px 0' }}>Sync copies the page, splits it, captures the golden set and compares it with the last one. It never overwrites a module that changed on both sides.</p>
    <JobControl type="sync" buttons={[['Sync with the page', {}, 'main']]} render={j => <SyncResult j={j} data={data} />} />
    <div className="lv-group">Publish</div><p className="lv-small lv-muted" style={{ margin: '4px 0' }}>The exact single page built from the project modules. Copy it to the game tree yourself: the tool never writes there.</p>
    <JobControl type="publish-page" buttons={[['Build the page', {}]]} render={j => <PublishResult j={j} />} />
  </>;
}

// ---------- share ----------
export const SHARE_KINDS: readonly Kind[] = ['summary'];
export function ShareSection() {
  return <View kinds={SHARE_KINDS}>{(_, reload) => <ShareBody reload={reload} />}</View>;
}
function ShareBody({ reload }: { reload: () => void }) {
  const p = useProject();
  const reports: readonly [string, string, C.JobType | null][] = [['lint', 'Lint report', null], ['flow', 'Flow report', 'flow'], ['tracker', 'Tracker report', 'tracker'], ['golden', 'Golden report', null]];
  return <>
    <SectionHead title="Share" reload={reload} />
    <div className="lv-group">Single file</div><p className="lv-small lv-muted" style={{ margin: '4px 0' }}>One HTML file that opens with no server. Light leaves out the videos.</p>
    <JobControl type="export" buttons={[['Export full', { lite: false }, 'main'], ['Export light', { lite: true }]]} />
    <div className="lv-group">Golden set</div><p className="lv-small lv-muted" style={{ margin: '4px 0' }}>Capture every state again. Lint, freeze and tracker read this set.</p>
    <JobControl type="golden" buttons={[['Capture golden set', {}]]} />
    <div className="lv-group">Reports</div><p className="lv-small lv-muted" style={{ margin: '4px 0' }}>Each job writes its report. Build makes the flow or tracker report now.</p>
    {reports.map(([name, label, job]) => <div key={name} className="lv-row" style={{ cursor: 'default' }}><a className="lv-link" href={p.client.reportUrl(p.projectId, name)} target="_blank" rel="noopener noreferrer" style={{ flex: 1 }}>{label}</a>
      {job ? <Btn kind="quiet" title={'Run the ' + job + ' job'} onClick={() => void p.startJob(job, {}, 'report:' + name)}>Build</Btn> : null}</div>)}
    <div style={{ marginTop: 6 }}><JobControl type="flow" buttons={[]} jobKey="report:flow" /><JobControl type="tracker" buttons={[]} jobKey="report:tracker" /></div>
    <div className="lv-group">Live page</div><div className="lv-actions"><a className="lv-btn" href={p.client.playUrl(p.projectId)} target="_blank" rel="noopener noreferrer">Open in a browser tab</a></div>
  </>;
}
