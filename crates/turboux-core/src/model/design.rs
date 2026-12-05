//! Design data of a live project (`live-contract.md` 9.1 to 9.9): tokens, components, game bindings
//! and the Unreal index, screen specs, lint decisions, findings and baseline, concepts, intake.
//!
//! Unknown keys:
//! - kept (`extra`) at the top level of every file and in token, component and finding records:
//!   tools of other versions and owners add fields;
//! - refused in the entries that the service builds field by field from a validated body
//!   (binding entries, decisions, spec data and intents, `concept.json`, `intake.json`).

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ids::{ComponentId, ElementId, ItemName, Revision, ScreenId, StateId};
use crate::json::{Json, ObjectMap, OrderedMap};

// ---------------------------------------------------------------------------------------------
// tokens/tokens.json

/// `tokens/tokens.json`: the token registry, derived from the project by `tux tokens extract`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct TokensFile {
    /// Format version (1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u32>,
    /// Revision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revision: Option<Revision>,
    /// Date of the extract.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub date: Option<String>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Golden folder of the extract.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub golden: Option<String>,
    /// Tokens per group (`color`, `fontSize`, `radius`, `fontFamily`).
    #[serde(default)]
    pub groups: OrderedMap<String, Vec<Token>>,
    /// Pairs of almost equal values (merge candidates).
    #[serde(default)]
    pub near: Vec<NearPair>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One token. A name is stable: a value keeps its name on the next extract.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct Token {
    /// Token name (`color.gray.5`, `size.24`).
    pub name: String,
    /// CSS value.
    pub value: String,
    /// Count of uses in the sources.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub uses: Option<u64>,
    /// Files that use the value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub files: Option<Vec<String>>,
    /// Count of states whose geometry shows the value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub states: Option<u64>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// Two token names with almost equal values.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct NearPair {
    /// Token group.
    pub group: String,
    /// First token name.
    pub a: String,
    /// Second token name.
    pub b: String,
    /// Distance of the values (group unit).
    pub distance: f64,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

// ---------------------------------------------------------------------------------------------
// components/components.json

text_enum! {
    /// Status of a component of the registry.
    ComponentStatus {
        /// Named in an ID map.
        Mapped => "mapped",
        /// A cluster of repeated unmapped elements (possible one-off).
        Candidate => "candidate",
    }
}

text_enum! {
    /// Kind of a component prop.
    PropKind {
        /// A text node.
        Text => "text",
        /// An image source.
        Image => "image",
    }
}

/// `components/components.json`: the component registry.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ComponentsFile {
    /// Format version (1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u32>,
    /// Revision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revision: Option<Revision>,
    /// Date of the extract.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub date: Option<String>,
    /// Golden folder of the extract.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub golden: Option<String>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// The components. An ID can appear twice in files of older tools; the first one wins.
    pub components: Vec<Component>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One component of the registry.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct Component {
    /// Component ID.
    pub id: ComponentId,
    /// Title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
    /// Pattern name.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub pattern: Option<Option<String>>,
    /// Selectors of the instances.
    #[serde(default)]
    pub selectors: Vec<String>,
    /// Instance count per screen.
    #[serde(default)]
    pub instances: OrderedMap<String, u64>,
    /// Template file (`templates/<id>.html`), or `null`.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub template: Option<Option<String>>,
    /// Props of the template.
    #[serde(default)]
    pub props: Vec<ComponentProp>,
    /// How to rebuild the component.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub recipe: Option<Recipe>,
    /// Status.
    pub status: ComponentStatus,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One prop of a component template.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ComponentProp {
    /// Prop name (`^[A-Za-z0-9_.-]{1,40}$`).
    pub name: String,
    /// Kind.
    pub kind: PropKind,
    /// Selector of the node inside the template.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub selector: Option<String>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// The recipe of a component: the detail written by `tux components extract`, or a free text
/// of an older file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum Recipe {
    /// Root selector, size, style files, IDs and the best state.
    Detail(RecipeDetail),
    /// Free text.
    Text(String),
}

/// Recipe detail.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct RecipeDetail {
    /// Tag and classes of the root (`div.card.big`).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub root: Option<Option<String>>,
    /// `[width, height]` of the representative instance.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<[f64; 2]>>")]
    pub size: Option<Option<[f64; 2]>>,
    /// Style files that define a rule of the classes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub css: Option<Vec<String>>,
    /// Element IDs of the instances (20 at most).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ids: Option<Vec<String>>,
    /// State of the representative instance.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub state: Option<Option<String>>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `components/vocabulary.json`: names of the component vocabulary (a tool file).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct VocabularyFile {
    /// Format version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u32>,
    /// Revision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revision: Option<Revision>,
    /// Note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Entries, kept as they are.
    #[serde(default)]
    pub components: Vec<Json>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

// ---------------------------------------------------------------------------------------------
// bindings/unreal.json and the Unreal index

text_enum! {
    /// Format marker of a bindings file.
    BindingsFormat { TurbouxBindings => "turboux-bindings" }
}

text_enum! {
    /// Integration verdict of an element binding.
    Verdict {
        /// Reuse the native widget.
        Reuse => "REUSE",
        /// Extend the native widget.
        Extend => "EXTEND",
        /// Make a new widget.
        New => "NEW",
    }
}

/// `bindings/unreal.json`: links from screens, elements and assets to the game.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct BindingsFile {
    /// Always `turboux-bindings`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub format: Option<BindingsFormat>,
    /// Format version (1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u32>,
    /// Revision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revision: Option<Revision>,
    /// Adapter name (`unreal`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub adapter: Option<String>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Screen bindings.
    #[serde(default)]
    pub screens: OrderedMap<ScreenId, ScreenBinding>,
    /// Element bindings.
    #[serde(default)]
    pub elements: OrderedMap<ElementId, ElementBinding>,
    /// Asset bindings, by provenance key.
    #[serde(default)]
    pub assets: OrderedMap<String, AssetBinding>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// A screen binding: a widget name, or the full entry.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum ScreenBinding {
    /// Short form: the widget name.
    Widget(String),
    /// Full entry.
    Entry(ScreenBindingEntry),
}

/// Full screen binding.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ScreenBindingEntry {
    /// Widget Blueprint name (300 characters).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub widget: Option<Option<String>>,
    /// C++ class (200 characters).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub class: Option<Option<String>>,
    /// Definition asset (300 characters).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub definition: Option<Option<String>>,
    /// Note (2000 characters).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub note: Option<Option<String>>,
}

/// Element binding.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ElementBinding {
    /// Widget name inside the Widget Blueprint (200 characters).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub widget: Option<Option<String>>,
    /// C++ class (200 characters).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub class: Option<Option<String>>,
    /// Asset name (300 characters).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub asset: Option<Option<String>>,
    /// Integration verdict.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<Verdict>>")]
    pub verdict: Option<Option<Verdict>>,
    /// Note (2000 characters).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub note: Option<Option<String>>,
}

/// Asset binding.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AssetBinding {
    /// Asset name (300 characters).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub asset: Option<Option<String>>,
    /// Note (2000 characters).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub note: Option<Option<String>>,
}

text_enum! {
    /// Format marker of the Unreal index.
    UnrealIndexFormat { TurbouxUnrealIndex => "turboux-unreal-index" }
}

text_enum! {
    /// Kind of a reflected C++ type.
    ClassKind {
        /// `UCLASS`.
        Uclass => "UCLASS",
        /// `USTRUCT`.
        Ustruct => "USTRUCT",
        /// `UENUM`.
        Uenum => "UENUM",
        /// `UINTERFACE`.
        Uinterface => "UINTERFACE",
    }
}

/// `.turboux/unreal-index.json`: asset file names and reflected C++ types of the game tree.
/// The tool never opens a `.uasset` file. The file can hold tens of thousands of entries:
/// read it with [`crate::json::parse_typed`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct UnrealIndex {
    /// Always `turboux-unreal-index`.
    pub format: UnrealIndexFormat,
    /// Format version (1).
    pub version: u32,
    /// Date of the index.
    pub date: String,
    /// Game root.
    pub root: String,
    /// Content folders.
    #[serde(default)]
    pub content: Vec<String>,
    /// Source folders.
    #[serde(default)]
    pub source: Vec<String>,
    /// Asset prefixes.
    #[serde(default)]
    pub asset_prefixes: Vec<String>,
    /// Counts and time of the scan.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stats: Option<OrderedMap<String, f64>>,
    /// Assets.
    #[serde(default)]
    pub assets: Vec<UnrealAsset>,
    /// Reflected types.
    #[serde(default)]
    pub classes: Vec<UnrealClass>,
    /// Header files seen.
    #[serde(default)]
    pub headers: Vec<String>,
}

/// One asset file of the index.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UnrealAsset {
    /// File name without extension.
    pub name: String,
    /// Path relative to the root.
    pub path: String,
    /// Modified time (ISO 8601).
    pub modified: String,
    /// Size in bytes.
    pub size: u64,
}

/// One reflected C++ type of the index.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UnrealClass {
    /// Type name.
    pub name: String,
    /// Macro kind.
    pub kind: ClassKind,
    /// Header path relative to the root.
    pub file: String,
    /// Line of the macro.
    pub line: u64,
}

// ---------------------------------------------------------------------------------------------
// screens/<screen>/screen.json

text_enum! {
    /// Origin of an input intent.
    IntentSource {
        /// Measured from the action bar by `tux freeze`.
        Measured => "measured",
        /// Written by a person.
        Authored => "authored",
    }
}

/// `screens/<screen>/screen.json`: the authored part of a contract (`live-contract.md` 9.5).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ScreenSpec {
    /// Format version (1).
    pub version: u32,
    /// Screen ID (the service writes it; older files have none).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen: Option<ScreenId>,
    /// Revision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revision: Option<Revision>,
    /// Data fields of the screen.
    #[serde(default)]
    pub data: Vec<SpecDataField>,
    /// Input intents.
    #[serde(default)]
    pub intents: Vec<Intent>,
    /// Focus rules.
    pub focus: Focus,
    /// Other screens or systems that the screen needs.
    #[serde(default)]
    pub dependencies: Vec<String>,
    /// Reviewer name.
    #[serde(
        default,
        with = "crate::json::nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub reviewer: Option<Option<String>>,
    /// Unknown keys (owner notes), kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One data field of a screen spec. `null` and `""` both mean "not given".
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SpecDataField {
    /// Field name (120 characters, no control character).
    pub field: String,
    /// Type (60 characters).
    #[serde(
        default,
        with = "crate::json::nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub r#type: Option<Option<String>>,
    /// Owner system (80 characters).
    #[serde(
        default,
        with = "crate::json::nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub owner: Option<Option<String>>,
    /// How the screen reads it (300 characters).
    #[serde(
        default,
        with = "crate::json::nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub read: Option<Option<String>>,
    /// Event that changes it (300 characters).
    #[serde(
        default,
        with = "crate::json::nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub event: Option<Option<String>>,
    /// Note (2000 characters).
    #[serde(
        default,
        with = "crate::json::nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub note: Option<Option<String>>,
}

/// One input intent of a screen.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Intent {
    /// Intent ID (`safeName`: `^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$`).
    pub id: String,
    /// Label (120 characters).
    #[serde(
        default,
        with = "crate::json::nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub label: Option<Option<String>>,
    /// Gamepad glyph names joined with `+` (40 characters).
    #[serde(
        default,
        with = "crate::json::nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub pad: Option<Option<String>>,
    /// Keyboard glyph names joined with `+` (40 characters).
    #[serde(
        default,
        with = "crate::json::nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub key: Option<Option<String>>,
    /// States in which the intent is offered.
    #[serde(default)]
    pub states: Vec<StateId>,
    /// Origin (default `authored`).
    #[serde(default = "authored")]
    pub source: IntentSource,
}

fn authored() -> IntentSource {
    IntentSource::Authored
}

/// Focus rules of a screen.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Focus {
    /// Element that has the focus when the screen opens.
    #[serde(default)]
    pub on_open: Option<String>,
    /// Element that has the focus after a back from a child screen.
    #[serde(default)]
    pub after_back: Option<String>,
    /// Note.
    #[serde(default)]
    pub note: String,
}

// ---------------------------------------------------------------------------------------------
// rules/decisions.json, lint findings and baseline

text_enum! {
    /// Decision of the owner on a lint finding (`live-contract.md` 9.6).
    DecisionKind {
        /// Accepted exception: the finding is not an error.
        Exception => "exception",
        /// To fix.
        Fix => "fix",
        /// Will not be fixed.
        Wontfix => "wontfix",
    }
}

/// `rules/decisions.json`. A key is a finding key, or a group key `<rule>|<screen>`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct DecisionsFile {
    /// Format version (1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u32>,
    /// Revision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revision: Option<Revision>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Decisions by key.
    #[serde(default)]
    pub decisions: OrderedMap<String, Decision>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One decision.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Decision {
    /// The decision.
    pub decision: DecisionKind,
    /// Owner of the decision.
    #[serde(
        default,
        with = "crate::json::nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub owner: Option<Option<String>>,
    /// Reason.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reason: Option<String>,
    /// Date (ISO 8601).
    #[serde(
        default,
        with = "crate::json::nullable",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub date: Option<Option<String>>,
}

text_enum! {
    /// Severity of a lint finding.
    Severity {
        /// Error.
        Error => "error",
        /// Warning.
        Warning => "warning",
        /// Information.
        Info => "info",
    }
}

text_enum! {
    /// Ratchet status of a finding.
    FindingStatus {
        /// Not in the baseline: fails the run.
        New => "new",
        /// In the baseline.
        Accepted => "accepted",
        /// The owner decided "exception".
        Exception => "exception",
    }
}

text_enum! {
    /// Format marker of a findings file.
    LintFormat { TurbouxLint => "turboux-lint" }
}

/// `.turboux/lint/findings.json`: the output of `tux lint`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct LintFindingsFile {
    /// Always `turboux-lint`.
    pub format: LintFormat,
    /// Format version (1).
    pub version: u32,
    /// Date of the run.
    pub date: String,
    /// Project ID.
    pub project: String,
    /// Golden folder of the run.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub golden: Option<Option<String>>,
    /// One summary per rule.
    #[serde(default)]
    pub summary: Vec<RuleSummary>,
    /// Ratchet result.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ratchet: Option<RatchetResult>,
    /// The findings.
    #[serde(default)]
    pub findings: Vec<Finding>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// Summary of one lint rule.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct RuleSummary {
    /// Rule ID.
    pub id: String,
    /// One line description.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub describe: Option<String>,
    /// False when the project gives no data for the rule.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub configured: Option<bool>,
    /// Notes of the rule.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub notes: Option<Vec<String>>,
    /// Rule statistics (free shape).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stats: Option<ObjectMap>,
    /// Counts per severity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub counts: Option<OrderedMap<String, u64>>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// Ratchet result of a lint run.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct RatchetResult {
    /// Count of new findings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub new: Option<u64>,
    /// Baseline keys not found any more.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fixed: Option<Vec<String>>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One lint finding. `key` is stable between runs.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    /// Rule ID.
    pub rule: String,
    /// Severity.
    pub severity: Severity,
    /// State of the finding.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub state: Option<String>,
    /// Screen of the finding.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen: Option<String>,
    /// Element ID or path.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub element: Option<String>,
    /// Source file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub file: Option<String>,
    /// Line in the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line: Option<u64>,
    /// Count of a counted finding (the ratchet compares it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub count: Option<u64>,
    /// Stable key.
    pub key: String,
    /// Message.
    pub message: String,
    /// Ratchet status.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub status: Option<FindingStatus>,
    /// Baseline count when the count grew.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub grew_from: Option<u64>,
    /// Decision of the owner that applies.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub decision: Option<FindingDecision>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// The decision attached to a finding by the lint run.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FindingDecision {
    /// Key of the decision (finding key or group key).
    pub key: String,
    /// Decision.
    pub decision: DecisionKind,
    /// Owner.
    pub owner: Option<String>,
    /// Reason.
    pub reason: String,
    /// Date.
    pub date: Option<String>,
}

text_enum! {
    /// Format marker of the lint baseline.
    BaselineFormat { TurbouxLintBaseline => "turboux-lint-baseline" }
}

/// `rules/lint-baseline.json`: keys of the accepted findings, with an optional count.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct LintBaseline {
    /// Always `turboux-lint-baseline`.
    pub format: BaselineFormat,
    /// Format version (1).
    pub version: u32,
    /// Date of the update.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub date: Option<String>,
    /// Project ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project: Option<String>,
    /// Accepted keys; the value is the accepted count or `null`.
    pub keys: OrderedMap<String, Option<u64>>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// A lint rule configuration file (`rules/<rule>.json`): free shape, read by the lint rules.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(transparent)]
pub struct RuleConfig(pub ObjectMap);

// ---------------------------------------------------------------------------------------------
// concepts and intake

text_enum! {
    /// Status of a concept.
    ConceptStatus {
        /// Open.
        Open => "open",
        /// Turned into the page.
        Applied => "applied",
        /// Dropped.
        Dropped => "dropped",
    }
}

text_enum! {
    /// Provenance of a concept: always authored.
    ConceptProvenance { Authored => "authored" }
}

/// `concepts/<screen>/<conceptId>/concept.json`: an artist or Figma concept over a screen.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Concept {
    /// Format version (1).
    pub version: u32,
    /// Revision.
    #[serde(default)]
    pub revision: Revision,
    /// Concept ID (the folder name).
    pub id: ItemName,
    /// Screen (the parent folder name).
    pub screen: ScreenId,
    /// State of the picture, or `null`.
    pub state: Option<StateId>,
    /// Title (200 characters).
    pub title: String,
    /// Author.
    pub author: String,
    /// Creation date.
    pub date: String,
    /// Picture file (`image.png` or `image.jpg`), or `null`.
    pub image: Option<String>,
    /// Layer file (`layers.json`), or `null`.
    pub layers: Option<String>,
    /// Always `authored`.
    pub provenance: ConceptProvenance,
    /// Status.
    pub status: ConceptStatus,
}

/// `intake/<name>/intake.json`: metadata of an uploaded, untrusted page.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct IntakeMeta {
    /// Format version (1).
    pub version: u32,
    /// Revision.
    #[serde(default)]
    pub revision: Revision,
    /// Page name (the folder name).
    pub name: ItemName,
    /// Uploader.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub author: Option<String>,
    /// Upload date.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub date: Option<String>,
    /// Size in bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bytes: Option<u64>,
    /// sha256 of the page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sha256: Option<String>,
}
