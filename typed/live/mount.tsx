// Mount contract of the live panels. One React root per mounted region: the root lives in a host
// element that this module makes inside the container, so the caller may clear the container; no
// code outside React touches the descendants of a root.
//
// - createLiveMount(...) is the typed API for a host: mountSection, mountInspector, mountElement,
//   mountLayers, mountPalette, each returning a disposer; pulse, refresh, dispose.
// - createLivePanels(...) is the compatibility adapter with the shape of the former JavaScript
//   module (css, sections, inspector, element, layers, palette, pulse, refresh, dispose), for
//   src/live-host.js until the host is TypeScript.
import { Component, Fragment, StrictMode, useCallback, useMemo, useState, type ErrorInfo, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createLiveProject, type LiveHooks, type LiveProject } from './store.ts';
import { ProjectContext, RegionContext, ResetContext, createRegion, type Region } from './hooks.ts';
import { createLiveClient, type LiveClient } from './api.ts';
import * as G from './guards.ts';
import type * as V from './views.ts';
import { ErrorBox } from './ui.tsx';
import { TrackerSection } from './panels/tracker.tsx';
import { LintSection } from './panels/lint.tsx';
import { CommentsSection, OverridesSection, ProvenanceSection } from './panels/review.tsx';
import { ComponentsSection, ContractsSection, Palette, TokensSection } from './panels/design.tsx';
import { IntakeSection, ShareSection, SyncSection } from './panels/deliver.tsx';
import { ElementInspector, Layers, ScreenInspector } from './panels/inspector.tsx';
import css from './panels.css';

export { LIVE_COMPONENT_MIME } from './panels/design.tsx';
export const LIVE_CSS: string = css;
export type Disposer = () => void;
export type SectionId = 'tracker' | 'comments' | 'overrides' | 'lint' | 'ai' | 'tokens' | 'components' | 'contracts' | 'sync' | 'intake' | 'share';
export interface SectionInfo { id: SectionId; title: string; short: string; group: 'review' | 'design' | 'deliver' }
// Rail sections, most used first. short: a label of 8 characters or less for a narrow rail;
// group: review (daily work), design (registries), deliver (exchange with the outside).
export const LIVE_SECTIONS: readonly SectionInfo[] = [
  { id: 'tracker', title: 'Tracker', short: 'Tracker', group: 'review' },
  { id: 'comments', title: 'Comments', short: 'Notes', group: 'review' },
  { id: 'overrides', title: 'Overrides', short: 'Edits', group: 'review' },
  { id: 'lint', title: 'Lint', short: 'Lint', group: 'review' },
  { id: 'ai', title: 'AI content', short: 'AI', group: 'review' },
  { id: 'tokens', title: 'Tokens', short: 'Tokens', group: 'design' },
  { id: 'components', title: 'Components', short: 'Parts', group: 'design' },
  { id: 'contracts', title: 'Contracts', short: 'Specs', group: 'design' },
  { id: 'sync', title: 'Sync', short: 'Sync', group: 'deliver' },
  { id: 'intake', title: 'Intake', short: 'Intake', group: 'deliver' },
  { id: 'share', title: 'Share', short: 'Share', group: 'deliver' },
];
function sectionNode(id: SectionId): ReactNode {
  switch (id) {
    case 'tracker': return <TrackerSection />;
    case 'comments': return <CommentsSection />;
    case 'overrides': return <OverridesSection />;
    case 'lint': return <LintSection />;
    case 'ai': return <ProvenanceSection />;
    case 'tokens': return <TokensSection />;
    case 'components': return <ComponentsSection />;
    case 'contracts': return <ContractsSection />;
    case 'sync': return <SyncSection />;
    case 'intake': return <IntakeSection />;
    case 'share': return <ShareSection />;
    default: { const never: never = id; return never; }
  }
}

/** A failure inside a region shows its message there: the other regions keep working. */
class Guard extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error: error instanceof Error ? error : new Error(String(error)) }; }
  override componentDidCatch(error: unknown, info: ErrorInfo) { console.error('Live panel failed', error, info.componentStack); }
  override render() { return this.state.error ? <ErrorBox error={this.state.error} retry={() => this.setState({ error: null })} /> : this.props.children; }
}
function RegionRoot({ region, children }: { region: Region; children: ReactNode }) {
  const [gen, setGen] = useState(0);
  // Dropping the edit remounts the content: the forms start again from the shown data.
  const reset = useCallback(() => setGen(g => g + 1), []);
  const value = useMemo(() => region, [region]);
  return <RegionContext.Provider value={value}><ResetContext.Provider value={reset}><Guard><Fragment key={gen}>{children}</Fragment></Guard></ResetContext.Provider></RegionContext.Provider>;
}

interface RootRecord { host: HTMLElement; root: Root }
export interface LiveMountOptions { client: LiveClient; projectId: string; on?: LiveHooks; selfPulse?: boolean }
export type LiveMount = ReturnType<typeof createLiveMount>;
export type ElementMessage = V.SelectedMessage;

/** The typed mount API. */
export function createLiveMount({ client, projectId, on = {}, selfPulse = true }: LiveMountOptions) {
  const project: LiveProject = createLiveProject({ client, projectId, hooks: on, selfPulse });
  const roots = new Map<Element, RootRecord>();
  // A root whose host element left the page (the caller cleared its container) is unmounted.
  function sweep() { for (const [c, r] of roots) if (!r.host.isConnected) { r.root.unmount(); roots.delete(c); } }
  function render(container: Element, node: ReactNode): Disposer {
    if (project.isDisposed()) throw new Error('The live panels of ' + projectId + ' are disposed.');
    sweep();
    let rec = roots.get(container);
    if (rec && rec.host.parentNode !== container) { rec.root.unmount(); roots.delete(container); rec = undefined; }
    if (!rec) {
      const host = document.createElement('div');
      host.className = 'lv lv-root';
      container.append(host);
      rec = { host, root: createRoot(host, { onRecoverableError: e => console.warn('Live panel', e) }) };
      roots.set(container, rec);
    }
    const region = createRegion();
    rec.root.render(<StrictMode><ProjectContext.Provider value={project}><RegionRoot region={region}>{node}</RegionRoot></ProjectContext.Provider></StrictMode>);
    const mine = rec;
    return () => { if (roots.get(container) === mine) { mine.root.unmount(); mine.host.remove(); roots.delete(container); } };
  }
  const api = {
    project,
    sections: LIVE_SECTIONS,
    mountSection: (container: Element, id: SectionId): Disposer => render(container, sectionNode(id)),
    mountInspector: (container: Element, screenId: string): Disposer => render(container, <ScreenInspector key={screenId} screen={screenId} />),
    /** message: the `{ tux: "selected" }` message of the page, or the element alone. Marks the row of the Layers tree. */
    mountElement(container: Element, message: unknown): Disposer {
      const m = G.selected(message);
      project.selectLayer(m.element.id || m.element.path || null, m.element.index);
      return render(container, <ElementInspector key={m.element.id + '|' + m.element.path + '|' + String(m.element.index)} message={m} />);
    },
    /** treeMessage: `{ tux: "tree", nodes }`, or null before the page sent one. Call again with each new tree. */
    mountLayers: (container: Element, treeMessage: unknown): Disposer => render(container, <Layers nodes={G.treeNodes(treeMessage)} />),
    mountPalette: (container: Element): Disposer => render(container, <Palette />),
    /** The page selected an element: mark its row in the Layers tree. */
    selectLayer: (id: string | null, index: number | null = null) => project.selectLayer(id, index),
    /** One pulse of `GET /pulse`, from the host. While the host feeds it, the panels never poll. */
    pulse: (msg: unknown) => { sweep(); project.pulse(msg); },
    /** A file changed outside the panels: "all", "comments", or a kind of the pulse. */
    refresh: (kind?: string | null) => project.refresh(kind ?? null),
    /** Unmounts every root, stops every timer and request. */
    dispose() { for (const r of roots.values()) { r.root.unmount(); r.host.remove(); } roots.clear(); project.dispose(); },
    /** Count of mounted roots (tests). */
    rootCount: () => roots.size,
  };
  return api;
}

/** The api option of the adapter: the typed client, or the legacy object of compat.ts that carries it. */
export type ApiOption = LiveClient | { client: LiveClient };
const clientOf = (api: ApiOption): LiveClient => ('client' in api ? api.client : api);

/** Compatibility adapter: the shape of the former createLivePanels of src/live-panels.js. */
export function createLivePanels({ api, projectId, on = {} }: { api: ApiOption; projectId: string; on?: LiveHooks }) {
  const m = createLiveMount({ client: clientOf(api), projectId, on, selfPulse: true });
  return {
    css: LIVE_CSS,
    sections: LIVE_SECTIONS.map(s => ({ ...s, render: (container: Element) => m.mountSection(container, s.id) })),
    inspector: (container: Element, screenId: string) => m.mountInspector(container, screenId),
    element: (container: Element, message: unknown) => m.mountElement(container, message),
    layers: (container: Element, treeMessage: unknown) => { m.mountLayers(container, treeMessage); return { select: (id: string | null, index: number | null = null) => m.selectLayer(id, index) }; },
    palette: (container: Element) => m.mountPalette(container),
    pulse: m.pulse, refresh: m.refresh, dispose: m.dispose,
    /** The typed mount API behind the adapter. */
    mount: m,
  };
}
export { createLiveClient };
