//! Screen flow (`flow.json`), states (`states.json`) and element ID maps (`ids/*.json`).
//!
//! Unknown keys: kept (`extra`). The owner writes these files by hand. Unknown patterns and edge
//! kinds are kept too ([`Pattern::Other`], [`EdgeKind::Other`]): the reference only warns about
//! them ([`crate::validate::project::check_flow`]).

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ids::{ComponentId, ElementId, ScreenId, StateId};
use crate::json::ObjectMap;

open_text_enum! {
    /// Navigation pattern of a screen (`PATTERNS` of the reference).
    Pattern {
        Tabs => "tabs",
        FilterRotator => "filter.rotator",
        TileGrid => "tile.grid",
        Ribbon => "ribbon",
        List => "list",
        Popup => "popup",
        Unknown => "unknown",
    }
}

open_text_enum! {
    /// Kind of a flow edge. No kind is a plain forward edge.
    EdgeKind {
        /// Returns to an earlier screen.
        Back => "back",
        /// Reachable from anywhere (a pause menu).
        Global => "global",
    }
}

/// A pattern field: one pattern or a list.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum PatternField {
    /// One pattern.
    One(Pattern),
    /// Several patterns.
    Many(Vec<Pattern>),
}

impl PatternField {
    /// The patterns as a list (`patternsOf` of the reference).
    pub fn patterns(&self) -> Vec<&Pattern> {
        match self {
            PatternField::One(p) => vec![p],
            PatternField::Many(list) => list.iter().collect(),
        }
    }
}

/// `flow.json`: the screens of the project and the links between them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Flow {
    /// Format version: 1 (another value is a warning).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u32>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// The first screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start: Option<ScreenId>,
    /// Order of the live bridge and of the ID maps: popups and overlays first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen_order: Option<Vec<ScreenId>>,
    /// Lanes of the canvas.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub groups: Option<Vec<FlowGroup>>,
    /// The screens.
    pub screens: Vec<FlowScreen>,
    /// The links.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub edges: Option<Vec<FlowEdge>>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One lane of the flow.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct FlowGroup {
    /// Group ID.
    pub id: String,
    /// Title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One screen of the flow.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct FlowScreen {
    /// Screen ID.
    pub id: ScreenId,
    /// JavaScript condition: true when the page shows this screen (first true wins).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub when: Option<String>,
    /// Title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
    /// Lane.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub group: Option<String>,
    /// Navigation pattern(s).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pattern: Option<PatternField>,
    /// The state of the screen picture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub default: Option<StateId>,
    /// States of the screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub states: Option<Vec<StateId>>,
    /// Tab labels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tabs: Option<Vec<String>>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One link of the flow.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct FlowEdge {
    /// Source screen (an unknown screen is a warning, so this is plain text).
    pub from: String,
    /// Target screen (plain text, see `from`).
    pub to: String,
    /// The control that follows the link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub via: Option<String>,
    /// The input that follows the link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub input: Option<String>,
    /// Edge kind; none is a plain edge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub kind: Option<EdgeKind>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

// ---------------------------------------------------------------------------------------------
// states.json

/// `states.json`: the states of the golden set and of the live view.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct StatesFile {
    /// Format version (1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u32>,
    /// Revision (absent in hand-written files).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revision: Option<crate::ids::Revision>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Values for every state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub defaults: Option<StateDefaults>,
    /// The states, in capture order.
    pub states: Vec<StateEntry>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `states.json` `defaults`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct StateDefaults {
    /// Settle time after the setup, in ms.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub settle_ms: Option<f64>,
    /// Per-channel pixel tolerance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tolerance: Option<f64>,
    /// Pixels that may differ.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_pixels: Option<f64>,
    /// Steps run before the setup of each state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub before: Option<Vec<SetupStep>>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One state of `states.json`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct StateEntry {
    /// State ID.
    pub id: StateId,
    /// Screen of the state, when the flow does not list it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen: Option<ScreenId>,
    /// Title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
    /// Setup steps (one step or a list).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub setup: Option<StepList>,
    /// Tags.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tags: Option<Vec<String>>,
    /// Steps run before the setup (replaces `defaults.before`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub before: Option<Vec<SetupStep>>,
    /// Settle time in ms.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub settle_ms: Option<f64>,
    /// JavaScript condition that proves the setup reached the state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub expect: Option<String>,
    /// Per-channel pixel tolerance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tolerance: Option<f64>,
    /// Pixels that may differ.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_pixels: Option<f64>,
    /// False: compare the geometry only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pixel: Option<bool>,
    /// Selectors whose pixels the compare ignores.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mask: Option<Vec<String>>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// The `setup` of a state: one step or a list (the reference accepts both).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum StepList {
    /// A list of steps.
    Many(Vec<SetupStep>),
    /// One step.
    One(SetupStep),
}

impl StepList {
    /// The steps as a slice-like list.
    pub fn steps(&self) -> Vec<&SetupStep> {
        match self {
            StepList::Many(list) => list.iter().collect(),
            StepList::One(step) => vec![step],
        }
    }
}

/// One setup step (`checkStep` of the reference). The variants are tried in this order.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum SetupStep {
    /// A JavaScript expression, evaluated in the page global scope.
    Expr(String),
    /// Advance the virtual clock (golden) or wait (live), in ms.
    Advance(AdvanceStep),
    /// Press a key.
    Key(KeyStep),
    /// Wait until a JavaScript condition is true.
    Wait(WaitStep),
    /// Wait until the network is idle.
    Idle(IdleStep),
}

/// `{ "advance": ms }`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct AdvanceStep {
    /// Milliseconds.
    pub advance: f64,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `{ "key": name }`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct KeyStep {
    /// Key name of the browser (`Escape`, `a`).
    pub key: String,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `{ "wait": condition, "timeout"?: ms }`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct WaitStep {
    /// JavaScript condition.
    pub wait: String,
    /// Time limit in ms (default 10000).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub timeout: Option<f64>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// `{ "idle": true, "timeout"?: ms }`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct IdleStep {
    /// Always true.
    pub idle: True,
    /// Time limit in ms.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub timeout: Option<f64>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// The JSON value `true` (and only it).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct True;

impl Serialize for True {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_bool(true)
    }
}

impl<'de> Deserialize<'de> for True {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        if bool::deserialize(d)? {
            Ok(True)
        } else {
            Err(serde::de::Error::custom("expected true"))
        }
    }
}

impl TS for True {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;
    fn name(_: &ts_rs::Config) -> String {
        "true".to_owned()
    }
    fn inline(_: &ts_rs::Config) -> String {
        "true".to_owned()
    }
}

// ---------------------------------------------------------------------------------------------
// ids/*.json

/// One `ids/<name>.json` file: one map or a list of maps.
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
#[serde(untagged)]
pub enum IdMapFile {
    /// A list of maps.
    Many(Vec<IdMap>),
    /// One map.
    One(IdMap),
}

impl<'de> Deserialize<'de> for IdMapFile {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> serde::de::Visitor<'de> for V {
            type Value = IdMapFile;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("an ID map object or a list of ID maps")
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                seq: A,
            ) -> Result<IdMapFile, A::Error> {
                Vec::<IdMap>::deserialize(serde::de::value::SeqAccessDeserializer::new(seq))
                    .map(IdMapFile::Many)
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                map: A,
            ) -> Result<IdMapFile, A::Error> {
                IdMap::deserialize(serde::de::value::MapAccessDeserializer::new(map))
                    .map(IdMapFile::One)
            }
        }
        d.deserialize_any(V)
    }
}

impl IdMapFile {
    /// The maps of the file, in order.
    pub fn maps(&self) -> Vec<&IdMap> {
        match self {
            IdMapFile::Many(list) => list.iter().collect(),
            IdMapFile::One(m) => vec![m],
        }
    }
}

/// Element ID map of one screen (or a shared map: file name starts with `_`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct IdMap {
    /// Screen of the map; default: the file name without `.json`. A shared map names itself
    /// (`_shared`), so this is the map name, not always a flow screen ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen: Option<String>,
    /// JavaScript condition: the map applies while it is true (default `true`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub when: Option<String>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// The elements. The first map that claims an element wins.
    pub elements: Vec<IdElement>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One element of an ID map.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct IdElement {
    /// Element ID (`[*]` for a repeated item).
    pub id: ElementId,
    /// CSS selector under the stage.
    pub selector: String,
    /// Component name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub component: Option<ComponentId>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}
