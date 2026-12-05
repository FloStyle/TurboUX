//! TypeScript declarations of the model, generated from the Rust types with `ts-rs`.
//!
//! [`typescript`] gives the text of `typed/generated/turboux-core.ts`. The binary `gen-types`
//! writes it; the test `generated_types_are_current` fails when the file on disk differs, so a
//! shape change breaks the build until the file is generated again.

// The list of exported types names every model type: the glob imports keep it readable.
#![allow(clippy::wildcard_imports)]

use ts_rs::{Config, TS};

use crate::ids::{
    ComponentId, ElementId, ItemName, JobId, ProjectId, RecordId, Revision, ScreenId, StateId,
};
use crate::json::Json;
use crate::model::capture::*;
use crate::model::design::*;
use crate::model::flow::*;
use crate::model::project::*;
use crate::model::records::*;
use crate::model::service::*;

/// Path of the generated file, relative to the repository root.
pub const OUTPUT: &str = "typed/generated/turboux-core.ts";

const HEADER: &str = "// Generated from the Rust contract types of crates/turboux-core by\n\
// `cargo run -p turboux-core --bin gen-types`. Do not edit: change the Rust type and run the\n\
// command again. The test `generated_types_are_current` fails while this file is stale.\n\n";

fn doc_block(docs: Option<String>) -> String {
    match docs {
        None => String::new(),
        Some(text) if text.trim_start().starts_with("/**") => format!(
            "{}
",
            text.trim_end()
        ),
        Some(text) => {
            let lines: Vec<String> = text
                .lines()
                .map(|l| format!(" * {}", l.trim_end()).trim_end().to_owned())
                .collect();
            format!("/**\n{}\n */\n", lines.join("\n"))
        }
    }
}

fn push<T: TS + ?Sized + 'static>(cfg: &Config, out: &mut String) {
    out.push_str(&doc_block(T::docs()));
    out.push_str("export ");
    out.push_str(&T::decl(cfg));
    out.push_str("\n\n");
}

macro_rules! declare {
    ($cfg:expr, $out:expr, $($ty:ty),+ $(,)?) => {
        $( push::<$ty>($cfg, $out); )+
    };
}

// One line per exported type: the list is long by nature.
#[allow(clippy::too_many_lines)]
/// The text of the generated TypeScript file. Deterministic: the same types give the same bytes.
pub fn typescript() -> String {
    let cfg = Config::new().with_large_int("number");
    let mut out = String::with_capacity(64 * 1024);
    out.push_str(HEADER);
    declare!(
        &cfg,
        &mut out,
        // identifiers and JSON
        ProjectId,
        ScreenId,
        StateId,
        ElementId,
        ComponentId,
        RecordId,
        ItemName,
        JobId,
        Revision,
        Json,
        // project.json and split files
        ProjectFormat,
        ProjectKind,
        SplitGranularity,
        ProjectManifest,
        ProjectSource,
        Size,
        Stage,
        StageChrome,
        Runtime,
        BuildConfig,
        SingleBuild,
        BuildPatch,
        SplitConfig,
        SplitPart,
        GameConfig,
        SplitMatchOn,
        SplitGroups,
        SplitGroupRule,
        ChunksFormat,
        ChunkMap,
        // flow, states, ID maps
        Pattern,
        EdgeKind,
        PatternField,
        Flow,
        FlowGroup,
        FlowScreen,
        FlowEdge,
        StatesFile,
        StateDefaults,
        StateEntry,
        StepList,
        SetupStep,
        AdvanceStep,
        KeyStep,
        WaitStep,
        IdleStep,
        IdMapFile,
        IdMap,
        IdElement,
        // service records
        ProvenanceValue,
        ProvenanceFile,
        ProvenanceRecord,
        RecordStatus,
        RecordOp,
        CssProperty,
        TokenGroupName,
        OverridesFile,
        OverrideTarget,
        OverrideText,
        OverrideRecord,
        FeedbackFormat,
        IdSource,
        CommentStatus,
        FeedbackFile,
        Comment,
        Evidence,
        IssueState,
        TrackerFile,
        ScreenStatus,
        TrackerIssue,
        // design data
        TokensFile,
        Token,
        NearPair,
        ComponentStatus,
        PropKind,
        ComponentsFile,
        Component,
        ComponentProp,
        Recipe,
        RecipeDetail,
        VocabularyFile,
        BindingsFormat,
        Verdict,
        BindingsFile,
        ScreenBinding,
        ScreenBindingEntry,
        ElementBinding,
        AssetBinding,
        UnrealIndexFormat,
        ClassKind,
        UnrealIndex,
        UnrealAsset,
        UnrealClass,
        IntentSource,
        ScreenSpec,
        SpecDataField,
        Intent,
        Focus,
        DecisionKind,
        DecisionsFile,
        Decision,
        Severity,
        FindingStatus,
        LintFormat,
        LintFindingsFile,
        RuleSummary,
        RatchetResult,
        Finding,
        FindingDecision,
        BaselineFormat,
        LintBaseline,
        RuleConfig,
        ConceptStatus,
        ConceptProvenance,
        Concept,
        IntakeMeta,
        // golden set and contracts
        StyleSubset,
        Geometry,
        MaskRect,
        GeomStage,
        GeomElement,
        CaptureStatus,
        GoldenIndex,
        GoldenSource,
        GoldenProject,
        GoldenBrowser,
        GoldenSummary,
        GoldenState,
        PageError,
        PageErrorEntry,
        ContractFormat,
        Contract,
        ContractSource,
        ContractState,
        ContractElement,
        ContractInstance,
        ContractAsset,
        ContractSpec,
        ContractBindings,
        ResolvedScreenBinding,
        ResolvedElementBinding,
        BindingCoverage,
        ContractTokens,
        TokenUse,
        ContractLatest,
        ContractListEntry,
        ContractLatestRef,
        ContractList,
        PackPage,
        // service payloads
        JournalEntry,
        Capability,
        ProjectListEntry,
        OpenTotal,
        LintCounts,
        IdTitle,
        Summary,
        SourceView,
        SummaryRevisions,
        SummaryGolden,
        SummaryLint,
        ReviewRow,
        SummaryScreen,
        Presence,
        PresenceBody,
        PresenceReply,
        PulseRevisions,
        Pulse,
        PulseJob,
        PulseLastJob,
        JobType,
        JobStatus,
        JobStartBody,
        JobArgs,
        JobStartReply,
        JobView,
        LastJob,
        JobsOverview,
        FindingCounts,
        IndexFacts,
        JobResult,
        WriteReply,
        ErrorReply,
        FeedbackAction,
        FeedbackBody,
        NewComment,
        ProvenanceTarget,
        ProvenanceBody,
        TrackerBody,
        TrackerPatch,
        StatusChange,
        OverridesBody,
        TokenRenameBody,
        BindingsBody,
        DecisionInput,
        DecisionsBody,
        SpecInput,
        SpecBody,
        SceneFormat,
        SceneLayers,
        ConceptBody,
        CommentView,
        FeedbackView,
        OverridesView,
        TokensView,
        ComponentView,
        ComponentsView,
        DecisionsView,
        ConceptView,
        ConceptsView,
        IntakeEntry,
        IntakeList,
        ProvenanceRow,
        Page<Json>,
        LiveScreenField,
        Point,
        CanvasDocument,
        CanvasEditor,
    );
    while out.ends_with("\n\n") {
        out.pop();
    }
    out
}
