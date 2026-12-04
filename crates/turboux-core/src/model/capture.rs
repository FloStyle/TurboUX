//! Golden set (`golden/index.json`, `golden/<state>.geom.json`) and frozen contracts
//! (`screens/<screen>/rev-<N>/contract.json`, `latest.json`).
//!
//! These files are written by tools in a fixed shape. The geometry and the contract instances
//! are large and regular: their records refuse unknown keys and have no `extra` map, so a parse
//! of a file of several megabytes does no buffering per element. The top levels keep unknown
//! keys (`extra`) for forward compatibility.
//!
//! Field order is the order of the reference writers (`golden-capture.mjs`, `harness.js`,
//! `contract.mjs`, `freeze.mjs`), so a written file has the bytes of the reference.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ids::{ElementId, ScreenId, StateId};
use crate::json::{ObjectMap, OrderedMap};
use crate::model::design::{ElementBinding, Intent, ScreenBinding, SpecDataField};

/// A rectangle `[x, y, width, height]` in design pixels (2 decimals).
pub type Rect = [f64; 4];

/// Computed style subset of the harness (`STYLE` of `harness.js`), in its order.
/// All values are the CSS text of `getComputedStyle`; a long `backgroundImage` is a hash.
#[derive(Clone, Debug, PartialEq, Default, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StyleSubset {
    /// `color`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub color: Option<String>,
    /// `background-color`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub background_color: Option<String>,
    /// `background-image` (`none`, or `hash:<8 hex>:<length>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub background_image: Option<String>,
    /// `font-family`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub font_family: Option<String>,
    /// `font-size`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub font_size: Option<String>,
    /// `font-weight`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub font_weight: Option<String>,
    /// `opacity`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub opacity: Option<String>,
    /// `border-radius`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub border_radius: Option<String>,
    /// `visibility`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub visibility: Option<String>,
}

// ---------------------------------------------------------------------------------------------
// golden/<state>.geom.json

/// `golden/<state>.geom.json`: the geometry of one state, every element under the stage in
/// document order. Read it with [`crate::json::parse_typed`]: no tree, linear time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Geometry {
    /// State ID.
    pub id: StateId,
    /// State key at capture time, or `null`.
    pub state_key: Option<String>,
    /// False: geometry only, no pixel compare.
    pub pixel: bool,
    /// Per-channel pixel tolerance.
    pub tolerance: f64,
    /// Pixels that may differ.
    pub max_pixels: f64,
    /// Mask selectors of the state.
    pub mask: Vec<String>,
    /// Rectangles of the mask selectors.
    pub masks: Vec<MaskRect>,
    /// The stage.
    pub stage: GeomStage,
    /// Design size `[width, height]`.
    pub design: [f64; 2],
    /// Elements in document order.
    pub elements: Vec<GeomElement>,
    /// Screens whose ID map was active (the capture had ID maps).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub id_screens: Option<Vec<String>>,
}

/// One rectangle of a mask selector.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct MaskRect {
    /// The selector.
    pub selector: String,
    /// The rectangle.
    pub rect: Rect,
}

/// The stage of a geometry.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct GeomStage {
    /// Stage selector.
    pub selector: String,
    /// Stage rectangle in the viewport.
    pub rect: Rect,
    /// Stage scale (4 decimals).
    pub scale: f64,
}

/// One element of a geometry (`__tux.measure` of `harness.js`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct GeomElement {
    /// Stable CSS path from the stage: `tag:nth-child(i)` joined with `>`.
    pub path: String,
    /// Tag name, lower case.
    pub tag: String,
    /// Class attribute, trimmed.
    pub cls: String,
    /// Rectangle, or `null` when the element has no box.
    pub rect: Option<Rect>,
    /// Own text, white space collapsed, 80 characters at most.
    pub text: String,
    /// Style subset.
    pub style: StyleSubset,
    /// Image source (`img`, `video`, `image`, `source`): a path or a hash.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub src: Option<String>,
    /// Canvas only: the canvas is not blank.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ink: Option<bool>,
    /// Element ID from the ID maps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub id: Option<ElementId>,
    /// Index among the matches of a repeated ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub idn: Option<u32>,
}

// ---------------------------------------------------------------------------------------------
// golden/index.json

text_enum! {
    /// Capture status of a state.
    CaptureStatus {
        /// Captured.
        Ok => "ok",
        /// The setup or the capture failed.
        Error => "error",
    }
}

/// `golden/index.json`: the index of a golden set.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GoldenIndex {
    /// Tool version (`tux-golden/1`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tool: Option<String>,
    /// Capture date.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub date: Option<String>,
    /// The captured page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<GoldenSource>,
    /// Project ID and title.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<GoldenProject>>")]
    pub project: Option<Option<GoldenProject>>,
    /// Browser of the capture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub browser: Option<GoldenBrowser>,
    /// Runner configuration.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub config: Option<ObjectMap>,
    /// Total time in ms.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub total_ms: Option<f64>,
    /// Counts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub summary: Option<GoldenSummary>,
    /// One record per state.
    pub states: Vec<GoldenState>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// The page of a capture.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct GoldenSource {
    /// File path or URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub label: Option<String>,
    /// URL of the capture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub url: Option<String>,
    /// sha256 of the page, or `null`.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub sha256: Option<Option<String>>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// Project of a capture.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct GoldenProject {
    /// Project ID.
    pub id: String,
    /// Title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
}

/// Browser of a capture.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct GoldenBrowser {
    /// Product string.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub product: Option<String>,
    /// Command line flags.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub flags: Option<Vec<String>>,
}

/// Counts of a capture.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GoldenSummary {
    /// States captured.
    pub states: u64,
    /// States with status ok.
    pub ok: u64,
    /// States with an error.
    pub errors: u64,
    /// Page errors over all states.
    pub page_errors: u64,
}

/// One page error of a capture (`page.errors` of `cdp.mjs`), in the key order of the reference.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct PageError {
    /// `exception`, `console`, `log` or `load`.
    #[serde(rename = "type")]
    pub kind: String,
    /// Log source (`network`, `javascript`), for a `log` error.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<String>,
    /// Message text (one to three lines joined, 500 characters at most for a console error).
    pub text: String,
    /// URL of the script or of the resource.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub url: Option<String>,
    /// Line number of an exception.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line: Option<f64>,
}

/// One entry of the page errors of a state: the record that the capture writes, or a plain
/// text (older or hand-made index files).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum PageErrorEntry {
    /// The record of the capture.
    Record(PageError),
    /// A plain text.
    Text(String),
}

/// One state record of `golden/index.json`, in the key order of `golden-capture.mjs`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GoldenState {
    /// State ID.
    pub id: StateId,
    /// Title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
    /// Status.
    pub status: CaptureStatus,
    /// State key, or `null`.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub state_key: Option<Option<String>>,
    /// Page errors: script exceptions, console errors and browser log errors.
    #[serde(default)]
    pub errors: Vec<PageErrorEntry>,
    /// Time of the state in ms.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ms: Option<f64>,
    /// Time per phase in ms.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub phases: Option<OrderedMap<String, f64>>,
    /// Setup error.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub setup_error: Option<String>,
    /// Screenshots taken until two were equal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub shots: Option<u32>,
    /// True when the pictures never settled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unstable: Option<bool>,
    /// Stage scale.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scale: Option<f64>,
    /// Stage position when it moved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stage_moved: Option<[f64; 2]>,
    /// Count of elements with an ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ids: Option<u64>,
    /// Element IDs whose selector failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bad_id_selectors: Option<Vec<String>>,
    /// Count of elements.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub elements: Option<u64>,
    /// Capture error.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub capture_error: Option<String>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

// ---------------------------------------------------------------------------------------------
// contracts

text_enum! {
    /// Format marker of a contract.
    ContractFormat { TurbouxContract => "turboux-contract" }
}

/// `screens/<screen>/rev-<N>/contract.json`: a frozen screen contract (version 1 or 2).
/// A revision is never changed after its creation.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct Contract {
    /// Always `turboux-contract`.
    pub format: ContractFormat,
    /// 1, or 2 with `spec`, `bindings` and `tokens`.
    pub version: u32,
    /// Screen ID.
    pub screen: ScreenId,
    /// Revision of the contract (from 1).
    pub revision: u64,
    /// Freeze date.
    pub date: String,
    /// Source page and golden set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<ContractSource>,
    /// Tool version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tool: Option<String>,
    /// States of the screen.
    pub states: Vec<ContractState>,
    /// Elements by ID.
    pub elements: Vec<ContractElement>,
    /// IDs of the maps that no state shows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub absent: Option<Vec<ElementId>>,
    /// Assets that the states show.
    #[serde(default)]
    pub assets: Vec<ContractAsset>,
    /// Count of visible elements with no ID, per state.
    #[serde(default)]
    pub unmapped: OrderedMap<String, u64>,
    /// Lint counts per rule.
    #[serde(default)]
    pub lint: OrderedMap<String, u64>,
    /// Freeze note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Screen spec (version 2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub spec: Option<ContractSpec>,
    /// Bindings (version 2), or `null` with no bindings file.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<ContractBindings>>")]
    pub bindings: Option<Option<ContractBindings>>,
    /// Tokens (version 2), or `null` with no token registry.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<ContractTokens>>")]
    pub tokens: Option<Option<ContractTokens>>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// Source of a contract.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ContractSource {
    /// sha256 of the page, or `null`.
    #[serde(default)]
    pub sha256: Option<String>,
    /// Date of the golden set, or `null`.
    #[serde(default)]
    pub golden: Option<String>,
}

/// One state of a contract.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ContractState {
    /// State ID.
    pub id: StateId,
    /// Title.
    pub title: String,
    /// State key, or `null`.
    pub state_key: Option<String>,
}

/// One element of a contract.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ContractElement {
    /// Element ID.
    pub id: ElementId,
    /// Component, or `null`.
    pub component: Option<String>,
    /// Selector of the map entry.
    pub selector: String,
    /// Map (screen or shared map name).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub map: Option<String>,
    /// Most instances in one state.
    pub repeat: u64,
    /// Instances per state.
    pub states: OrderedMap<String, Vec<ContractInstance>>,
}

/// One instance of an element in one state.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ContractInstance {
    /// Rectangle, or `null`.
    pub rect: Option<Rect>,
    /// Own text.
    pub text: String,
    /// Style subset.
    pub style: StyleSubset,
    /// Visible in the state.
    pub visible: bool,
}

/// One asset of a contract.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ContractAsset {
    /// Asset path.
    pub path: String,
    /// Provenance value, or `none` with no rule.
    pub provenance: String,
    /// What the asset stands for, or `null`.
    pub stands_for: Option<String>,
}

/// The spec section of a contract (version 2).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ContractSpec {
    /// Revision of `screen.json` at the freeze.
    pub revision: Option<u64>,
    /// Data fields.
    pub data: Vec<SpecDataField>,
    /// Intents.
    pub intents: Vec<Intent>,
    /// Focus rules, or `null`.
    pub focus: Option<crate::model::design::Focus>,
    /// Dependencies.
    pub dependencies: Vec<String>,
    /// Reviewer, or `null`.
    pub reviewer: Option<String>,
}

/// The bindings section of a contract (version 2).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ContractBindings {
    /// Screen binding with its resolution status, or `null`.
    pub screen: Option<ResolvedScreenBinding>,
    /// Element bindings of the contract elements, with their status.
    pub elements: OrderedMap<String, ResolvedElementBinding>,
    /// Bound elements and element IDs.
    pub coverage: BindingCoverage,
}

/// A screen binding and its resolution status (`found`, `missing`, `ambiguous`, `no-index`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ResolvedScreenBinding {
    /// The binding.
    pub binding: ScreenBinding,
    /// Status, or `null`.
    pub status: Option<String>,
}

/// An element binding and its resolution status (`inner` for a widget inside a Blueprint).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ResolvedElementBinding {
    /// The binding.
    pub binding: ElementBinding,
    /// Status, or `null`.
    pub status: Option<String>,
}

/// Binding coverage of a contract.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct BindingCoverage {
    /// Bound elements.
    pub bound: u64,
    /// Element IDs.
    pub ids: u64,
}

/// The tokens section of a contract (version 2).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ContractTokens {
    /// Revision of the registry, or `null`.
    pub registry_revision: Option<u64>,
    /// Style values that match a token.
    pub on_token: u64,
    /// Style values that match no token.
    pub off_token: u64,
    /// Per element, per style property: the value and its token (`null`: off token).
    pub elements: OrderedMap<String, OrderedMap<String, TokenUse>>,
}

/// A style value and its token.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct TokenUse {
    /// The CSS value.
    pub value: String,
    /// The token name, or `null`.
    pub token: Option<String>,
}

/// `screens/<screen>/latest.json`: the last revision of a contract.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ContractLatest {
    /// Screen ID.
    pub screen: ScreenId,
    /// Last revision.
    pub revision: u64,
    /// Freeze date.
    pub date: String,
    /// Folder of the revision (`rev-<N>`).
    pub path: String,
}

/// One entry of the contract list (`GET /api/live/<id>/contracts`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ContractListEntry {
    /// Screen ID.
    pub screen: ScreenId,
    /// Revisions on disk, ascending.
    pub revisions: Vec<u64>,
    /// The last revision, or `null`.
    pub latest: Option<ContractLatestRef>,
}

/// Revision and date of the last contract.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ContractLatestRef {
    /// Revision.
    pub revision: u64,
    /// Date, or `null`.
    pub date: Option<String>,
}

/// `GET /api/live/<id>/contracts`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ContractList {
    /// One entry per screen with a contract.
    pub contracts: Vec<ContractListEntry>,
}

/// A contract pack (`pack.md`): metadata for a client; the text is markdown.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PackPage {
    /// A page of lines of the pack.
    pub text: String,
    /// Line count of the pack.
    pub total_lines: u64,
    /// Offset of the next page, or `null`.
    pub next_offset: Option<u64>,
}

/// Revision of a contract revision folder, from its name (`rev-<N>`, N from 1).
pub fn contract_revision_of(folder: &str) -> Option<u64> {
    let digits = folder.strip_prefix("rev-")?;
    if digits.is_empty() || digits.len() > 9 || !digits.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok().filter(|n| *n >= 1)
}
