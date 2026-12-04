//! Files that the live service writes: provenance, override records, feedback comments and the
//! tracker status.
//!
//! Unknown keys:
//! - `provenance.json`, `feedback/*.json`, `tracker/status.json`: kept (`extra`). Agents and
//!   owners add notes; imported feedback files carry fields of other tools.
//! - `overrides.json`: refused. The reference rebuilds every record from the allowed fields
//!   (`validateRecord`); a record with another field is a defect of the file.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ids::{ElementId, ProjectId, RecordId, Revision, ScreenId, StateId};
use crate::json::{Json, ObjectMap, OrderedMap};

// ---------------------------------------------------------------------------------------------
// provenance.json

text_enum! {
    /// Origin of an asset or an element (SPEC section 9). Only the UI owner sets a value other
    /// than `unknown` as a fact.
    ProvenanceValue {
        /// Comes from the game.
        Game => "game",
        /// Made by a person for the mockup.
        Authored => "authored",
        /// Made by an AI tool, to be replaced.
        AiPlaceholder => "ai-placeholder",
        /// Made by an AI tool and accepted by the owner.
        AiAccepted => "ai-accepted",
        /// Not known yet.
        Unknown => "unknown",
    }
}

/// `provenance.json`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ProvenanceFile {
    /// Format version (1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u32>,
    /// Revision (absent before the first service write).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revision: Option<Revision>,
    /// The allowed values (the five values when absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub values: Option<Vec<ProvenanceValue>>,
    /// Owner note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Rules for asset files, tried in order.
    #[serde(default)]
    pub assets: Vec<ProvenanceRecord>,
    /// Rules for page elements, tried in order.
    #[serde(default)]
    pub elements: Vec<ProvenanceRecord>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One provenance rule. An asset rule has `match`; an element rule has `selector`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProvenanceRecord {
    /// Asset path or glob (asset rules).
    #[serde(rename = "match", default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, rename = "match")]
    pub matches: Option<String>,
    /// CSS selector (element rules).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub selector: Option<String>,
    /// The value. Absent on a rule that a reviewer has not set yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub provenance: Option<ProvenanceValue>,
    /// Why an agent thinks so.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hint: Option<String>,
    /// What the item stands for in the game.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub stands_for: Option<Option<String>>,
    /// Note of the reviewer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Name of the reviewer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reviewer: Option<String>,
    /// Date of the review (ISO 8601).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reviewed_at: Option<String>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

// ---------------------------------------------------------------------------------------------
// overrides.json

text_enum! {
    /// Status of an override record (`live-contract.md` 9.3). Only `pending` and `requested` change
    /// the page.
    RecordStatus {
        /// Made in Edit mode, waits for a source change.
        Pending => "pending",
        /// Handed to an agent, with a note.
        Requested => "requested",
        /// Refused, with a reason.
        Rejected => "rejected",
        /// Made by a tool, shown as a ghost until the owner accepts it.
        Proposed => "proposed",
        /// Older files only.
        Applied => "applied",
    }
}

impl RecordStatus {
    /// True for a status that changes the page (`ACTIVE` of the reference).
    pub fn is_active(self) -> bool {
        matches!(self, RecordStatus::Pending | RecordStatus::Requested)
    }
}

text_enum! {
    /// Operation of an override record. Absent means `set`.
    RecordOp {
        /// Change an existing element.
        Set => "set",
        /// Insert a clone of a component template.
        Insert => "insert",
    }
}

text_enum! {
    /// CSS properties that an override record can set (`PROPS` of the reference). None of them
    /// can load a resource or run code. The order is the order of the generated style rule.
    CssProperty {
        /// `translate: <x>px [<y>px]`.
        Translate => "translate",
        /// Length, percentage or `auto`.
        Width => "width",
        /// Length, percentage or `auto`.
        Height => "height",
        /// A color.
        Color => "color",
        /// A color.
        BackgroundColor => "background-color",
        /// Pixels.
        FontSize => "font-size",
        /// 100 to 900, or a keyword.
        FontWeight => "font-weight",
        /// 0 to 1.
        Opacity => "opacity",
        /// One to four lengths or percentages.
        BorderRadius => "border-radius",
        /// `hidden` or `visible`.
        Visibility => "visibility",
        /// `none` or `inline-block`.
        Display => "display",
        /// `relative` (move of an inline element).
        Position => "position",
        /// Pixels.
        Left => "left",
        /// Pixels.
        Top => "top",
    }
}

impl CssProperty {
    /// The property of a name: the CSS name or the camelCase alias of the reference
    /// (`backgroundColor`, `fontSize`, `fontWeight`, `borderRadius`).
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "backgroundColor" => Some(CssProperty::BackgroundColor),
            "fontSize" => Some(CssProperty::FontSize),
            "fontWeight" => Some(CssProperty::FontWeight),
            "borderRadius" => Some(CssProperty::BorderRadius),
            other => CssProperty::from_text(other),
        }
    }

    /// The token group of the property (`TOKEN_GROUP`), when it has one.
    pub fn token_group(self) -> Option<TokenGroupName> {
        match self {
            CssProperty::Color | CssProperty::BackgroundColor => Some(TokenGroupName::Color),
            CssProperty::FontSize => Some(TokenGroupName::FontSize),
            CssProperty::BorderRadius => Some(TokenGroupName::Radius),
            _ => None,
        }
    }
}

impl crate::json::MapKey for CssProperty {
    fn from_key(key: String) -> Result<Self, String> {
        CssProperty::from_text(&key).ok_or_else(|| {
            format!(
                "css.{} is not an allowed property",
                key.chars().take(40).collect::<String>()
            )
        })
    }
    fn key_str(&self) -> &str {
        self.as_str()
    }
}

text_enum! {
    /// Groups of the token registry (`live-contract.md` 9.1).
    TokenGroupName {
        /// Colors.
        Color => "color",
        /// Font sizes.
        FontSize => "fontSize",
        /// Border radii.
        Radius => "radius",
        /// Font families.
        FontFamily => "fontFamily",
    }
}

/// The CSS of a record: allowed properties only, kebab-case names, checked values, in the order
/// of the request. Written as a JSON object.
pub type OverrideCss = OrderedMap<CssProperty, String>;

/// `overrides.json`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct OverridesFile {
    /// Format marker, when a tool wrote one (the service keeps it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub format: Option<String>,
    /// Format version (1).
    pub version: u32,
    /// Revision.
    #[serde(default)]
    pub revision: Revision,
    /// The records (old files: `overrides`).
    #[serde(alias = "overrides")]
    pub records: Vec<OverrideRecord>,
}

/// The target of a record: an element ID (with the instance index of a repeated item) or a CSS
/// path. An insert record names the parent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct OverrideTarget {
    /// Element ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub id: Option<ElementId>,
    /// Instance number of a repeated item, from 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub index: Option<u32>,
    /// Stable CSS path under the stage.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
}

/// Text of a record: a plain text for a set record, `{ <prop>: text }` for an insert record.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum OverrideText {
    /// New text of the element.
    Plain(String),
    /// Text props of the inserted component.
    Props(OrderedMap<String, String>),
}

/// One override record: a design change request made in Edit mode (`live-contract.md` 6.3, 9.2).
///
/// The field order is the order of `validateRecord`, so a written record has the bytes of the
/// reference. Build one from client input with [`crate::validate::overrides::normalize_record`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct OverrideRecord {
    /// `insert` for an insert record; absent for a set record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub op: Option<RecordOp>,
    /// Component of an insert record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub component: Option<crate::ids::ComponentId>,
    /// Child index of an insert record under its parent (0 to 10000).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub index: Option<u32>,
    /// The element (or the parent of an insert).
    pub target: OverrideTarget,
    /// Screen of the record.
    pub screen: Option<ScreenId>,
    /// State scope; `null` for every state.
    pub state: Option<StateId>,
    /// State key of the scope (needed with `state`).
    pub state_key: Option<String>,
    /// CSS changes.
    pub css: OverrideCss,
    /// Text change.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text: Option<OverrideText>,
    /// Token name of each style value that matches a token.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tokens: Option<OrderedMap<CssProperty, String>>,
    /// True when a style value of a token group matches no token.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub off_token: Option<bool>,
    /// Note of the author.
    pub note: String,
    /// Author name.
    pub author: String,
    /// Date of the record (ISO 8601).
    pub date: String,
    /// Status.
    pub status: RecordStatus,
    /// Why the record was rejected, or the note of a hand-off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reason: Option<String>,
    /// The tool that made a proposed record (`{ concept: "<id>" }`): up to 8 short scalars.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<OrderedMap<String, Json>>,
    /// Record ID.
    pub id: RecordId,
}

impl OverrideRecord {
    /// True when the record changes the page.
    pub fn is_active(&self) -> bool {
        self.status.is_active()
    }
    /// True for an insert record.
    pub fn is_insert(&self) -> bool {
        self.op == Some(RecordOp::Insert)
    }
}

// ---------------------------------------------------------------------------------------------
// feedback/*.json

text_enum! {
    /// Format marker of a feedback file.
    FeedbackFormat { TurbouxFeedback => "turboux-feedback" }
}

text_enum! {
    /// How the element ID of a comment was found.
    IdSource {
        /// From the ID maps.
        Map => "map",
        /// Made by the overlay from the element path.
        Auto => "auto",
    }
}

text_enum! {
    /// Status of a comment.
    CommentStatus {
        /// Open.
        Open => "open",
        /// Resolved.
        Done => "done",
    }
}

/// A feedback file: `feedback/comments.json` (written by the service) or an imported reviewer
/// file (`feedback/<date>-<name>.json`, never changed by the service).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackFile {
    /// Always `turboux-feedback`.
    pub format: FeedbackFormat,
    /// Format version (1).
    pub version: u32,
    /// Revision (service file only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revision: Option<Revision>,
    /// Project ID.
    pub project: ProjectId,
    /// Author of the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub author: Option<String>,
    /// Date of the export (ISO 8601).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub exported_at: Option<String>,
    /// The comments.
    pub comments: Vec<Comment>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One comment on an element.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    /// Element ID (map ID or an automatic ID of the overlay: free text up to 200 characters).
    pub element_id: String,
    /// How the ID was found.
    pub id_source: IdSource,
    /// State key at the time of the comment.
    pub state_key: String,
    /// Text.
    pub text: String,
    /// Rectangle of the element `[x, y, w, h]` in design pixels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rect: Option<[f64; 4]>,
    /// CSS selector of the element.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub selector: Option<String>,
    /// Screen named by the overlay.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen: Option<ScreenId>,
    /// State named by the overlay.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub state: Option<StateId>,
    /// Number in the file, from 1, unique per file.
    pub n: u64,
    /// Status.
    pub status: CommentStatus,
    /// Creation date (ISO 8601).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub created_at: Option<String>,
    /// Author name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub author: Option<String>,
    /// Unique ID (`c-<uuid>` for comments of the service).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub uid: Option<String>,
    /// Date of the last status change.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub updated_at: Option<String>,
    /// Author of the last status change.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub updated_by: Option<String>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

// ---------------------------------------------------------------------------------------------
// tracker/status.json

text_enum! {
    /// Evidence level of a screen (proposal section 6): E0 (mockup only) to E5.
    Evidence { E0 => "E0", E1 => "E1", E2 => "E2", E3 => "E3", E4 => "E4", E5 => "E5" }
}

text_enum! {
    /// State of a tracker issue.
    IssueState {
        /// Reported by a reviewer.
        Reported => "reported",
        /// Confirmed and open.
        Open => "open",
        /// Fixed.
        Fixed => "fixed",
        /// Closed.
        Closed => "closed",
    }
}

/// `tracker/status.json`: the authored part of the tracker.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct TrackerFile {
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
    /// Status per screen.
    #[serde(default)]
    pub screens: OrderedMap<ScreenId, ScreenStatus>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// Tracker status of one screen. `null` clears a field.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ScreenStatus {
    /// Evidence level.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<Evidence>>")]
    pub evidence: Option<Option<Evidence>>,
    /// Game status (free text up to 40 characters: `in-progress`, `none-known`).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub game: Option<Option<String>>,
    /// Owner of the screen.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub owner: Option<Option<String>>,
    /// Native asset or class names.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub native: Option<Vec<String>>,
    /// Notes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub notes: Option<String>,
    /// Issues.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub issues: Option<Vec<TrackerIssue>>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}

/// One issue of a screen.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct TrackerIssue {
    /// Issue ID.
    pub id: String,
    /// Class of the issue.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub class: Option<Option<String>>,
    /// Text.
    pub text: String,
    /// Where the issue was found.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::json::nullable"
    )]
    #[ts(optional, as = "Option<Option<String>>")]
    pub source: Option<Option<String>>,
    /// State.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub state: Option<IssueState>,
    /// Unknown keys, kept.
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: ObjectMap,
}
