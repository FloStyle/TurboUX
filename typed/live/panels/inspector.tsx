// The inspector of a live frame (screen) and of a selected element.
import { memo, useMemo, useState, type ReactNode } from 'react';
import type { Kind, LiveData } from '../store.ts';
import { useAuthor, useDirty, useMemoState, useMsg, useProject, useTopic } from '../hooks.ts';
import { AuthorField, Btn, Details, Empty, JobControl, MsgLine, People, ProvChip, arrowKeys, needAuthor } from '../ui.tsx';
import * as M from '../model.ts';
import type * as V from '../views.ts';
import type { C } from '../views.ts';
import { CommentItem, View, stateOf } from './common.tsx';
import { TrackerEditor } from './tracker.tsx';
import { ElementBinding, ScreenBindings, bindingCoverage, elementBindingSummary, screenBindingSummary } from './game.tsx';
import { ScreenLint, lintCount } from './lint.tsx';
import { ConceptsBlock, SpecBlock, conceptCount, specSummary } from './screen.tsx';
import { ContractTools } from './design.tsx';
import { OverrideList, ProvenanceEditor } from './review.tsx';
import { failText } from '../hooks.ts';

/** A block of an inspector. The open blocks are kept per project, so a new selection keeps them. */
function Block({ id, label, count, children }: { id: string; label: string; count: string; children: ReactNode }) {
  const [open, setOpen] = useMemoState<readonly string[]>('inspector.open', ['tracker', 'comments', 'el-comments', 'el-prov', 'el-override', 'el-binding']);
  return <Details label={label} count={count} open={open.includes(id)} onToggle={o => setOpen(l => (o ? [...l, id] : l.filter(x => x !== id)))}>{children}</Details>;
}
const Thumb = memo(function Thumb({ src, title, id, isDefault, onOpen }: { src: string; title: string; id: string; isDefault: boolean; onOpen: () => void }) {
  const [broken, setBroken] = useState(false);
  return <button type="button" className="lv-thumb" role="listitem" data-default={String(isDefault)} title={title + ' (' + id + ')'} aria-label={'Open state ' + title} onClick={onOpen}>
    {broken ? <span className="lv-noimg">No picture</span> : <img src={src} alt="" loading="lazy" width={112} height={63} onError={() => setBroken(true)} />}<span className="lv-clip">{title}</span></button>;
});

export const screenKinds = (screen: string): readonly Kind[] => ['summary', 'flow', 'tracker', 'lint', 'decisions', 'feedback', 'provenance', 'overrides', 'contracts', 'ids', 'measure', 'bindings', 'concepts', 'presence', `spec:${screen}`];
export function ScreenInspector({ screen }: { screen: string }) {
  const kinds = useMemo(() => screenKinds(screen), [screen]);
  return <View kinds={kinds}>{data => <ScreenBody data={data} screen={screen} />}</View>;
}
function ScreenBody({ data, screen }: { data: LiveData; screen: string }) {
  const p = useProject();
  const author = useAuthor();
  const s = data.index.byId.get(screen);
  if (!s) return <Empty>{'Screen ' + screen + ' is not in this project.'}</Empty>;
  const here = M.livePresenceByScreen(data.presence, author).get(s.id);
  const row = M.liveTrackerRows(data.index, data.tracker).find(r => r.id === s.id);
  const cover = bindingCoverage(data).get(s.id);
  const comments = M.liveCommentGroups(data.feedback, data.index, data.idScreens, { open: true, screen: s.id }).groups.flatMap(g => g.comments);
  const measured = data.provRows.some(r => r.screens);
  const used = data.provRows.filter(r => r.screens?.includes(s.id));
  const contract = M.liveContractRows(data.index, data.contracts).find(r => r.id === s.id);
  const overrides = M.liveOverrideRows(data.overrides, data.index).rows.filter(r => r.screen === s.id);
  const spec = data.specs.get(s.id);
  return <>
    <div className="lv-item-head"><h2 className="lv-title" style={{ flex: 1 }}>{s.title}</h2><People list={here} /></div>
    <p className="lv-meta">{data.index.groupTitle(s.group) + ' \u00b7 ' + s.pattern.join(', ') + ' \u00b7 '}<span className="lv-mono">{s.id}</span></p>
    {s.note ? <p className="lv-small lv-muted lv-clamp" style={{ margin: '-4px 0 8px' }} title={s.note}>{s.note}</p> : null}
    <div className="lv-small lv-muted">{s.states.length + ' states'}</div>
    {s.states.length ? <div className="lv-strip" role="list" aria-label={'States of ' + s.title} onKeyDown={e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') arrowKeys({ ...e, key: e.key === 'ArrowRight' ? 'ArrowDown' : 'ArrowUp', currentTarget: e.currentTarget, preventDefault: () => e.preventDefault() } as typeof e, '.lv-thumb'); }}>
      {s.states.map(st => <Thumb key={st.id} src={p.client.thumbUrl(p.projectId, st.id, 384)} title={st.title} id={st.id} isDefault={st.id === s.defaultState} onOpen={() => p.open(s.id, st.id)} />)}</div> : <Empty>No state.</Empty>}
    {row ? <Block id="tracker" label="Tracker" count={(row.evidence ?? 'E?') + ' \u00b7 ' + M.liveLabel(row.game)}><TrackerEditor key={row.id + ':' + (data.tracker?.revision ?? 0)} row={row} data={data} /></Block> : null}
    <Block id="spec" label="Spec" count={specSummary(data, s.id)}><SpecBlock key={s.id + ':' + (spec?.revision ?? -1)} data={data} screen={s.id} /></Block>
    <Block id="bindings" label="Game bindings" count={screenBindingSummary(data, s.id) + (cover ? ' \u00b7 ' + cover.bound + '/' + cover.total : '')}>
      {cover ? <p className="lv-small lv-muted" style={{ margin: '0 0 6px' }}>{cover.bound + ' of ' + cover.total + ' mapped elements have a binding. Bind an element in its element panel.'}</p> : null}
      <ScreenBindings key={s.id + ':' + (data.bindings?.revision ?? 0)} data={data} screen={s.id} /></Block>
    <Block id="lint" label="Lint" count={lintCount(data, s.id)}><ScreenLint data={data} screen={s.id} /></Block>
    <Block id="comments" label="Open comments" count={String(comments.length)}>{comments.length ? comments.map(c => <CommentItem key={c.id} c={c} data={data} />) : <Empty>{data.errors.feedback ? 'Comments could not load.' : 'No open comment on this screen.'}</Empty>}</Block>
    <Block id="concepts" label="Concepts" count={String(conceptCount(data, s.id))}><ConceptsBlock data={data} screen={s.id} /></Block>
    <Block id="prov" label="AI content" count={measured ? String(used.length) : '?'}>{!measured ? <><p className="lv-small lv-muted" style={{ margin: '0 0 4px' }}>Screen use is not measured yet.</p><JobControl type="tracker" buttons={[['Measure screen use', {}]]} jobKey="tracker-inspector" /></>
      : used.length ? used.map(r => <div key={r.key} className="lv-item"><div className="lv-item-head"><span className="lv-clamp" style={{ flex: 1 }}>{r.standsFor || r.match}</span><ProvChip value={r.provenance} /></div><div className="lv-mono lv-muted lv-clip" title={r.match}>{r.match}</div></div>) : <Empty>No provenance record matches this screen.</Empty>}</Block>
    {contract ? <Block id="contract" label="Contract" count={contract.contract ? 'r' + contract.contract.revision : 'none'}>
      <div className="lv-small lv-muted">{contract.contract ? 'Revision ' + contract.contract.revision + ', frozen ' + M.liveShortDate(contract.contract.date) : 'Not frozen.'}</div><ContractTools row={contract} /></Block> : null}
    <Block id="overrides" label="Overrides" count={String(overrides.length)}><OverrideList rows={overrides} data={data} empty={data.errors.overrides ? 'Overrides could not load.' : 'No override on this screen.'} /></Block>
  </>;
}

// ---------- element ----------
export const ELEMENT_KINDS: readonly Kind[] = ['summary', 'flow', 'feedback', 'provenance', 'overrides', 'ids', 'measure', 'tokens', 'bindings'];
export function ElementInspector({ message }: { message: V.SelectedMessage }) {
  return <View kinds={ELEMENT_KINDS}>{data => <ElementBody data={data} message={message} />}</View>;
}
const colorLike = (v: string) => /^(#|rgb|hsl)/i.test(v.trim());
function ElementBody({ data, message }: { data: LiveData; message: V.SelectedMessage }) {
  const el = message.element;
  const mapEntry = el.id ? M.liveFindId(data.maps, el.id) : null;
  const screen = message.screen ?? (mapEntry && mapEntry.screen !== '_shared' ? mapEntry.screen : null) ?? (message.state ? data.index.stateScreen.get(message.state) ?? null : null);
  const hasId = !!el.id && !/ :: /.test(el.id);
  const r = el.rect;
  const style = Object.entries(el.style);
  let off = 0;
  const styleRows = style.map(([k, v]) => {
    const tok = M.liveTokenOf(data.tokens, k, v, el.tokens[k] ?? null);
    if (tok && 'off' in tok && tok.off) off++;
    return <StyleRow key={k} prop={k} value={v} tok={tok} />;
  });
  const prov = M.liveElementProvenance(el, data.provRows);
  const provRow = { provenance: prov.value, note: prov.rule?.note ?? '', target: prov.target, match: prov.rule ? prov.rule.match : prov.target && 'selector' in prov.target ? prov.target.selector : '' };
  const comments = el.id ? M.liveCommentGroups(data.feedback, data.index, data.idScreens, { open: false, element: el.id }).groups.flatMap(g => g.comments) : [];
  const ov = M.liveOverrideRows(data.overrides, data.index).rows.filter(o => (el.id && o.target.id === el.id) || (el.path && o.target.path === el.path) || (el.inserted && o.id === el.inserted));
  const bindId = hasId ? el.id : '';
  return <>
    <h2 className="lv-title lv-mono" style={{ fontSize: 13 }}>{el.id || 'Element with no ID'}</h2>
    <p className="lv-meta">{[el.component || mapEntry?.component || 'No component', screen ? data.index.byId.get(screen)?.title ?? screen : null, hasId ? null : 'auto ID', el.inserted ? 'inserted' : null].filter(Boolean).join(' \u00b7 ')}</p>
    <dl className="lv-kv">
      {r ? <><dt title="Rectangle">Rectangle</dt><dd className="lv-mono">{(() => { const [x, y, w, h] = r.map(n => Math.round(n * 10) / 10); return 'x ' + x + '  y ' + y + '  w ' + w + '  h ' + h; })()}</dd></> : null}
      {el.text ? <><dt title="Text">Text</dt><dd>{el.text}</dd></> : null}
      {el.path || el.selector ? <><dt title="Path">Path</dt><dd className="lv-mono"><span className="lv-clip" style={{ display: 'block' }} title={el.path || el.selector}>{el.path || el.selector}</span></dd></> : null}
      {message.state ? <><dt title="State">State</dt><dd className="lv-mono">{message.state}</dd></> : null}
    </dl>
    <AuthorField />
    <Block id="el-style" label="Style" count={style.length + (off ? ' \u00b7 ' + off + ' off token' : '')}>
      {style.length ? <dl className="lv-kv lv-kv-style">{styleRows}</dl> : <Empty>No style values in the message.</Empty>}
      {data.errors.tokens && style.length ? <p className="lv-small lv-muted" style={{ margin: '4px 0 0' }}>No token registry: token names are not shown.</p> : null}</Block>
    <Block id="el-binding" label="Game binding" count={elementBindingSummary(data, bindId)}>{bindId ? <ElementBinding key={bindId + ':' + (data.bindings?.revision ?? 0)} data={data} id={bindId} /> : <Empty>This element has no mapped ID, so no binding can name it.</Empty>}</Block>
    <Block id="el-prov" label="AI content" count={M.liveLabel(prov.value)}>
      <div className="lv-item-head" style={{ margin: '0 0 4px' }}><ProvChip value={prov.value} /><span className="lv-mono lv-muted lv-clip" title={provRow.match}>{prov.rule ? (prov.rule.kind === 'asset' ? 'asset ' : 'rule ') + prov.rule.match : 'No rule names this element'}</span></div>
      {prov.note ? <p className="lv-small lv-muted" style={{ margin: '0 0 6px' }}>{prov.note}</p> : null}
      <ProvenanceEditor key={el.id + el.path + ':' + (data.provenance?.revision ?? 0)} row={provRow} data={data} title={el.id} withAuthor={false} /></Block>
    <Block id="el-comments" label="Comments" count={comments.filter(M.liveCommentOpen).length + ' open'}>
      {comments.map(c => <CommentItem key={c.id} c={c} data={data} showElement={false} />)}{comments.length ? null : <Empty>No comment on this element.</Empty>}
      <NewComment key={(el.id || el.path) + ':' + (data.feedback?.revision ?? 0)} message={message} screen={screen} hasId={hasId} /></Block>
    <Block id="el-override" label="Override" count={ov.length ? ov.map(o => M.liveLabel(o.status)).join(', ') : '0'}><OverrideList rows={ov} data={data} empty="No override. Use Edit in the Live view to change this element." /></Block>
  </>;
}
function StyleRow({ prop, value, tok }: { prop: string; value: string; tok: M.TokenMatch | null }) {
  return <><dt title={prop}>{prop}</dt><dd className="lv-mono"><span style={{ display: 'block' }} className="lv-clip" title={value}>{colorLike(value) ? <span className="lv-swatch" style={{ background: value }} aria-hidden="true" /> : null}{value}</span>
    {tok ? (tok.name ? <span className="lv-tok-name" title={'Token ' + tok.name}>{tok.name}</span> : <span className="lv-badge" data-kind="warning" title="This value is not in the token registry">off token</span>) : null}</dd></>;
}
function NewComment({ message, screen, hasId }: { message: V.SelectedMessage; screen: string | null; hasId: boolean }) {
  const p = useProject();
  const author = useAuthor();
  const [msg, say] = useMsg();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useDirty(!!text.trim());
  const el = message.element;
  const add = async () => {
    const who = needAuthor(author, say);
    if (!who) return;
    if (!text.trim()) { say('Write the comment first.', 'error'); return; }
    if (!el.id) { say('This element has no ID to attach a comment.', 'error'); return; }
    setBusy(true); say('Saving');
    const comment: C.NewComment = { elementId: el.id, idSource: hasId ? 'map' : 'auto', stateKey: message.key || el.stateKey, text: text.trim() };
    if (screen) comment.screen = screen as C.ScreenId;
    if (message.state) comment.state = message.state as C.StateId;
    if (el.path || el.selector) comment.selector = el.path || el.selector;
    if (el.rect) comment.rect = el.rect;
    const r = await p.client.saveFeedback(p.projectId, { action: 'add', comment, author: who });
    setBusy(false);
    if (r.ok) { setText(''); say(''); p.toast('Comment added'); p.changed(['feedback']); } else say(failText(r), 'error');
  };
  return <>
    <textarea rows={3} maxLength={2000} placeholder="Comment on this element" aria-label={'New comment on ' + (el.id || 'this element')} value={text} onChange={e => setText(e.target.value)} />
    <div className="lv-actions"><Btn kind="main" disabled={busy} onClick={() => void add()}>Add comment</Btn></div><MsgLine msg={msg} />
  </>;
}

// ---------- layers (9.12) ----------
const LAYER_PAGE = 300;
/** The element tree of the current state, as the page sends it. A row selects its element in the page. */
export function Layers({ nodes }: { nodes: readonly V.TreeNode[] | null }) {
  const p = useProject();
  useTopic('layers');
  const selected = p.layers().selected;
  const [query, setQuery] = useMemoState('layers.query', '');
  const [limit, setLimit] = useState(LAYER_PAGE);
  const rows = useMemo(() => (nodes ? M.liveLayerRows(nodes, query) : []), [nodes, query]);
  const total = nodes?.length ?? 0;
  const head = <div className="lv-head"><h2>Layers</h2>{total ? <span className="lv-sub">{total + ' elements'}</span> : null}</div>;
  if (!nodes) return <>{head}<Empty>Open the Live view of a screen to list its elements.</Empty></>;
  if (!total) return <>{head}<Empty>The page sent no element for this state.</Empty></>;
  const shown = rows.slice(0, limit);
  // One row takes the Tab stop: the selected row, else the first one. Arrow keys move inside the tree.
  const tabKey = shown.some(n => M.liveLayerKey(n) === selected) ? selected : shown[0] ? M.liveLayerKey(shown[0]) : null;
  return <>
    {head}
    <input className="lv-input lv-search" type="search" placeholder="Find an ID, component or path" value={query} aria-label="Find a layer" onChange={e => { setQuery(e.target.value); setLimit(LAYER_PAGE); }} />
    <div className="lv-layers" role="tree" aria-label="Elements of the current state" onKeyDown={e => arrowKeys(e, '.lv-layer')}>
      {!rows.length ? <Empty>No element matches.</Empty> : shown.map(n => <LayerRow key={n.i} n={n} selected={M.liveLayerKey(n) === selected} tabbable={M.liveLayerKey(n) === tabKey} />)}
    </div>
    {rows.length > limit ? <Btn kind="quiet" extra="lv-more" onClick={() => setLimit(limit + LAYER_PAGE)}>{'Show ' + Math.min(LAYER_PAGE, rows.length - limit) + ' more of ' + (rows.length - limit)}</Btn> : null}
  </>;
}
const LayerRow = memo(function LayerRow({ n, selected, tabbable }: { n: M.LayerRow; selected: boolean; tabbable: boolean }) {
  const p = useProject();
  const key = M.liveLayerKey(n);
  const label = n.id || (n.path.split('>').pop() ?? '').trim() || n.path;
  return <button type="button" className="lv-layer" role="treeitem" aria-level={n.depth + 1} aria-selected={selected} tabIndex={tabbable ? 0 : -1} data-key={key} title={(n.id ? n.id + '\n' : '') + n.path}
    style={{ paddingLeft: 4 + Math.min(n.depth, 12) * 10 }} ref={el => { if (el && selected && document.activeElement !== el) el.scrollIntoView({ block: 'nearest' }); }}
    onClick={() => { p.selectLayer(key); p.selectElement(n.id || n.path, n.index); }}>
    <span className={'lv-clip ' + (n.id ? 'lv-mono' : 'lv-mono lv-muted')} style={{ flex: 1 }}>{label}</span>
    {n.inserted ? <span className="lv-badge" data-kind="new" title={'Inserted by override ' + n.inserted}>added</span> : null}
    {n.component ? <span className="lv-badge" title={'Component ' + n.component}>{n.component.split('.').pop()}</span> : null}
  </button>;
});
export { stateOf };
