// Shapes that the live panels read. Each one is derived from a generated contract type of
// typed/generated/turboux-core.ts: the panels use only these fields, and the guards of guards.ts
// give exactly these shapes. A field that the contract does not have yet (the bindings resolution
// of the service, legacy lint flags) is added here, never redeclared.
import type * as C from '../generated/turboux-core.ts';

export type { C };

/** One screen row of the summary, the fields that the panels read. */
export type SummaryScreenView = Pick<C.SummaryScreen, 'id' | 'title' | 'group' | 'pattern' | 'states' | 'defaultState' | 'evidence' | 'game' | 'contract'>;

/** The running job of `GET /jobs` or of the summary. */
export type RunningJob = Pick<C.JobView, 'jobId' | 'type' | 'started' | 'log' | 'args'>;

/** A job result: the typed fields of the contract plus the fields of each job type, unchecked. */
export type JobResultView = Partial<C.JobResult> & { readonly [field: string]: unknown };

/** The last job of one type. */
export type LastJobView = Omit<C.LastJob, 'result'> & { result: JobResultView | null };

/** `GET /jobs` and `summary.jobs`. */
export interface JobsView { running: RunningJob | null; last: Partial<Record<C.JobType, LastJobView>> }

/** `GET /jobs/<jobId>`, the fields that the job control reads. */
export type JobStatusView = Pick<C.JobView, 'status' | 'log'> & { result: JobResultView | null; error: string | null };

/**
 * A capability of the project list. `events` is not in the generated contract yet.
 * SERVER AGENT: add `events` to `Capability` in turboux-core when the server serves
 * `POST /api/live/<id>/events` (ticket) and `GET /api/live/<id>/events?ticket=` (stream); see
 * typed/live/host/events.ts for the contract that the client expects.
 */
export type LiveCapability = C.Capability | 'events';

/** One entry of `GET /projects`, the fields that the host and the panels read. */
export type ProjectEntryView = Pick<C.ProjectListEntry, 'id' | 'title' | 'revision' | 'screens'> & { capabilities: LiveCapability[] };

/**
 * `GET /canvas`: the canvas document. `working` and `baseline` stay JSON objects here: the canvas
 * code checks them with its full schema (src/spec.js) when it loads the document.
 */
export interface CanvasDocumentView {
  working: { readonly [key: string]: unknown };
  baseline: { readonly [key: string]: unknown } | null;
  /** The editor metadata: positions and the other fields of the server, kept as they are. */
  editor: { readonly [key: string]: unknown; positions: Record<string, C.Point> };
  revision: number;
  saved: boolean;
}

/**
 * `POST /events`: a ticket for one events stream. Not in the generated contract yet.
 * SERVER AGENT: the ticket is single use, valid at most 60 s, bound to the session of the POST.
 */
export interface EventsTicketView { ticket: string }

/** `GET /summary`, the fields that the panels read. */
export interface SummaryView {
  screens: SummaryScreenView[];
  groups: C.IdTitle[];
  jobs: JobsView;
  review: C.ReviewRow[] | null;
  source: C.SourceView | null;
  capabilities: LiveCapability[];
  revision: number;
}

/** A lint finding. `mustDecide` is a legacy flag of the reference lint output. */
export type FindingView = C.Finding & { mustDecide?: boolean };
export type LintView = Omit<C.LintFindingsFile, 'findings' | 'format' | 'version' | 'project'> & { findings: FindingView[] };

/** A provenance record; `reviewedAt` also takes the legacy field `date`. */
export type ProvenanceView = { revision: C.Revision; assets: C.ProvenanceRecord[]; elements: C.ProvenanceRecord[]; coverage: { noRule: number; files: string[] } | null };

export type TrackerView = { revision: C.Revision; screens: Record<string, C.ScreenStatus> };
export type FlowView = Pick<C.Flow, 'screens'> & { groups: C.FlowGroup[] };
export type IdMapView = C.IdMap & { screen: string };
export type OverridesView = C.OverridesView;
export type FeedbackView = Pick<C.FeedbackView, 'revision' | 'comments'>;
export type DecisionsView = C.DecisionsView;
export type TokensView = C.TokensView;
export type ComponentsView = C.ComponentsView;
export type ConceptsView = C.ConceptsView;
export type IntakeView = C.IntakeList;
export type ContractListView = C.ContractList;

/** A spec read: the file, or `exists: false` with the empty spec. */
export type SpecView = Pick<C.ScreenSpec, 'data' | 'intents' | 'focus' | 'dependencies'> & { revision: C.Revision; reviewer: string; exists: boolean };

/** The resolution of one name against the Unreal index (service field, not in the contract yet). */
export interface NameResolution { status: string; path: string; modified: string | null; candidates: IndexHit[] }

/** `GET /bindings`: the file plus the resolution, the coverage and the index facts of the service. */
export type BindingsView = Pick<C.BindingsFile, 'screens' | 'elements' | 'assets'> & {
  revision: C.Revision;
  /** scope -> key -> field -> resolution. */
  resolved: Record<string, Record<string, Record<string, NameResolution>>> | null;
  /** Names that the index does not have: bindings and native names of the tracker. */
  missing: MissingName[];
  coverage: Record<string, C.BindingCoverage> | null;
  indexPresent: boolean | null;
};

/** One result of `GET /unreal-index?query=`. */
export interface IndexHit { kind: string; name: string; path: string; line: number | null; modified: string | null; size: number | null }
export interface IndexSearchView { hits: IndexHit[]; noIndex: boolean }

/** A name that the game index does not have, or has more than once. */
export interface MissingName { scope: string; key: string; field: string; name: string; status: 'missing' | 'ambiguous' }

/** `GET /intake/<name>`: the entry with its report (any shape of report.json). */
export interface IntakeItemView { report: Record<string, unknown> | null }

/** The element message of the page (`{ tux: "selected" }`), the fields that the element panel reads. */
export interface ElementInfo {
  id: string;
  index: number | null;
  path: string;
  selector: string;
  component: string;
  rect: [number, number, number, number] | null;
  text: string;
  style: Record<string, string>;
  /** Token name per style property, when the page gives it. */
  tokens: Record<string, string>;
  provenance: { value: string | null; match: string | null; key: string | null; note: string } | null;
  inserted: string | null;
  stateKey: string;
}
export interface SelectedMessage { screen: string | null; state: string | null; key: string; element: ElementInfo }

/** One node of the tree message of the page (`{ tux: "tree", nodes }`). */
export interface TreeNode { id: string; path: string; component: string; index: number | null; depth: number; inserted: string | null }
