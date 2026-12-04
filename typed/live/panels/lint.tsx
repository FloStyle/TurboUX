// Lint section, the finding rows and the decision forms of the owner (9.6).
import { memo, useMemo, useState, type ReactNode } from 'react';
import type { Kind, LiveData } from '../store.ts';
import { useAuthor, useDirty, useMemoState, useMsg, useProject, useSave } from '../hooks.ts';
import { Btn, DecisionBadge, Details, Empty, ErrorBox, Field, JobControl, MsgLine, needAuthor } from '../ui.tsx';
import * as M from '../model.ts';
import type { C } from '../views.ts';
import { isAbsent } from '../api.ts';
import { SectionHead, View, stateOf } from './common.tsx';

export const LINT_KINDS: readonly Kind[] = ['summary', 'flow', 'lint', 'decisions'];
const PAGE = 40;
const canDecide = (data: LiveData) => data.has.has('decisions') && !(data.errors.decisions && isAbsent(data.errors.decisions));
const DECISION_TITLE: Record<C.DecisionKind, string> = { exception: 'Accepted on purpose: not an error', fix: 'Must be fixed in the source', wontfix: 'Known, will not be fixed' };
const decisionLabel = (d: C.DecisionKind) => (d === 'wontfix' ? 'won\u2019t fix' : d);

/** The decision under edit, shared by the rows of one view: one form at a time. */
export interface Deciding { key: string | null; set: (key: string | null) => void }
function useDeciding(scope: string): Deciding {
  const [key, set] = useMemoState<string | null>('lint.deciding.' + scope, null);
  return useMemo(() => ({ key, set }), [key, set]);
}

/** Decision form for one key: a finding key, or a group key "<rule>|<screen>". */
function DecisionForm({ decKey, current, data, label, onDone }: { decKey: string; current: M.DecisionShown | null; data: LiveData; label: string; onDone: () => void }) {
  const p = useProject();
  const author = useAuthor();
  const [msg, say] = useMsg();
  const save = useSave(say);
  const [decision, setDecision] = useState<C.DecisionKind | null>(current?.decision ?? null);
  const [owner, setOwner] = useState(current?.owner ?? author);
  const [reason, setReason] = useState(current?.reason ?? '');
  useDirty(reason !== (current?.reason ?? '') || decision !== (current?.decision ?? null));
  const write = (body: Pick<C.DecisionsBody, 'set' | 'remove'>, okText: string) => save('decision file', ['decisions', 'lint'], () => p.client.saveDecisions(p.projectId, { expectedRevision: data.decisions?.revision ?? 0, ...body, ...(author ? { author } : {}) }), okText);
  const go = async () => {
    if (!needAuthor(author, say)) return;
    if (!decision) { say('Choose exception, fix or won\u2019t fix.', 'error'); return; }
    if (!reason.trim()) { say('Write the reason: the next reader needs it.', 'error'); return; }
    if (await write({ set: { [decKey]: { decision, owner: owner.trim(), reason: reason.trim() } } }, 'Decision saved')) onDone();
  };
  return <div className="lv-decide">
    <div className="lv-small lv-muted lv-clip" title={decKey}>{label}</div>
    <div className="lv-chips" role="group" aria-label={'Decision for ' + label}>{M.LIVE_DECISIONS.map(d => <button key={d} type="button" className="lv-chip" aria-pressed={decision === d} title={DECISION_TITLE[d]} onClick={() => setDecision(d)}>{decisionLabel(d)}</button>)}</div>
    <Field label="Owner"><input className="lv-input" value={owner} placeholder="Owner" aria-label="Owner of the decision" onChange={e => setOwner(e.target.value)} /></Field>
    <Field label="Reason"><textarea rows={2} value={reason} placeholder="Reason" maxLength={2000} aria-label="Reason of the decision" onChange={e => setReason(e.target.value)} /></Field>
    <div className="lv-actions"><Btn kind="main" onClick={() => void go()}>Save decision</Btn>
      {current && current.scope !== 'lint' && current.key === decKey ? <Btn kind="quiet" onClick={() => void write({ remove: [decKey] }, 'Decision cleared').then(done => { if (done) onDone(); })}>Clear</Btn> : null}</div>
    <MsgLine msg={msg} />
  </div>;
}

/** hideRule: the list already names the rule (the owner block), so the line shows the state. */
export const FindingRow = memo(function FindingRow({ f, data, deciding, hideRule = false, decide = true }: { f: M.ShownFinding; data: LiveData; deciding: Deciding; hideRule?: boolean; decide?: boolean }) {
  const p = useProject();
  const where = [f.state, f.file ? f.file + (f.line ? ':' + f.line : '') : null, f.element].filter(Boolean).join(' \u00b7 ');
  const d = M.liveDecisionOf(data.decisions, f, f.screenId);
  const line = hideRule ? where || f.rule : f.rule + (where ? ' \u00b7 ' + where : '');
  const target = f.screenId;
  const body = <>
    <span className="lv-sev" data-sev={d?.decision === 'exception' ? 'info' : f.severity} title={f.severity} role="img" aria-label={f.severity} />
    <span style={{ flex: 1, minWidth: 0 }}><span className="lv-clamp" style={{ fontSize: 12 }}>{f.message}</span><span className="lv-mono lv-muted lv-clip" style={{ display: 'block' }} title={f.rule + ' ' + where}>{line}</span>
      {d ? <span className="lv-small lv-clip" style={{ display: 'block', marginTop: 1 }}><DecisionBadge d={d} />{d.owner || d.reason ? ' ' + [d.owner, d.reason].filter(Boolean).join(': ') : ''}</span> : null}</span>
    {f.fresh ? <span className="lv-badge" data-kind="new">New</span> : null}
  </>;
  const row = target ? <button type="button" className="lv-row" style={{ alignItems: 'stretch' }} title={'Open ' + target + (f.state ? ', state ' + f.state : '')} onClick={() => p.open(target, stateOf(data, target, f.state))}>{body}</button>
    : <div className="lv-row" style={{ alignItems: 'stretch', cursor: 'default' }}>{body}</div>;
  if (!decide || !canDecide(data)) return row;
  const key = M.liveFindingKey(f);
  const open = deciding.key === key;
  return <div className="lv-finding">
    <div className="lv-finding-row">{row}<Btn kind="quiet" extra="lv-decide-btn" aria-expanded={open} aria-label={(open ? 'Close the decision of ' : 'Decide ') + f.rule + (f.state ? ' on ' + f.state : '')} onClick={() => deciding.set(open ? null : key)}>{open ? 'Close' : 'Decide'}</Btn></div>
    {open ? <DecisionForm decKey={key} current={d} data={data} label="This finding" onDone={() => deciding.set(null)} /> : null}
  </div>;
});
/** A page of findings: 40 first, then more on request, so hundreds of rows stay fluid. */
export function FindingList({ findings, data, deciding, pageKey }: { findings: readonly M.ShownFinding[]; data: LiveData; deciding: Deciding; pageKey: string }) {
  const [limit, setLimit] = useMemoState('lint.more.' + pageKey, PAGE);
  return <div>
    {findings.slice(0, limit).map((f, i) => <FindingRow key={M.liveFindingKey(f) + '#' + i} f={f} data={data} deciding={deciding} />)}
    {findings.length > limit ? <Btn kind="quiet" extra="lv-more" onClick={() => setLimit(limit + PAGE * 4)}>{'Show ' + Math.min(PAGE * 4, findings.length - limit) + ' more of ' + (findings.length - limit)}</Btn> : null}
  </div>;
}
/** Per screen group: one line per rule, with the decision of the group key "<rule>|<screen>". */
export function RuleDecisions({ g, data, deciding }: { g: M.LintGroup; data: LiveData; deciding: Deciding }) {
  if (!g.screen || !canDecide(data)) return null;
  const screen = g.screen;
  const rules = new Map<string, number>();
  for (const f of g.findings) rules.set(f.rule, (rules.get(f.rule) ?? 0) + 1);
  return <div className="lv-rule-decisions">{[...rules].map(([rule, n]) => {
    const key = M.liveGroupKey(rule, screen);
    const own = data.decisions?.decisions[key];
    const d: M.DecisionShown | null = own ? { decision: own.decision, owner: own.owner ?? null, reason: own.reason ?? '', scope: 'group', key } : null;
    const open = deciding.key === key;
    return <div key={rule}>
      <div className="lv-finding-row" style={{ alignItems: 'center' }}><span className="lv-mono lv-clip" style={{ flex: 1 }} title={rule + ' on ' + g.title}>{rule}</span><span className="lv-num">{n}</span><DecisionBadge d={d} />
        <Btn kind="quiet" extra="lv-decide-btn" aria-expanded={open} aria-label={'Decide every ' + rule + ' finding on ' + g.title} onClick={() => deciding.set(open ? null : key)}>{open ? 'Close' : 'Decide all'}</Btn></div>
      {open ? <DecisionForm decKey={key} current={d} data={data} label={n + ' ' + rule + ' findings on ' + g.title} onDone={() => deciding.set(null)} /> : null}
    </div>;
  })}</div>;
}

export function LintSection() {
  return <View kinds={LINT_KINDS}>{(data, reload) => <LintBody data={data} reload={reload} />}</View>;
}
type SevFilter = C.Severity | null;
function LintBody({ data, reload }: { data: LiveData; reload: () => void }) {
  const p = useProject();
  const [rule, setRule] = useMemoState<string | null>('lint.rule', null);
  const [severity, setSeverity] = useMemoState<SevFilter>('lint.severity', null);
  const [fresh, setFresh] = useMemoState('lint.fresh', false);
  const [undecided, setUndecided] = useMemoState('lint.undecided', false);
  const [openGroups, setOpenGroups] = useMemoState<readonly string[]>('lint.open', []);
  const [mustOpen, setMustOpen] = useMemoState('lint.must', true);
  const deciding = useDeciding('section');
  // The owner block has its own form: a finding open there does not open in its screen group too.
  const mustDeciding = useDeciding('must');
  const lint = data.lint;
  const decided = (f: C.Finding & { mustDecide?: boolean }, s: string | null) => !!M.liveDecisionOf(data.decisions, f, s);
  const all = useMemo(() => M.liveLintGroups(lint, data.index), [lint, data.index]);
  const res = useMemo(() => M.liveLintGroups(lint, data.index, { rule, severity, fresh, keep: undecided ? (f, s) => !M.liveDecisionOf(data.decisions, f, s) : null }), [lint, data.index, data.decisions, rule, severity, fresh, undecided]);
  const must = useMemo(() => M.liveMustDecide(lint, data.index, data.decisions), [lint, data.index, data.decisions]);
  const head = <><SectionHead title="Lint" sub={lint?.date ? M.liveShortDate(lint.date) : ''} reload={reload} /><JobControl type="lint" buttons={[['Run lint', {}, 'main']]} /></>;
  if (data.errors.lint) return <>{head}<ErrorBox error={data.errors.lint} retry={() => p.invalidate(['lint'])} /></>;
  if (!lint) return <>{head}<Empty>No lint result yet. Run lint to check the rules.</Empty></>;
  const undecidedCount = all.groups.reduce((a, g) => a + g.findings.filter(f => !decided(f, g.screen)).length, 0);
  const t = all.total;
  const shown = res.groups.reduce((a, g) => a + g.findings.length, 0);
  const pickRule = (r: string) => setRule(rule === r ? null : r);
  let mustBlock: ReactNode = null;
  if (must.total) mustBlock = <div className={'lv-must' + (must.open ? ' lv-must-open' : '')}>
    <Details label="Double navigation" count={must.open ? must.open + ' open' : 'decided'} open={mustOpen} onToggle={setMustOpen}>
      <p className="lv-small lv-muted" style={{ margin: '0 0 4px' }}>Two tab axes on one page. The owner decides each finding: exception, fix or will not fix.</p>
      {must.groups.map(g => <div key={g.id}>
        <div className="lv-group">{g.screen ? <button type="button" className="lv-link lv-clip" title={'Open ' + g.title} onClick={() => g.screen && p.open(g.screen, stateOf(data, g.screen))}>{g.title}</button> : <span>{g.title}</span>}<span title={g.open + ' of ' + g.findings.length + ' without a decision'}>{g.open ? String(g.open) : 'done'}</span></div>
        {g.findings.map((f, i) => <FindingRow key={M.liveFindingKey(f) + '#' + i} f={f} data={data} deciding={mustDeciding} hideRule />)}
      </div>)}
    </Details></div>;
  return <>
    {head}
    {data.errors.decisions && !isAbsent(data.errors.decisions) ? <ErrorBox error={data.errors.decisions} retry={() => p.invalidate(['decisions'])} /> : null}
    {mustBlock}
    <div className="lv-chips" role="group" aria-label="Filter findings">
      {(['error', 'warning', 'info'] as const).map(s => <button key={s} type="button" className="lv-chip" aria-pressed={severity === s} onClick={() => setSeverity(severity === s ? null : s)}><span className="lv-badge" data-kind={s} style={{ marginRight: 3 }}>{t[s]}</span>{s === 'error' ? 'errors' : s === 'warning' ? 'warnings' : 'info'}</button>)}
      <button type="button" className="lv-chip" aria-pressed={fresh} title="Findings that the baseline does not accept" onClick={() => setFresh(!fresh)}>{t.fresh + ' new'}</button>
      {canDecide(data) ? <button type="button" className="lv-chip" aria-pressed={undecided} title="Findings with no decision yet" onClick={() => setUndecided(!undecided)}>{undecidedCount + ' no decision'}</button> : null}
    </div>
    <table className="lv-rules" aria-label="Findings per rule. Select a rule to filter.">
      <thead><tr><th scope="col">Rule</th><th scope="col" title="Errors" aria-label="Errors">E</th><th scope="col" title="Warnings" aria-label="Warnings">W</th><th scope="col" title="Info" aria-label="Info">I</th></tr></thead>
      <tbody>{all.rules.map(r => <tr key={r.rule} tabIndex={0} aria-selected={rule === r.rule} title={r.describe || r.rule} onClick={() => pickRule(r.rule)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickRule(r.rule); } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = (e.key === 'ArrowDown' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling) as HTMLElement | null; n?.focus(); } }}>
        <td className="lv-mono">{r.rule}</td><td>{r.error || ''}</td><td>{r.warning || ''}</td><td>{r.info || ''}</td></tr>)}</tbody>
    </table>
    <div className="lv-small lv-muted" style={{ margin: '0 0 4px' }}>{shown + ' of ' + all.count + ' findings' + (rule ? ' \u00b7 ' + rule : '') + ' \u00b7 by screen'}</div>
    {!res.groups.length ? <Empty>No finding matches the filter.</Empty> : res.groups.map(g => {
      const counts = [g.error ? g.error + ' E' : '', g.warning ? g.warning + ' W' : '', g.info ? g.info + ' I' : ''].filter(Boolean).join(' ');
      const isOpen = openGroups.includes(g.id);
      return <Details key={g.id} label={g.title} count={counts} open={isOpen} onToggle={o => setOpenGroups(l => (o ? [...l, g.id] : l.filter(x => x !== g.id)))}>
        <RuleDecisions g={g} data={data} deciding={deciding} /><FindingList findings={g.findings} data={data} deciding={deciding} pageKey={g.id} />
      </Details>;
    })}
  </>;
}
/** The lint block of the screen inspector. */
export function ScreenLint({ data, screen }: { data: LiveData; screen: string }) {
  const deciding = useDeciding('inspector:' + screen);
  const g = useMemo(() => (data.lint ? M.liveLintGroups(data.lint, data.index).groups.find(x => x.screen === screen) ?? null : null), [data.lint, data.index, screen]);
  if (!data.lint) return <Empty>{data.errors.lint ? 'Lint result could not load.' : 'No lint result yet.'}</Empty>;
  if (!g) return <Empty>No finding on this screen.</Empty>;
  return <><RuleDecisions g={g} data={data} deciding={deciding} /><FindingList findings={g.findings} data={data} deciding={deciding} pageKey={'inspector:' + screen} /></>;
}
export function lintCount(data: LiveData, screen: string): string {
  const g = data.lint ? M.liveLintGroups(data.lint, data.index).groups.find(x => x.screen === screen) : null;
  return g ? [g.error ? g.error + ' E' : '', g.warning ? g.warning + ' W' : '', g.info ? g.info + ' I' : ''].filter(Boolean).join(' ') : '0';
}
