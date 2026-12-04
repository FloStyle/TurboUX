//! Project manifest (`project.json`) and the split side files.
//!
//! Unknown keys: kept (`extra`) at every level. The owner edits the manifest by hand and adds
//! notes; the reference reads only the keys it knows.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ids::ProjectId;
use crate::json::ObjectMap;

text_enum! {
    /// Format marker of `project.json`.
    ProjectFormat { TurbouxProject => "turboux-project" }
}

text_enum! {
    /// Kind of a project folder. Only the split legacy page exists today.
    ProjectKind {
        /// One HTML page split into a shell, style files and script modules.
        LegacyHtml => "legacy-html",
    }
}

text_enum! {
    /// How `tux split` cuts the scripts of the page.
    SplitGranularity {
        /// One module file per inline script.
        File => "file",
        /// Top-level statements, grouped by `split.groups.json`.
        Declaration => "declaration",
    }
}

/// `project.json`: the manifest of a live project.
///
/// Contract: `format` is `turboux-project`, `version` is 2 (checked by
/// [`crate::validate::project::manifest`]); `id` follows the store ID rule.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProjectManifest {
    /// Always `turboux-project`.
    pub format: ProjectFormat,
    /// Format version: 2.
    pub version: u32,
    /// Project ID.
    pub id: ProjectId,
    /// Title shown in the application.
    pub title: String,
    /// Folder kind.
    pub kind: ProjectKind,
    /// The page that the project was split from.
    pub source: ProjectSource,
    /// Starting viewport of the capture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub viewport: Option<Size>,
    /// The stage element of the page.
    pub stage: Stage,
    /// Shell file name (`shell.html`).
    pub shell: String,
    /// Asset folders copied next to the page (plain folder names).
    pub asset_dirs: Vec<String>,
    /// Page expressions of the runtime.
    pub runtime: Runtime,
    /// States file name (default `states.json`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub states: Option<String>,
    /// ID map folder name (default `ids`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ids: Option<String>,
    /// Provenance file name (default `provenance.json`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub provenance: Option<String>,
    /// Rules folder name (default `rules`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rules: Option<String>,
    /// Build options.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub build: Option<BuildConfig>,
    /// Split facts written by `tux split`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub split: Option<SplitConfig>,
    /// Game tree of the read-only adapter (`live-contract.md` 9.4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub game: Option<GameConfig>,
    /// Keys that the model does not know, kept in order.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `project.json` `source`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSource {
    /// Absolute path of the page that the project follows (read only, `live-contract.md` 9.11).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
    /// File name of the page.
    pub file: String,
    /// sha256 of the page (64 lower case hex digits).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sha256: Option<String>,
    /// Date of the last split (ISO 8601).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub split_at: Option<String>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// A width and a height in CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Size {
    /// Width.
    pub width: f64,
    /// Height.
    pub height: f64,
}

/// `project.json` `stage`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Stage {
    /// CSS selector of the stage element.
    pub selector: String,
    /// Design width of the stage.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub design_width: Option<f64>,
    /// Design height of the stage.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub design_height: Option<f64>,
    /// Page chrome to hide in embed mode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub chrome: Option<StageChrome>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `stage.chrome`: selectors and CSS that embed mode applies.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct StageChrome {
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Selectors to hide.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hide: Option<Vec<String>>,
    /// Extra CSS of embed mode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub css: Option<String>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `project.json` `runtime`: JavaScript expressions evaluated in the page.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    /// Truthy when the page is ready.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ready: Option<String>,
    /// Text that names the current screen state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub state_key: Option<String>,
    /// Fixed clock of the harness (ISO 8601).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub clock: Option<String>,
    /// Seed of the harness random numbers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub seed: Option<f64>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `project.json` `build`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct BuildConfig {
    /// Options of the single-file build.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub single: Option<SingleBuild>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `build.single`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct SingleBuild {
    /// Text patches of the single-file build, applied in order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub patches: Option<Vec<BuildPatch>>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One text patch of a build: replace `find` by `replace`, `count` times (all when absent).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct BuildPatch {
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Text to find (not empty).
    pub find: String,
    /// Replacement text.
    pub replace: String,
    /// Expected number of hits (integer, 0 or more).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub count: Option<u32>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `project.json` `split`: what the last `tux split` wrote.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct SplitConfig {
    /// Cut granularity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub granularity: Option<SplitGranularity>,
    /// Group rules file (`split.groups.json`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub groups: Option<String>,
    /// sha256 of the shell at the last split.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub shell: Option<String>,
    /// Parts of the last split, with their hashes (the base of the conflict check).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parts: Option<Vec<SplitPart>>,
    /// Embedded data file names (`embedded/<sha12>.<ext>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub embedded: Option<Vec<String>>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One part of a split: a style or module file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct SplitPart {
    /// Project-relative file name.
    pub file: String,
    /// Size in bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bytes: Option<u64>,
    /// sha256 of the content.
    pub sha256: String,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `project.json` `game`: the game tree that the read-only adapter indexes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GameConfig {
    /// Root folder of the game tree (never written by the tool).
    pub root: String,
    /// Content folders, relative to the root.
    #[serde(default)]
    pub content: Vec<String>,
    /// Source folders, relative to the root.
    #[serde(default)]
    pub source: Vec<String>,
    /// Asset name prefixes to index.
    #[serde(default)]
    pub asset_prefixes: Vec<String>,
    /// Folder names to skip.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub skip_dirs: Option<Vec<String>>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `split.groups.json`: rules that group the chunks of a declaration split into files.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct SplitGroups {
    /// Format version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u32>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Rules in order; the first match wins.
    pub groups: Vec<SplitGroupRule>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

text_enum! {
    /// What a split group rule matches.
    SplitMatchOn {
        /// The declared names of the chunk.
        Name => "name",
        /// The banner comment of the chunk.
        Banner => "banner",
    }
}

/// One rule of `split.groups.json`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct SplitGroupRule {
    /// Target group (file stem under `modules/`).
    pub group: String,
    /// What the regular expression tests.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub on: Option<SplitMatchOn>,
    /// Regular expression (JavaScript syntax).
    #[serde(rename = "match")]
    pub pattern: String,
    /// Regular expression on the script file name that limits the rule.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub script: Option<String>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

text_enum! {
    /// Format marker of a chunk map.
    ChunksFormat { TurbouxChunks => "turboux-chunks" }
}

/// `modules/<NN_name>.chunks.json`: where the chunks of one script went.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChunkMap {
    /// Always `turboux-chunks`.
    pub format: ChunksFormat,
    /// Format version.
    pub version: u32,
    /// The script this map belongs to.
    pub script: String,
    /// First chunk number.
    pub first: u64,
    /// Last chunk number.
    pub last: u64,
    /// Files that hold the chunks.
    pub files: Vec<String>,
}
