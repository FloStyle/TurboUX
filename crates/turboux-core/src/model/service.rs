//! Payloads of the live service (`live-contract.md` sections 4, 9.10, 9.13): request bodies, read
//! views, jobs, the journal, the summary, the pulse and presence, capabilities and the canvas
//! document.
//!
//! Request bodies refuse unknown keys where the reference refuses them (`onlyKeys`): tokens,
//! bindings, decisions, spec, concepts, presence, overrides status changes. The feedback,
//! provenance, tracker and overrides bodies of the reference ignore unknown top-level keys
//! (`author` is read by the router for every body): those bodies are lenient here too.
//! Responses are written by the server: their types have no `extra` map.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ids::{ElementId, ItemName, JobId, ProjectId, RecordId, Revision, ScreenId, StateId};
use crate::json::{Json, ObjectMap, OrderedMap};
use crate::model::capture::GoldenSummary;
use crate::model::design::{
    AssetBinding, Component, Concept, DecisionKind, ElementBinding, NearPair, ScreenBindingEntry,
    SpecDataField, Token,
};
use crate::model::records::{
    Comment, Evidence, IdSource, OverrideRecord, ProvenanceRecord, ProvenanceValue, RecordStatus,
    TrackerIssue,
};

// ---------------------------------------------------------------------------------------------
// journal.jsonl

/// One line of `journal.jsonl`: `{ date, actor, op, summary }`, compact, ASCII.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct JournalEntry {
    /// Date of the write (ISO 8601, milliseconds, `Z`).
    pub date: String,
    /// Who wrote (author name, `human`, `MCP client`, `tux freeze`).
    pub actor: String,
    /// Operation (`feedback.add`, `overrides.update`, `job.start`).
    pub op: String,
    /// One line summary.
    pub summary: String,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

// ---------------------------------------------------------------------------------------------
// capabilities

text_enum! {
    /// Optional routes of a server (`CAPABILITIES` of the reference). A client reads the list
    /// instead of guessing from a 404. Only the Rust service gives `events` and `exports`.
    Capability {
        Pulse => "pulse",
        Presence => "presence",
        Spec => "spec",
        Components => "components",
        Concepts => "concepts",
        Scene => "scene",
        Bindings => "bindings",
        Tokens => "tokens",
        Decisions => "decisions",
        Intake => "intake",
        UnrealIndex => "unreal-index",
        SyncConflicts => "sync-conflicts",
        Source => "source",
        Events => "events",
        Exports => "exports",
    }
}

// ---------------------------------------------------------------------------------------------
// project list, summary

/// One entry of `GET /api/live/projects`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ProjectListEntry {
    /// Project ID.
    pub id: ProjectId,
    /// Title.
    pub title: String,
    /// Count of flow screens.
    pub screens: u64,
    /// Count of states.
    pub states: u64,
    /// Count of element IDs of the maps.
    pub ids: u64,
    /// Open comments.
    pub comments: u64,
    /// Sum of the revisions of the service files.
    pub revision: u64,
    /// Optional routes of the server.
    pub capabilities: Vec<Capability>,
}

/// An open count and a total.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct OpenTotal {
    /// Open items.
    pub open: u64,
    /// All items.
    pub total: u64,
}

/// Lint counts of a screen or of the project.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct LintCounts {
    /// Errors.
    pub error: u64,
    /// Warnings.
    pub warning: u64,
    /// Information.
    pub info: u64,
    /// True when the findings are newer than the golden set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fresh: Option<bool>,
}

/// An `{ id, title }` pair.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct IdTitle {
    /// ID.
    pub id: String,
    /// Title.
    pub title: String,
}

/// `GET /api/live/<id>/summary`: project facts, counts, last jobs and one row per screen.
///
/// Parts that come from the tracker builder of the tooling (`counts.evidence`, `counts.game`,
/// `screens[].golden`, the design facts) are kept as JSON values: their owner is the tooling
/// port (agent RC3), which types them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct Summary {
    /// Project ID.
    pub id: ProjectId,
    /// Title.
    pub title: String,
    /// Start screen, or `null`.
    pub start: Option<String>,
    /// Flow groups.
    pub groups: Vec<Json>,
    /// The followed page, or `null`.
    pub source: Option<SourceView>,
    /// Optional routes of the server.
    pub capabilities: Vec<Capability>,
    /// Sum of the revisions of the service files.
    pub revision: u64,
    /// Revision per service file.
    pub revisions: SummaryRevisions,
    /// Counts.
    pub counts: ObjectMap,
    /// The golden set, or `null`.
    pub golden: Option<SummaryGolden>,
    /// The last lint run, or `null`.
    pub lint: Option<SummaryLint>,
    /// Jobs.
    pub jobs: JobsOverview,
    /// Content to review (from the last tracker job), or `null`.
    pub review: Option<Vec<ReviewRow>>,
    /// Warnings of the flow and of the tracker (50 at most).
    pub warnings: Vec<String>,
    /// One row per screen.
    pub screens: Vec<SummaryScreen>,
}

/// `project.json` `source` as the Sync panel shows it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SourceView {
    /// Followed page path.
    pub path: Option<String>,
    /// Page file name.
    pub file: Option<String>,
    /// Page hash.
    pub sha256: Option<String>,
    /// Date of the last split.
    pub split_at: Option<String>,
}

/// Revisions of the service files in the summary.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct SummaryRevisions {
    /// `feedback/comments.json`.
    pub feedback: u64,
    /// `provenance.json`.
    pub provenance: u64,
    /// `tracker/status.json`.
    pub tracker: u64,
    /// `overrides.json`.
    pub overrides: u64,
}

/// The golden set in the summary.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct SummaryGolden {
    /// Capture date, or `null`.
    pub date: Option<String>,
    /// Count of states.
    pub states: u64,
    /// States with status ok.
    pub ok: u64,
}

/// The last lint run in the summary.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct SummaryLint {
    /// Run date, or `null`.
    pub date: Option<String>,
    /// Count of findings.
    pub findings: u64,
}

/// One row of content to review.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ReviewRow {
    /// `asset:<match>` or `element:<selector>`.
    pub key: String,
    /// `asset` or `element`.
    pub kind: String,
    /// Asset match or selector.
    #[serde(rename = "match")]
    #[ts(rename = "match")]
    pub matches: String,
    /// Provenance value.
    pub provenance: Option<ProvenanceValue>,
    /// Screens that use the item.
    pub screens: Vec<String>,
}

/// One screen row of the summary.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SummaryScreen {
    /// Screen ID.
    pub id: ScreenId,
    /// Title.
    pub title: Option<String>,
    /// Lane.
    pub group: Option<String>,
    /// Pattern(s).
    pub pattern: Option<Json>,
    /// States with their titles.
    pub states: Vec<IdTitle>,
    /// State of the picture, or `null`.
    pub default_state: Option<StateId>,
    /// Evidence level, or `null`.
    pub evidence: Option<Evidence>,
    /// Game status, or `null`.
    pub game: Option<String>,
    /// Owner, or `null`.
    pub owner: Option<String>,
    /// Comments on the screen.
    pub comments: OpenTotal,
    /// Lint counts, or `null`.
    pub lint: Option<LintCounts>,
    /// Last contract, or `null`.
    pub contract: Option<crate::model::capture::ContractLatestRef>,
    /// Pending override records of the screen.
    pub overrides: u64,
    /// Issues of the screen.
    pub issues: OpenTotal,
    /// Golden facts of the screen (tooling shape).
    pub golden: Option<Json>,
    /// Design facts of the screen (bindings, concepts, spec, decisions), tooling shape.
    #[serde(flatten)]
    #[ts(skip)]
    pub facts: ObjectMap,
}

// ---------------------------------------------------------------------------------------------
// pulse and presence

/// One user on a project (`POST /presence`, 30 s time to live).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct Presence {
    /// User name.
    pub name: String,
    /// Screen, or `null`.
    pub screen: Option<ScreenId>,
    /// State, or `null`.
    pub state: Option<StateId>,
    /// Last report (ISO 8601).
    pub seen: String,
}

/// `POST /api/live/<id>/presence` body.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PresenceBody {
    /// User name (80 characters).
    pub name: String,
    /// Screen.
    #[serde(default)]
    pub screen: Option<ScreenId>,
    /// State.
    #[serde(default)]
    pub state: Option<StateId>,
    /// Ignored (the router reads it for every body).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub author: Option<String>,
}

/// `POST /presence` reply.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct PresenceReply {
    /// Users on the project, by name.
    pub presence: Vec<Presence>,
}

/// Revision per pulse kind (`PULSE_KINDS` of the reference).
#[derive(Clone, Copy, Debug, PartialEq, Default, Serialize, Deserialize, TS)]
pub struct PulseRevisions {
    /// Comments.
    pub feedback: u64,
    /// Provenance.
    pub provenance: u64,
    /// Tracker status.
    pub tracker: u64,
    /// Override records.
    pub overrides: u64,
    /// Token registry.
    pub tokens: u64,
    /// Component registry.
    pub components: u64,
    /// Game bindings.
    pub bindings: u64,
    /// Lint decisions.
    pub decisions: u64,
    /// Screen specs (sum).
    pub spec: u64,
    /// Concepts (sum).
    pub concepts: u64,
    /// Intake pages (sum).
    pub intake: u64,
}

/// `GET /api/live/<id>/pulse`: one cheap call that replaces the separate polls.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Pulse {
    /// Sum of `revisions`.
    pub revision: u64,
    /// Revision per kind.
    pub revisions: PulseRevisions,
    /// Users on the project.
    pub presence: Vec<Presence>,
    /// The running job, or `null`.
    pub job: Option<PulseJob>,
    /// The newest job in memory, or `null`.
    pub last_job: Option<PulseLastJob>,
}

/// The running job in the pulse.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PulseJob {
    /// Job ID.
    pub job_id: JobId,
    /// Job type.
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub kind: JobType,
    /// Status.
    pub status: JobStatus,
    /// Start date.
    pub started: String,
    /// Log lines so far.
    pub lines: u64,
}

/// The newest job in the pulse.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PulseLastJob {
    /// Job ID.
    pub job_id: JobId,
    /// Job type.
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub kind: JobType,
    /// Status.
    pub status: JobStatus,
    /// End date, or `null`.
    pub finished: Option<String>,
}

// ---------------------------------------------------------------------------------------------
// jobs

text_enum! {
    /// Job types (`JOB_TYPES` of the reference).
    JobType {
        Lint => "lint",
        Golden => "golden",
        Freeze => "freeze",
        Export => "export",
        Flow => "flow",
        Tracker => "tracker",
        Tokens => "tokens",
        Components => "components",
        UnrealIndex => "unreal-index",
        Sync => "sync",
        PublishPage => "publish-page",
        Kit => "kit",
        IntakeCheck => "intake-check",
        ConceptDiff => "concept-diff",
        OverridesVerify => "overrides-verify",
        ProvenanceFill => "provenance-fill",
    }
}

text_enum! {
    /// Status of a job.
    JobStatus {
        /// Running.
        Running => "running",
        /// Ended with an accepted exit code.
        Done => "done",
        /// Ended with an error, or stopped.
        Failed => "failed",
    }
}

/// `POST /api/live/<id>/jobs` body. `args` is checked per type by
/// [`crate::validate::jobs::job_args`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct JobStartBody {
    /// Job type.
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub kind: JobType,
    /// Arguments of the type (an object; default empty).
    #[serde(default)]
    pub args: ObjectMap,
    /// Unknown keys (the router reads `author`), kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// Checked arguments of a job, one variant per type.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum JobArgs {
    /// Lint the golden set.
    Lint,
    /// Capture the golden set; `only`: comma list of state IDs or `prefix*` patterns.
    Golden {
        /// State filter.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        only: Option<String>,
    },
    /// Freeze a screen contract.
    Freeze {
        /// Screen of the flow.
        screen: ScreenId,
        /// One line note (300 characters).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        note: Option<String>,
    },
    /// Export the single file.
    Export {
        /// Light build (no videos).
        lite: bool,
    },
    /// Flow report.
    Flow,
    /// Tracker report.
    Tracker,
    /// Token extract.
    Tokens,
    /// Component extract.
    Components,
    /// Unreal index (needs `project.json` `game.root`).
    UnrealIndex,
    /// Sync with the followed page (needs `project.json` `source.path`).
    Sync,
    /// Exact page build for the owner to copy.
    PublishPage,
    /// One-shot kit.
    Kit,
    /// Check an uploaded intake page.
    IntakeCheck {
        /// Intake page name.
        name: ItemName,
    },
    /// Map the layers of a concept to elements.
    ConceptDiff {
        /// Screen.
        screen: ScreenId,
        /// Concept ID.
        concept: ItemName,
        /// Write proposed override records.
        propose: bool,
    },
    /// Verify override records against the edited source.
    OverridesVerify {
        /// 1 to 50 record IDs.
        records: Vec<RecordId>,
        /// Remove the records when the verify passes.
        close: bool,
    },
    /// Add `unknown` provenance rules for asset files with no rule.
    ProvenanceFill,
}

/// Reply of a job start.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct JobStartReply {
    /// Job ID.
    pub job_id: JobId,
    /// Status (`running`).
    pub status: JobStatus,
}

/// A job as `GET /jobs/<jobId>` gives it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct JobView {
    /// Job ID.
    pub job_id: JobId,
    /// Project ID.
    pub project: ProjectId,
    /// Job type.
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub kind: JobType,
    /// Arguments as given.
    pub args: ObjectMap,
    /// Status.
    pub status: JobStatus,
    /// Start date.
    pub started: String,
    /// End date, or `null`.
    pub finished: Option<String>,
    /// Log line count.
    pub lines: u64,
    /// Last log lines (200 at most).
    pub log: Vec<String>,
    /// Result, or `null` while running.
    pub result: Option<JobResult>,
}

/// The last job of one type (`.turboux/jobs.json`, `jobs.last`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LastJob {
    /// Job ID.
    pub job_id: JobId,
    /// Status.
    pub status: JobStatus,
    /// Start date.
    pub started: String,
    /// End date, or `null`.
    pub finished: Option<String>,
    /// Result, or `null`.
    pub result: Option<JobResult>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `.turboux/jobs.json`: the last job per type.
pub type JobsFile = OrderedMap<String, LastJob>;

/// `GET /jobs`: the running job and the last job per type.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct JobsOverview {
    /// The running job, or `null`.
    pub running: Option<Json>,
    /// The last job per type.
    pub last: OrderedMap<String, LastJob>,
}

/// Counts of a lint job result.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct FindingCounts {
    /// All findings.
    pub total: u64,
    /// Errors (exceptions count as info).
    pub error: u64,
    /// Warnings.
    pub warning: u64,
    /// Information.
    pub info: u64,
    /// Findings with the decision "exception".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub exceptions: Option<u64>,
    /// New findings, or `null`.
    #[serde(default)]
    pub new: Option<u64>,
}

/// Size and date of the Unreal index after an index job.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct IndexFacts {
    /// Size in bytes.
    pub bytes: u64,
    /// Modified time.
    pub modified: String,
}

/// Result of a job. Which fields are set depends on the type (`result()` of the reference).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct JobResult {
    /// Exit code of the last step.
    pub exit_code: Option<i64>,
    /// Report URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub report: Option<String>,
    /// Lint counts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub findings: Option<FindingCounts>,
    /// Export URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub share: Option<String>,
    /// Size of the written file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bytes: Option<u64>,
    /// Frozen screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen: Option<String>,
    /// Frozen revision, or `null`.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<u64>>")]
    pub revision: Option<Option<u64>>,
    /// Golden counts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub summary: Option<GoldenSummary>,
    /// API route to read again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub api: Option<String>,
    /// Unreal index facts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub index: Option<IndexFacts>,
    /// Kit URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub kit: Option<String>,
    /// Published page URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub page: Option<String>,
    /// sha256 of the published page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sha256: Option<String>,
    /// Intake report URLs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reports: Option<Vec<String>>,
    /// Concept `<screen>/<id>`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub concept: Option<String>,
    /// Concept diff URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub diff: Option<String>,
    /// Verified record IDs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub records: Option<Vec<String>>,
    /// Verify verdict.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ok: Option<bool>,
    /// Affected states of a verify.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub affected: Option<u64>,
    /// Unknown keys (verify details, sync facts), kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

// ---------------------------------------------------------------------------------------------
// write replies

/// Reply of a revision-checked write.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WriteReply {
    /// New revision of the file.
    pub revision: Revision,
    /// Journal summary of the write.
    pub summary: String,
    /// ID of the new comment (feedback add).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub comment_id: Option<String>,
    /// IDs of the upserted records, in order (overrides).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ids: Option<Vec<RecordId>>,
    /// Concept ID (concepts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub id: Option<ItemName>,
    /// Screen (concepts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen: Option<ScreenId>,
}

/// An error reply: `{ error, code }`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ErrorReply {
    /// Message for a person.
    pub error: String,
    /// Stable machine code ([`crate::CoreError::code`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub code: Option<String>,
}

// ---------------------------------------------------------------------------------------------
// request bodies

text_enum! {
    /// Action of a feedback request.
    FeedbackAction {
        Add => "add",
        Resolve => "resolve",
        Reopen => "reopen",
        Delete => "delete",
    }
}

/// `POST /api/live/<id>/feedback` body.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackBody {
    /// Action.
    pub action: FeedbackAction,
    /// Author (80 characters).
    pub author: String,
    /// New comment (`add`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub comment: Option<NewComment>,
    /// Comment ID (other actions).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub comment_id: Option<String>,
    /// Expected revision (optional for feedback).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub expected_revision: Option<Revision>,
    /// Unknown keys, ignored by the service.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// A new comment of a feedback `add`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct NewComment {
    /// Element ID (200 characters).
    pub element_id: String,
    /// `map` or `auto` (default `auto`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub id_source: Option<IdSource>,
    /// State key (200 characters).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub state_key: Option<String>,
    /// Text (2000 characters).
    pub text: String,
    /// Rectangle `[x, y, w, h]`, each value at most 100000 in size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rect: Option<[f64; 4]>,
    /// Selector (500 characters).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub selector: Option<String>,
    /// Screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen: Option<ScreenId>,
    /// State.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub state: Option<StateId>,
}

/// A provenance target: an asset match or an element selector (300 characters). Exactly one
/// key: `{ match, selector }` is refused, as the reference refuses it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged, deny_unknown_fields)]
pub enum ProvenanceTarget {
    /// Asset rule.
    Asset {
        /// Asset path or glob.
        #[serde(rename = "match")]
        #[ts(rename = "match")]
        matches: String,
    },
    /// Element rule.
    Element {
        /// CSS selector.
        selector: String,
    },
}

/// `POST /api/live/<id>/provenance` body: one `target` or a bulk `targets` list (500).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProvenanceBody {
    /// Expected revision.
    pub expected_revision: Revision,
    /// One target.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub target: Option<ProvenanceTarget>,
    /// Several targets (one revision, one journal line).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub targets: Option<Vec<ProvenanceTarget>>,
    /// The value.
    pub provenance: ProvenanceValue,
    /// Note (2000 characters).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Reviewer (80 characters).
    pub reviewer: String,
    /// Unknown keys, ignored by the service.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `POST /api/live/<id>/tracker` body.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TrackerBody {
    /// Expected revision.
    pub expected_revision: Revision,
    /// Screen of the flow.
    pub screen: ScreenId,
    /// Fields to set.
    pub patch: TrackerPatch,
    /// Unknown keys, ignored by the service.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// The patch of a tracker write. `null` clears `evidence`, `game` or `owner`.
#[derive(Clone, Debug, PartialEq, Default, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct TrackerPatch {
    /// Evidence level.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<Evidence>>")]
    pub evidence: Option<Option<Evidence>>,
    /// Game status (40 characters).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub game: Option<Option<String>>,
    /// Owner (80 characters).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub owner: Option<Option<String>>,
    /// Notes (2000 characters); `null` gives the empty text.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub notes: Option<Option<String>>,
    /// Native names (50 names of 120 characters).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub native: Option<Vec<String>>,
    /// Issues (100).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub issues: Option<Vec<TrackerIssue>>,
}

/// A status change of an override record.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct StatusChange {
    /// Record ID.
    pub id: RecordId,
    /// New status.
    pub status: RecordStatus,
    /// Reason or hand-off note (2000 characters).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
}

/// `POST /api/live/<id>/overrides` body. Each list holds 200 entries at most; one of them is
/// not empty. `upsert` entries are client input: [`crate::validate::overrides::normalize_record`]
/// checks and normalizes each one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct OverridesBody {
    /// Expected revision.
    pub expected_revision: Revision,
    /// Records to add or replace (raw input).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, as = "Option<Vec<OverrideRecord>>")]
    pub upsert: Option<Vec<Json>>,
    /// Record IDs to remove.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub remove: Option<Vec<String>>,
    /// Status changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub status: Option<Vec<StatusChange>>,
    /// Unknown keys, ignored by the service.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `POST /api/live/<id>/tokens` body: rename a token.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TokenRenameBody {
    /// Expected revision.
    pub expected_revision: Revision,
    /// Current name (80 characters).
    pub from: String,
    /// New name (`^[a-z][a-z0-9._-]{0,79}$`).
    pub to: String,
    /// Author.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub author: Option<String>,
}

/// `POST /api/live/<id>/bindings` body: entries to set; `null` removes an entry.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct BindingsBody {
    /// Expected revision.
    pub expected_revision: Revision,
    /// Screen entries (500).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screens: Option<OrderedMap<ScreenId, Option<ScreenBindingEntry>>>,
    /// Element entries (500).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub elements: Option<OrderedMap<ElementId, Option<ElementBinding>>>,
    /// Asset entries (500).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub assets: Option<OrderedMap<String, Option<AssetBinding>>>,
    /// Author.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub author: Option<String>,
}

/// A decision of a decisions body.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DecisionInput {
    /// The decision.
    pub decision: DecisionKind,
    /// Owner (80 characters; default: the author).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub owner: Option<String>,
    /// Reason (2000 characters).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reason: Option<String>,
}

/// `POST /api/live/<id>/decisions` body: 1 to 500 keys in `set` and `remove` together.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DecisionsBody {
    /// Expected revision.
    pub expected_revision: Revision,
    /// Decisions to set; `null` removes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub set: Option<OrderedMap<String, Option<DecisionInput>>>,
    /// Keys to remove.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub remove: Option<Vec<String>>,
    /// Author.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub author: Option<String>,
}

/// The spec of a spec write.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SpecInput {
    /// Data fields (200).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub data: Option<Vec<SpecDataField>>,
    /// Intents (200).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub intents: Option<Vec<crate::model::design::Intent>>,
    /// Focus rules.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub focus: Option<crate::model::design::Focus>,
    /// Dependencies (100).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub dependencies: Option<Vec<String>>,
    /// Reviewer (80 characters).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reviewer: Option<String>,
}

/// `POST /api/live/<id>/spec/<screen>` body.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SpecBody {
    /// Expected revision.
    pub expected_revision: Revision,
    /// The spec.
    pub spec: SpecInput,
    /// Screen (the route sets it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen: Option<ScreenId>,
    /// Author.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub author: Option<String>,
}

text_enum! {
    /// Format marker of a scene document (`src/interchange.js`).
    SceneFormat { TurbouiScene => "turboui-scene" }
}

/// A layer file of a concept: a scene document of the Figma adapter. The service checks the
/// node tree (5000 nodes, depth 40) and keeps the rest as it is.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct SceneLayers {
    /// Always `turboui-scene`.
    pub format: SceneFormat,
    /// The node tree.
    pub nodes: Vec<Json>,
    /// Other keys of the document, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `POST /api/live/<id>/concepts` body (2 MiB). No `id`: a new concept.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ConceptBody {
    /// Expected revision (a new concept: 0 or absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub expected_revision: Option<Revision>,
    /// Screen of the flow.
    pub screen: ScreenId,
    /// Concept ID of an existing concept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub id: Option<ItemName>,
    /// State of the screen.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<StateId>>")]
    pub state: Option<Option<StateId>>,
    /// Title (200 characters; required for a new concept).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
    /// Author.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub author: Option<String>,
    /// Status.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub status: Option<crate::model::design::ConceptStatus>,
    /// Layers; `null` removes them.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<SceneLayers>>")]
    pub layers: Option<Option<SceneLayers>>,
}

// ---------------------------------------------------------------------------------------------
// read views

/// A comment as the feedback view gives it: the merged comments of every feedback file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct CommentView {
    /// The comment.
    #[serde(flatten)]
    pub comment: Comment,
    /// Comment ID: `uid`, else a hash of author, date and text.
    pub id: String,
    /// True when the comment is in the service file (it can be deleted).
    pub editable: bool,
}

/// `GET /api/live/<id>/feedback`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackView {
    /// `turboux-feedback`.
    pub format: crate::model::records::FeedbackFormat,
    /// 1.
    pub version: u32,
    /// Project ID.
    pub project: ProjectId,
    /// Revision of the service file.
    pub revision: Revision,
    /// Merged comments.
    pub comments: Vec<CommentView>,
    /// Feedback files that are not valid.
    pub skipped_files: Vec<String>,
}

/// `GET /api/live/<id>/overrides`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct OverridesView {
    /// Format version.
    pub version: u32,
    /// Revision.
    pub revision: Revision,
    /// The records.
    pub records: Vec<OverrideRecord>,
}

/// `GET /api/live/<id>/tokens`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct TokensView {
    /// Revision.
    pub revision: Revision,
    /// True when the registry file exists.
    pub exists: bool,
    /// Tokens per group.
    pub groups: OrderedMap<String, Vec<Token>>,
    /// Merge candidates.
    pub near: Vec<NearPair>,
}

/// A component with the URL of its template.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ComponentView {
    /// The component.
    #[serde(flatten)]
    pub component: Component,
    /// `/live/<id>/template/<componentId>.html`, or `null`.
    pub template_url: Option<String>,
}

/// `GET /api/live/<id>/components`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ComponentsView {
    /// Revision.
    pub revision: Revision,
    /// True when the registry file exists.
    pub exists: bool,
    /// The components.
    pub components: Vec<ComponentView>,
}

/// `GET /api/live/<id>/decisions`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct DecisionsView {
    /// Revision.
    pub revision: Revision,
    /// Decisions by key.
    pub decisions: OrderedMap<String, crate::model::design::Decision>,
}

/// A concept as the concepts view gives it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ConceptView {
    /// The concept.
    #[serde(flatten)]
    pub concept: Concept,
    /// Picture URL, or `null`.
    pub image_url: Option<String>,
    /// Layer file URL, or `null`.
    pub layers_url: Option<String>,
}

/// `GET /api/live/<id>/concepts[/<screen>]`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ConceptsView {
    /// Sum of the concept revisions.
    pub revision: u64,
    /// Concepts, by screen and date.
    pub concepts: Vec<ConceptView>,
}

/// One intake page in the intake list.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct IntakeEntry {
    /// Page name.
    pub name: ItemName,
    /// Revision of `intake.json`.
    pub revision: Revision,
    /// Uploader, or `null`.
    pub author: Option<String>,
    /// Upload date, or `null`.
    pub date: Option<String>,
    /// Size in bytes.
    pub bytes: u64,
    /// sha256, or `null`.
    pub sha256: Option<String>,
    /// Sandboxed URL of the page.
    pub url: String,
    /// Report URLs.
    pub reports: Vec<String>,
    /// True when a check report exists.
    pub checked: bool,
}

/// `GET /api/live/<id>/intake`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct IntakeList {
    /// Sum of the revisions.
    pub revision: u64,
    /// The pages.
    pub intake: Vec<IntakeEntry>,
}

/// `GET /api/live/<id>/provenance` rows of the MCP inspect: a record with its kind.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ProvenanceRow {
    /// `asset` or `element`.
    pub kind: String,
    /// The record.
    #[serde(flatten)]
    pub record: ProvenanceRecord,
}

/// One page of a bounded list (MCP tools): `{ items, total_count, has_more, next_offset }`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct Page<T> {
    /// The items of the page.
    pub items: Vec<T>,
    /// Count of all items.
    pub total_count: u64,
    /// True when more items follow.
    pub has_more: bool,
    /// Offset of the next page, or `null`.
    pub next_offset: Option<u64>,
}

// ---------------------------------------------------------------------------------------------
// canvas document

/// The `live` extension field of a canvas screen (`live-contract.md` 4.4).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LiveScreenField {
    /// Project ID.
    pub project: ProjectId,
    /// Screen ID.
    pub screen: ScreenId,
    /// State of the picture, or `null`.
    pub default_state: Option<StateId>,
    /// States.
    pub states: Vec<IdTitle>,
    /// Pattern(s).
    pub pattern: Option<Json>,
}

/// A point of the canvas.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct Point {
    /// X.
    pub x: f64,
    /// Y.
    pub y: f64,
}

/// `GET /api/live/<id>/canvas`: a canvas document in the existing project schema, with the
/// saved or seeded frame positions. `working` and `baseline` follow `src/spec.js` (kept as JSON
/// here; `typed/contracts.ts` types them on the browser side).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct CanvasDocument {
    /// The generated canvas definition.
    pub working: Json,
    /// The imported baseline (the saved one, or `working`).
    pub baseline: Json,
    /// Editor metadata: positions, `space: "frames-v1"`, selection, asset bindings.
    pub editor: CanvasEditor,
    /// Revision of the saved project in the store (0 when not saved).
    pub revision: Revision,
    /// True when the store has the project.
    pub saved: bool,
    /// Warnings of the generation.
    pub warnings: Vec<String>,
    /// Size of the definition in bytes.
    pub bytes: u64,
}

/// Editor metadata of a canvas document.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct CanvasEditor {
    /// Frame position per screen.
    pub positions: OrderedMap<String, Point>,
    /// Always `frames-v1`.
    pub space: String,
    /// Other editor keys (selection, assets), kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}
