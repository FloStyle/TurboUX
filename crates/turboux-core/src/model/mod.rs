//! The project model: one type per project file and per API payload.
//!
//! | Module | Files and payloads |
//! |---|---|
//! | [`project`] | `project.json`, `split.groups.json`, `modules/*.chunks.json` |
//! | [`flow`] | `flow.json`, `states.json`, `ids/*.json` |
//! | [`records`] | `provenance.json`, `overrides.json`, `feedback/*.json`, `tracker/status.json` |
//! | [`design`] | tokens, components, bindings, Unreal index, screen spec, decisions, lint, concepts, intake |
//! | [`capture`] | golden index and geometry, contracts, `latest.json` |
//! | [`service`] | journal, request bodies, read views, jobs, summary, pulse, presence, canvas |
//!
//! A file type implements [`FileModel`]: its name, its size limit, the text style of its
//! writer, and its semantic check. [`Document`] loads a file once into a lossless tree and a
//! typed value, and writes it back with the key order of the source.

pub mod capture;
pub mod design;
pub mod flow;
pub mod project;
pub mod records;
pub mod service;

use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::error::{CoreError, CoreResult};
use crate::json::{self, Json, JsonStyle};
use crate::validate;

/// A project file type.
pub trait FileModel: Serialize + DeserializeOwned {
    /// File name for messages (`overrides.json`).
    const WHAT: &'static str;
    /// Largest size that a read accepts, in bytes.
    const MAX_BYTES: usize;
    /// Text style of the writer of the reference.
    const STYLE: JsonStyle;
    /// Semantic checks that serde cannot express. Default: none.
    fn check(&self) -> CoreResult<()> {
        Ok(())
    }
}

/// A loaded file: the typed value and the tree it was read from (the key order to keep).
#[derive(Clone, Debug)]
pub struct Document<T> {
    /// The typed value. Change it, then [`Document::render`].
    pub value: T,
    /// The tree of the source, used as the key order template on write.
    pub source: Json,
}

impl<T: FileModel> Document<T> {
    /// Parses and checks a file. One text parse: the typed value is read from the tree.
    ///
    /// Fails with [`CoreError::TooLarge`] above [`FileModel::MAX_BYTES`], [`CoreError::Malformed`]
    /// for bad JSON, a duplicate key or a wrong shape, and the error of [`FileModel::check`].
    pub fn load(bytes: &[u8]) -> CoreResult<Self> {
        let source = json::parse(bytes, T::MAX_BYTES, T::WHAT)?;
        let value: T = T::deserialize(&source).map_err(|e| CoreError::malformed(T::WHAT, e))?;
        value.check()?;
        Ok(Document { value, source })
    }

    /// A new document with no source (a file that does not exist yet).
    pub fn new(value: T) -> Self {
        Document {
            value,
            source: Json::Null,
        }
    }

    /// The value as a tree with the key order of the source.
    pub fn tree(&self) -> CoreResult<Json> {
        let mut tree = json::to_tree(&self.value)?;
        json::reorder_like(&mut tree, &self.source);
        Ok(tree)
    }

    /// The text of the value in a style, with the key order of the source.
    pub fn render(&self, style: JsonStyle) -> CoreResult<String> {
        Ok(json::to_string(&self.tree()?, style))
    }
}

/// Parses a file straight into its type, with no tree (large tool files: geometry, index).
pub fn load_fast<T: FileModel>(bytes: &[u8]) -> CoreResult<T> {
    let value: T = json::parse_typed(bytes, T::MAX_BYTES, T::WHAT)?;
    value.check()?;
    Ok(value)
}

macro_rules! file_model {
    ($ty:ty, $what:literal, $max:expr, $style:expr) => {
        impl FileModel for $ty {
            const WHAT: &'static str = $what;
            const MAX_BYTES: usize = $max;
            const STYLE: JsonStyle = $style;
        }
    };
    ($ty:ty, $what:literal, $max:expr, $style:expr, |$v:ident| $check:expr) => {
        impl FileModel for $ty {
            const WHAT: &'static str = $what;
            const MAX_BYTES: usize = $max;
            const STYLE: JsonStyle = $style;
            fn check(&self) -> CoreResult<()> {
                let $v = self;
                $check
            }
        }
    };
}

use validate::{MAX_AUTHORED_FILE, MAX_SERVICE_FILE, MAX_TOOL_FILE};

file_model!(
    project::ProjectManifest,
    "project.json",
    MAX_AUTHORED_FILE,
    JsonStyle::AUTHORED,
    |m| validate::project::manifest(m)
);
file_model!(
    project::SplitGroups,
    "split.groups.json",
    MAX_AUTHORED_FILE,
    JsonStyle::AUTHORED
);
file_model!(
    project::ChunkMap,
    "chunk map",
    MAX_AUTHORED_FILE,
    JsonStyle::TOOL
);
file_model!(
    flow::Flow,
    "flow.json",
    MAX_AUTHORED_FILE,
    JsonStyle::AUTHORED
);
file_model!(
    flow::StatesFile,
    "states.json",
    MAX_AUTHORED_FILE,
    JsonStyle::AUTHORED,
    |s| validate::project::states(s)
);
file_model!(
    flow::IdMapFile,
    "ID map",
    MAX_AUTHORED_FILE,
    JsonStyle::AUTHORED
);
file_model!(
    records::ProvenanceFile,
    "provenance.json",
    MAX_SERVICE_FILE,
    JsonStyle::SERVICE
);
file_model!(
    records::OverridesFile,
    "overrides.json",
    MAX_SERVICE_FILE,
    JsonStyle::SERVICE,
    |doc| {
        let errors = validate::overrides::check_file(doc);
        if errors.is_empty() {
            Ok(())
        } else {
            Err(CoreError::InvalidList(errors))
        }
    }
);
file_model!(
    records::FeedbackFile,
    "feedback file",
    MAX_SERVICE_FILE,
    JsonStyle::SERVICE
);
file_model!(
    records::TrackerFile,
    "tracker/status.json",
    MAX_SERVICE_FILE,
    JsonStyle::SERVICE
);
file_model!(
    design::TokensFile,
    "tokens/tokens.json",
    MAX_SERVICE_FILE,
    JsonStyle::CONTRACT
);
file_model!(
    design::ComponentsFile,
    "components/components.json",
    MAX_SERVICE_FILE,
    JsonStyle::CONTRACT
);
file_model!(
    design::VocabularyFile,
    "components/vocabulary.json",
    MAX_SERVICE_FILE,
    JsonStyle::TOOL
);
file_model!(
    design::BindingsFile,
    "bindings/unreal.json",
    MAX_SERVICE_FILE,
    JsonStyle::SERVICE
);
file_model!(
    design::UnrealIndex,
    ".turboux/unreal-index.json",
    MAX_TOOL_FILE,
    JsonStyle::CONTRACT
);
file_model!(
    design::ScreenSpec,
    "screen.json",
    MAX_SERVICE_FILE,
    JsonStyle::SERVICE
);
file_model!(
    design::DecisionsFile,
    "rules/decisions.json",
    MAX_SERVICE_FILE,
    JsonStyle::SERVICE
);
file_model!(
    design::LintFindingsFile,
    ".turboux/lint/findings.json",
    MAX_TOOL_FILE,
    JsonStyle::CONTRACT
);
file_model!(
    design::LintBaseline,
    "rules/lint-baseline.json",
    MAX_TOOL_FILE,
    JsonStyle::CONTRACT
);
file_model!(
    design::RuleConfig,
    "rule file",
    MAX_AUTHORED_FILE,
    JsonStyle::AUTHORED
);
file_model!(
    design::Concept,
    "concept.json",
    MAX_SERVICE_FILE,
    JsonStyle::SERVICE
);
file_model!(
    design::IntakeMeta,
    "intake.json",
    MAX_SERVICE_FILE,
    JsonStyle::SERVICE
);
file_model!(
    capture::Geometry,
    "geometry",
    MAX_TOOL_FILE,
    JsonStyle::GOLDEN
);
file_model!(
    capture::GoldenIndex,
    "golden/index.json",
    MAX_TOOL_FILE,
    JsonStyle::GOLDEN
);
file_model!(
    capture::Contract,
    "contract.json",
    MAX_TOOL_FILE,
    JsonStyle::CONTRACT
);
file_model!(
    capture::ContractLatest,
    "latest.json",
    MAX_AUTHORED_FILE,
    JsonStyle::CONTRACT
);
file_model!(
    service::JobsFile,
    ".turboux/jobs.json",
    MAX_SERVICE_FILE,
    JsonStyle::GOLDEN
);
file_model!(
    service::JournalEntry,
    "journal line",
    MAX_SERVICE_FILE,
    JsonStyle::JOURNAL
);
