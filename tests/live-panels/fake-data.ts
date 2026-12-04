// Fixtures and answer builders of the fake live service, typed against the generated contract types
// (typed/generated/turboux-core.ts). `node node_modules/typescript/bin/tsc -p typed/live` checks this
// file: a change of the contract breaks the fixtures at compile time. Node runs it with type stripping.
// Every value is demo data of the generic example project.
import type * as C from '../../typed/generated/turboux-core.ts';

// The fixtures name IDs as plain text; the contract brands them. These casts are the only ones.
const rid = (s: string) => s as C.RecordId;
const sid = (s: string) => s as C.ScreenId;
const stid = (s: string) => s as C.StateId;
const eid = (s: string) => s as C.ElementId;
const cid = (s: string) => s as C.ComponentId;
const iname = (s: string) => s as C.ItemName;
export const ids = { rid, sid, stid, eid, cid, iname };

// ---------- comments and override records ----------
export function fixtureComments(now: number): C.CommentView[] {
  const c = (n: number, elementId: string, stateKey: string, text: string, author: string, status: C.CommentStatus = 'open', extra: Partial<C.CommentView> = {}): C.CommentView =>
    ({ id: 'c' + n, editable: true, n, uid: 'u' + n, elementId, idSource: 'map', stateKey, text, status, author, createdAt: new Date(now + n * 600000).toISOString(), ...extra });
  return [
    c(1, 'menu.news.card', 'menu', 'The news card sits 4 px too low against the title baseline.', 'Lee'),
    c(2, 'collection.tile[*]', 'collection/items', 'Tile names must use the display font, not the body font.', 'Ana'),
    c(3, 'collection.tabs', 'collection/items', 'The tabs need a NEW tag when an item is fresh.', 'Lee', 'open', { screen: sid('collection'), state: stid('collection.items') }),
    c(4, 'settings.row[*]', 'settings', 'Row height differs from the game by 2 px.', 'QA', 'done'),
    c(5, 'menu :: div:nth-child(6)', 'menu', 'The news text is not translated in FR. <b>escaped</b>', 'Ana', 'open', { idSource: 'auto' }),
  ];
}
const record = (r: Omit<C.OverrideRecord, 'stateKey' | 'note' | 'author' | 'date' | 'status'> & Partial<C.OverrideRecord>): C.OverrideRecord =>
  ({ stateKey: null, note: '', author: 'Lee', date: '2026-12-03T17:40:00Z', status: 'pending', ...r });
export function fixtureOverrides(): C.OverrideRecord[] {
  return [
    record({ id: rid('o-00000001'), target: { id: eid('menu.news.card') }, screen: sid('menu'), state: stid('menu.main'), css: { translate: '0px 4px' }, note: 'Align with the title.' }),
    record({ id: rid('o-00000002'), target: { path: 'div:nth-child(3)>span' }, screen: sid('collection'), state: null, css: { color: '#ffd27a', 'font-size': '22px' }, text: 'NEW ITEMS', author: 'Ana', date: '2026-12-03T17:50:00Z' }),
    record({ id: rid('o-00000003'), target: { id: eid('collection.tabs') }, screen: sid('collection'), state: stid('collection.items'), css: { color: '#ffd17a' }, offToken: true, note: 'Make the tabs warmer.', author: 'Ana', date: '2026-12-03T18:10:00Z', status: 'requested', reason: 'Use the accent token, not a raw value.' }),
    record({ id: rid('i-tag0004'), op: 'insert', component: cid('tag'), target: { id: eid('collection.grid') }, index: 0, screen: sid('collection'), state: stid('collection.items'), css: { translate: '12px 12px' }, text: { label: 'NEW' }, note: 'NEW tag on a fresh item.', date: '2026-12-03T18:20:00Z', status: 'proposed', source: { concept: 'artist-pass-1' } }),
    record({ id: rid('o-00000005'), target: { id: eid('settings.panel') }, screen: sid('settings'), state: null, css: { width: '840px' }, note: 'Wider list.', author: 'QA', date: '2026-12-03T18:30:00Z', status: 'rejected', reason: 'The list width follows the grid; keep 816 px.' }),
  ];
}
export function proposedFromConcept(concept: string): C.OverrideRecord {
  return record({ id: rid('o-0000c001'), op: 'set', target: { id: eid('menu.news.card') }, screen: sid('menu'), state: stid('menu.main'), css: { translate: '0px -6px' }, note: 'From concept ' + concept, author: 'concept-diff', date: new Date().toISOString(), status: 'proposed', source: { concept } });
}

// ---------- lint ----------
/** Double-navigation findings of the fixture: the owner decides each one (9.6). */
export function fixtureFindings(): C.Finding[] {
  return [
    { rule: 'nav.single-tabs', severity: 'error', state: 'collection.items', key: 'nav.single-tabs|collection.items', message: 'Two tab axes on one page: the category tabs and the filter row.', status: 'new' },
    { rule: 'nav.single-tabs', severity: 'error', state: 'collection.badges', key: 'nav.single-tabs|collection.badges', message: 'Two tab axes on one page: the category tabs and the filter row.', status: 'new' },
  ];
}

// ---------- summary and pulse ----------
export interface SummaryInput {
  id: string; title: string; flow: C.Flow; stateTitles: Map<string, string>; tracker: C.TrackerFile; comments: readonly C.CommentView[]; findings: readonly C.Finding[];
  contracts: ReadonlyMap<string, C.ContractLatestRef>; overrides: readonly C.OverrideRecord[]; review: C.ReviewRow[] | null; source: C.SourceView; revisions: C.SummaryRevisions; revision: number;
}
export function buildSummary(x: SummaryInput): C.Summary {
  const stateScreen = new Map<string, string>();
  for (const s of x.flow.screens) for (const st of s.states ?? []) stateScreen.set(st, s.id);
  const lintBy = new Map<string, C.LintCounts>();
  for (const f of x.findings) { const sc = f.state ? stateScreen.get(f.state) : undefined; if (!sc) continue; const b = lintBy.get(sc) ?? { error: 0, warning: 0, info: 0 }; b[f.severity]++; lintBy.set(sc, b); }
  return {
    id: x.id as C.ProjectId, title: x.title, start: x.flow.start ?? null, groups: (x.flow.groups ?? []).map(g => ({ id: g.id, title: g.title ?? g.id })), source: x.source,
    capabilities: ['pulse', 'presence', 'spec', 'components', 'concepts', 'bindings', 'tokens', 'decisions', 'intake', 'unreal-index', 'source'],
    revision: x.revision, revisions: x.revisions, counts: { screens: x.flow.screens.length, comments: x.comments.length }, golden: null,
    lint: x.findings.length ? { date: '2026-12-04T09:00:00Z', findings: x.findings.length } : null, jobs: { running: null, last: {} }, review: x.review, warnings: [],
    screens: x.flow.screens.map((s): C.SummaryScreen => {
      const st = x.tracker.screens[s.id];
      const open = x.comments.filter(c => c.screen === s.id && c.status === 'open').length;
      const issues = (st?.issues ?? []).filter(i => typeof i === 'object');
      return {
        id: s.id, title: s.title ?? null, group: s.group ?? null, pattern: typeof s.pattern === 'string' ? s.pattern : null, states: (s.states ?? []).map(id => ({ id, title: x.stateTitles.get(id) ?? id })),
        defaultState: s.default ?? null, evidence: st?.evidence ?? null, game: st?.game ?? null, owner: st?.owner ?? null, comments: { open, total: open },
        lint: lintBy.get(s.id) ?? { error: 0, warning: 0, info: 0 }, contract: x.contracts.get(s.id) ?? null, overrides: x.overrides.filter(o => o.screen === s.id && o.status === 'pending').length,
        issues: { open: issues.filter(i => i.state !== 'fixed' && i.state !== 'closed').length, total: issues.length }, golden: null,
      };
    }),
  };
}
export function buildPulse(revisions: C.PulseRevisions, presence: C.Presence[]): C.Pulse {
  return { revision: Object.values(revisions).reduce((a, b) => a + b, 0), revisions, presence, job: null, lastJob: null };
}

// ---------- contracts ----------
/** Two frozen revisions of the menu screen, so the panels show a diff and a pack. */
export function fixtureContracts(): Map<string, C.Contract[]> {
  const el = (id: string, y: number, text: string, color: string): C.ContractElement => ({ id: eid(id), component: 'title', selector: '.' + id.replace(/\W+/g, '-'), repeat: 1, states: { 'menu.main': [{ rect: [96, y, 640, 48], text, visible: true, style: { color, fontSize: '32px' } }] } });
  const base = (revision: number, elements: C.ContractElement[], date: string): C.Contract => ({ format: 'turboux-contract', version: 1, screen: sid('menu'), revision, date, states: [{ id: stid('menu.main'), title: 'Main menu', stateKey: 'menu' }], elements, assets: [], unmapped: {}, lint: {} });
  return new Map([['menu', [
    base(1, [el('menu.news.title', 120, 'NEWS', '#e8e8e8'), el('menu.meta.build', 1000, 'build 1', '#8a8a8a')], '2026-12-01T10:00:00Z'),
    base(2, [el('menu.news.title', 124, 'NEWS', '#ffd27a'), el('menu.news.text', 180, 'Season two starts', '#e8e8e8')], '2026-12-03T16:00:00Z'),
  ]]]);
}
export const fixturePack = (screen: string, revision: number): string => '# Work pack: ' + screen + ' r' + revision + '\n\n- menu.news.title moves 4 px down.\n- <script>alert(1)</script> stays text.\n';

// ---------- section 9 registries ----------
export const fixtureIndex: { assets: C.UnrealAsset[]; classes: C.UnrealClass[] } = {
  assets: [
    { name: 'WBP_SettingsScreen', path: 'Content/UI/Menu/Settings/WBP_SettingsScreen.uasset', modified: '2026-11-28T10:12:00Z', size: 412311 },
    { name: 'WBP_ActionBar', path: 'Content/UI/Common/WBP_ActionBar.uasset', modified: '2026-11-20T08:00:00Z', size: 90211 },
    { name: 'WBP_ActionBar', path: 'Content/UI/Legacy/WBP_ActionBar.uasset', modified: '2025-06-02T08:00:00Z', size: 80211 },
    { name: 'WBP_Breadcrumb', path: 'Content/UI/Common/WBP_Breadcrumb.uasset', modified: '2026-10-02T08:00:00Z', size: 30211 },
    { name: 'T_Card_News', path: 'Content/UI/Textures/Menu/T_Card_News.uasset', modified: '2026-09-12T08:00:00Z', size: 2211000 },
    { name: 'DA_SettingsRows', path: 'Content/UI/Data/DA_SettingsRows.uasset', modified: '2026-11-01T08:00:00Z', size: 4021 },
    { name: 'WBP_TitleScreen', path: 'Content/UI/Title/WBP_TitleScreen.uasset', modified: '2026-08-01T08:00:00Z', size: 51021 },
  ],
  classes: [
    { name: 'USettingsScreen', kind: 'UCLASS', file: 'Source/Demo/UI/SettingsScreen.h', line: 22 },
    { name: 'UCommonBoundActionBar', kind: 'UCLASS', file: 'Source/Demo/UI/BoundActionBar.h', line: 14 },
  ],
};
export function fixtureBindings(): C.BindingsFile {
  return {
    revision: 2, assets: {},
    screens: { menu: { widget: 'WBP_MainMenu', class: '', definition: '', note: 'No game widget known yet.' } },
    elements: {
      'shared.bar': { widget: 'WBP_ActionBar', class: 'UCommonBoundActionBar', asset: '', verdict: 'REUSE', note: 'Bound action bar of the game.' },
      'menu.news.card': { widget: 'CardTile', class: '', asset: 'T_Card_News', verdict: 'EXTEND', note: 'Needs the NEW tag.' },
    },
  };
}
const tok = (name: string, value: string, uses: number, files: string[], states: number): C.Token => ({ name, value, uses, files, states });
export function fixtureTokens(): C.TokensView {
  return {
    revision: 4, exists: true, near: [{ group: 'color', a: 'color.accent.1', b: 'color.accent.2', distance: 0.4 }, { group: 'fontSize', a: 'size.24', b: 'size.22', distance: 2 }],
    groups: {
      color: [tok('color.neutral.1', '#e8e8e8', 412, ['styles/02_layout.css', 'styles/03_screens.css', 'modules/02_app.js'], 90), tok('color.neutral.9', '#141414', 233, ['styles/02_layout.css'], 88), tok('color.accent.1', '#ffd27a', 41, ['styles/03_screens.css'], 21),
        tok('color.accent.2', '#ffd17a', 3, ['styles/03_screens.css'], 2), tok('color.alert.1', '#f2a79d', 12, ['styles/03_screens.css'], 6), tok('color.overlay.1', 'rgba(0, 0, 0, 0.6)', 28, ['styles/02_layout.css'], 30)],
      fontSize: [tok('size.24', '24px', 120, ['styles/02_layout.css'], 70), tok('size.22', '22px', 64, ['styles/03_screens.css'], 40), tok('size.16', '16px', 210, ['styles/02_layout.css'], 99), tok('size.13', '13px', 15, ['styles/02_layout.css'], 0)],
      radius: [tok('radius.12', '12px', 88, ['styles/03_screens.css'], 50), tok('radius.6', '6px', 31, ['styles/02_layout.css'], 33)],
      fontFamily: [tok('font.display', '"Noto Sans Display", sans-serif', 300, ['styles/01_tokens.css'], 110), tok('font.body', 'Inter, sans-serif', 52, ['styles/01_tokens.css'], 30)],
    },
  };
}
/** The component registry: mapped from the ID maps, plus two candidates. */
export function fixtureComponents(projectId: string, maps: readonly C.IdMap[]): C.ComponentsView {
  const comps = new Map<string, C.ComponentView>();
  for (const m of maps) for (const e of m.elements) if (e.component) {
    const c = comps.get(e.component) ?? { id: e.component, templateUrl: '/live/' + projectId + '/template/' + e.component + '.html', title: e.component.split('.').map(w => (w[0] ?? '').toUpperCase() + w.slice(1)).join(' '), pattern: e.component.split('.')[0] ?? null, selectors: [], instances: {}, template: 'templates/' + e.component + '.html', props: [{ name: 'label', kind: 'text' }], recipe: 'Clone of one instance.', status: 'mapped' };
    if (!c.selectors.includes(e.selector)) c.selectors.push(e.selector);
    const screen = m.screen ?? '';
    c.instances[screen] = (c.instances[screen] ?? 0) + 1; comps.set(e.component, c);
  }
  return { revision: 2, exists: true, components: [...comps.values(),
    { id: cid('cand.tile-small'), templateUrl: '/live/' + projectId + '/template/cand.tile-small.html', title: 'Small tile', pattern: 'tile', selectors: ['.tl.sm'], instances: { collection: 6, menu: 4 }, template: 'templates/cand.tile-small.html', props: [], recipe: '', status: 'candidate' },
    { id: cid('cand.badge-dot'), templateUrl: null, title: 'Badge dot', pattern: 'badge', selectors: ['.bd i'], instances: { settings: 2 }, template: null, props: [], status: 'candidate' }] };
}
export function fixtureDecisions(now: string): C.DecisionsView {
  return { revision: 1, decisions: { 'nav.single-tabs|collection.items': { decision: 'exception', owner: 'Lee', reason: 'The collection keeps a second filter by design.', date: now } } };
}
export function fixtureSpecs(): Map<string, C.ScreenSpec & { revision: number }> {
  return new Map([['menu', {
    version: 1, revision: 3, data: [{ field: 'news.list', type: 'list', owner: 'Live ops', read: 'on open', event: 'NewsChanged', note: '' }, { field: 'news.seen', type: 'bool', owner: 'Profile', read: 'per card', event: '', note: 'NEW tag on the card' }],
    intents: [{ id: 'confirm', label: 'Select', pad: 'A', key: 'Enter', states: [stid('menu.main')], source: 'measured' }, { id: 'back', label: 'Back', pad: 'B', key: 'Escape', states: [stid('menu.main')], source: 'measured' }, { id: 'details', label: 'Details', pad: 'Y', key: 'D', states: [stid('menu.main')], source: 'authored' }],
    focus: { onOpen: 'menu.item[*]', afterBack: 'menu.item[*]', note: 'First menu item.' }, dependencies: ['News service'], reviewer: 'Lee',
  }]]);
}
export const emptySpec = (screen: string): C.ScreenSpec & { revision: number; exists: false } => ({ version: 1, screen: sid(screen), data: [], intents: [], focus: { onOpen: null, afterBack: null, note: '' }, dependencies: [], reviewer: null, revision: 0, exists: false });
export function fixtureConcepts(): C.ConceptsView {
  return { revision: 1, concepts: [{ version: 1, revision: 2, id: iname('artist-pass-1'), screen: sid('menu'), state: stid('menu.main'), title: 'Artist pass 1', author: 'Ana', date: '2026-12-03T18:00:00Z', image: 'image.png', imageUrl: null, layers: 'layers.json', layersUrl: null, provenance: 'authored', status: 'open' }] };
}
/** One stored intake page; the list route gives IntakeEntry, the item route adds the report. */
export interface IntakeStore { meta: C.IntakeMeta; report: Record<string, unknown> | null }
export function fixtureIntake(): IntakeStore[] {
  return [{ meta: { version: 1, revision: 1, name: iname('shop-v2'), date: '2026-12-03T19:00:00Z', bytes: 48211, author: 'Ana' }, report: { date: '2026-12-03T19:05:00Z', checks: { grid: { count: 3, items: [{ element: 'div.offer', edge: 'left 37px' }, { element: 'div.offer', edge: 'top 211px' }, 'h2.title right 905px'] }, doubleNavigation: { count: 1, items: ['LB/RB and LT/RT on one page'] }, rawValues: { count: 4, items: ['#ffd17a', '21px', '#e9e9e9', '7px'] }, fonts: { count: 0, ok: true, items: [] } } } }];
}
export function intakeEntry(projectId: string, s: IntakeStore): C.IntakeEntry {
  const name = s.meta.name;
  return { name, revision: s.meta.revision, author: s.meta.author ?? null, date: s.meta.date ?? null, bytes: s.meta.bytes ?? 0, sha256: s.meta.sha256 ?? null, url: '/live/' + projectId + '/intake/' + name + '/', reports: s.report ? ['/live/' + projectId + '/report/intake/' + name + '/report.md'] : [], checked: !!s.report };
}
export const fixtureSource: C.SourceView = { path: 'work/mockup/demo.html', file: 'demo.html', sha256: 'ea7f87ea62825bf6e81230775890422389930a680c682d61c39c40088923a627', splitAt: '2026-12-03T16:56:13.444Z' };
/** Results of the jobs, typed fields first; the extra fields of a type are those of the reference. */
export function jobResult(type: C.JobType, projectId: string, extra: { lite?: boolean; conflict?: boolean } = {}): C.JobResult & Record<string, unknown> {
  switch (type) {
    case 'export': return { exitCode: 0, share: '/live/' + projectId + '/share/' + projectId + (extra.lite ? '.lite' : '') + '.html', bytes: 1234567 };
    case 'sync': return extra.conflict ? { exitCode: 1, conflicts: ['modules/02_app.js', 'styles/03_screens.css'], changedModules: [], changedStates: [] } : { exitCode: 0, changedModules: ['modules/02_app.js', 'styles/03_screens.css'], changedStates: ['collection.items', 'collection.badges', 'menu.main'], conflicts: [], report: '/live/' + projectId + '/report/golden.html' };
    case 'publish-page': return { exitCode: 0, page: '/live/' + projectId + '/page/demo.html', sha256: fixtureSource.sha256 ?? '', bytes: 21337 };
    case 'kit': return { exitCode: 0, kit: '/live/' + projectId + '/kit/' + projectId + '.kit.html', bytes: 812000 };
    case 'freeze': return { exitCode: 0, screen: 'menu', revision: 2 };
    default: return { exitCode: 0, report: '/live/' + projectId + '/report/' + type + '.html' };
  }
}
