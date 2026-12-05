//! Request bodies of the write routes (`server/live.js`, `live-design.js`, `live-pulse.js`).
//!
//! Each function takes a body that serde has already read into its type, applies the bounds
//! and the trims of the reference, and returns the normalized value to store. The messages
//! name the field as the reference does (`patch.issues[2].text`).

use std::collections::HashSet;

use crate::error::{CoreError, CoreResult};
use crate::ids::{ItemName, ScreenId, StateId};
use crate::json::{Json, OrderedMap};
use crate::model::design::{
    AssetBinding, Decision, ElementBinding, Focus, Intent, IntentSource, ScreenBindingEntry,
    SpecDataField,
};
use crate::model::records::{Comment, CommentStatus, IdSource, ProvenanceValue, TrackerIssue};
use crate::model::service::{
    BindingsBody, ConceptBody, DecisionsBody, NewComment, OverridesBody, PresenceBody,
    ProvenanceBody, ProvenanceTarget, SceneLayers, SpecInput, TokenRenameBody, TrackerPatch,
};
use crate::validate::{
    bounded_list, has_control, key_text, safe_name, text_field, MAX_AUTHOR, MAX_BINDINGS_PER_PART,
    MAX_BULK, MAX_DECISIONS_PER_BODY, MAX_ISSUES, MAX_LAYER_DEPTH, MAX_LAYER_NODES, MAX_NATIVE,
    MAX_NATIVE_NAME, MAX_OVERRIDE_BODY_LIST, MAX_SPEC_DEPENDENCIES, MAX_SPEC_LIST, MAX_TEXT,
};

/// `Math.round` of JavaScript: halves go up (toward positive infinity).
pub fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

// ---------------------------------------------------------------------------------------------
// feedback

/// A checked new comment, before the service gives it a number, a date and an ID.
#[derive(Clone, Debug, PartialEq)]
pub struct CheckedComment {
    /// Element ID (trimmed, 200 characters).
    pub element_id: String,
    /// ID source (default `auto`).
    pub id_source: IdSource,
    /// State key (`""` when absent).
    pub state_key: String,
    /// Text (2000 characters).
    pub text: String,
    /// Rectangle rounded to 2 decimals.
    pub rect: Option<[f64; 4]>,
    /// Selector (500 characters).
    pub selector: Option<String>,
    /// Screen.
    pub screen: Option<ScreenId>,
    /// State.
    pub state: Option<StateId>,
}

/// Checks the comment of a feedback `add`.
pub fn new_comment(c: &NewComment) -> CoreResult<CheckedComment> {
    let rect = match c.rect {
        None => None,
        Some(r) => {
            if !r.iter().all(|v| v.is_finite() && v.abs() <= 100_000.0) {
                return Err(CoreError::invalid("comment.rect", "must be [x, y, w, h]"));
            }
            Some(r.map(|v| js_round(v * 100.0) / 100.0))
        }
    };
    Ok(CheckedComment {
        element_id: text_field(Some(&c.element_id), "comment.elementId", 200, true)?
            .unwrap_or_default(),
        id_source: c.id_source.unwrap_or(IdSource::Auto),
        state_key: text_field(c.state_key.as_deref(), "comment.stateKey", 200, false)?
            .unwrap_or_default(),
        text: text_field(Some(&c.text), "comment.text", MAX_TEXT, true)?.unwrap_or_default(),
        rect,
        selector: text_field(c.selector.as_deref(), "comment.selector", 500, false)?,
        screen: c.screen.clone(),
        state: c.state.clone(),
    })
}

/// The stored comment of a feedback `add`: the checked fields, then `n`, `status`, `createdAt`,
/// `author`, `uid`, in the key order of the reference.
pub fn build_comment(c: CheckedComment, n: u64, now: &str, author: &str, uid: &str) -> Comment {
    Comment {
        element_id: c.element_id,
        id_source: c.id_source,
        state_key: c.state_key,
        text: c.text,
        rect: c.rect,
        selector: c.selector,
        screen: c.screen,
        state: c.state,
        n,
        status: CommentStatus::Open,
        created_at: Some(now.to_owned()),
        author: Some(author.to_owned()),
        uid: Some(uid.to_owned()),
        updated_at: None,
        updated_by: None,
        extra: OrderedMap::new(),
    }
}

/// Checks the author of a feedback request (required, 80 characters).
pub fn author(value: &str) -> CoreResult<String> {
    Ok(text_field(Some(value), "author", MAX_AUTHOR, true)?.unwrap_or_default())
}

// ---------------------------------------------------------------------------------------------
// provenance

/// One checked provenance target.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CheckedTarget {
    /// An asset rule, by `match`.
    Asset(String),
    /// An element rule, by `selector`.
    Element(String),
}

/// A checked provenance write.
#[derive(Clone, Debug, PartialEq)]
pub struct CheckedProvenance {
    /// Targets (1 to 500).
    pub targets: Vec<CheckedTarget>,
    /// The value.
    pub provenance: ProvenanceValue,
    /// Note (`""` when absent).
    pub note: String,
    /// Reviewer.
    pub reviewer: String,
}

/// Checks a provenance body. `allowed` is the `values` list of the file (the five values when
/// the file has none).
pub fn provenance(
    body: &ProvenanceBody,
    allowed: &[ProvenanceValue],
) -> CoreResult<CheckedProvenance> {
    if body.target.is_some() && body.targets.is_some() {
        return Err(CoreError::invalid(
            "body",
            "give target or targets, not both",
        ));
    }
    let bulk = body.targets.is_some();
    let raw: Vec<&ProvenanceTarget> = match (&body.target, &body.targets) {
        (Some(t), None) => vec![t],
        (None, Some(list)) => list.iter().collect(),
        _ => Vec::new(),
    };
    if raw.is_empty() || raw.len() > MAX_BULK {
        return Err(CoreError::invalid(
            "targets",
            format!("must be a list of 1 to {MAX_BULK} targets"),
        ));
    }
    let mut targets = Vec::with_capacity(raw.len());
    for (i, t) in raw.into_iter().enumerate() {
        let name = if bulk {
            format!("targets[{i}]")
        } else {
            "target".to_owned()
        };
        targets.push(match t {
            ProvenanceTarget::Asset { matches } => CheckedTarget::Asset(
                text_field(Some(matches), &format!("{name}.match"), 300, true)?.unwrap_or_default(),
            ),
            ProvenanceTarget::Element { selector } => CheckedTarget::Element(
                text_field(Some(selector), &format!("{name}.selector"), 300, true)?
                    .unwrap_or_default(),
            ),
        });
    }
    let reviewer =
        text_field(Some(&body.reviewer), "reviewer", MAX_AUTHOR, true)?.unwrap_or_default();
    let note = text_field(body.note.as_deref(), "note", MAX_TEXT, false)?.unwrap_or_default();
    if !allowed.contains(&body.provenance) {
        let list: Vec<&str> = allowed.iter().map(|v| v.as_str()).collect();
        return Err(CoreError::invalid(
            "provenance",
            format!("must be one of {}", list.join(", ")),
        ));
    }
    Ok(CheckedProvenance {
        targets,
        provenance: body.provenance,
        note,
        reviewer,
    })
}

// ---------------------------------------------------------------------------------------------
// tracker

/// Checks and trims a tracker patch (`trackerPatch`). Unknown issue fields are refused.
pub fn tracker_patch(patch: &TrackerPatch) -> CoreResult<TrackerPatch> {
    let mut out = TrackerPatch {
        evidence: patch.evidence,
        ..TrackerPatch::default()
    };
    if let Some(game) = &patch.game {
        out.game = Some(match game {
            None => None,
            Some(g) => text_field(Some(g), "patch.game", 40, true)?,
        });
    }
    if let Some(owner) = &patch.owner {
        out.owner = Some(match owner {
            None => None,
            Some(o) => text_field(Some(o), "patch.owner", MAX_AUTHOR, true)?,
        });
    }
    if let Some(notes) = &patch.notes {
        out.notes = Some(Some(
            text_field(notes.as_deref(), "patch.notes", MAX_TEXT, false)?.unwrap_or_default(),
        ));
    }
    if let Some(native) = &patch.native {
        if native.len() > MAX_NATIVE {
            return Err(CoreError::invalid(
                "patch.native",
                format!("must be a list of up to {MAX_NATIVE} names"),
            ));
        }
        let mut list = Vec::with_capacity(native.len());
        for (i, n) in native.iter().enumerate() {
            list.push(
                text_field(
                    Some(n),
                    &format!("patch.native[{i}]"),
                    MAX_NATIVE_NAME,
                    true,
                )?
                .unwrap_or_default(),
            );
        }
        out.native = Some(list);
    }
    if let Some(issues) = &patch.issues {
        if issues.len() > MAX_ISSUES {
            return Err(CoreError::invalid(
                "patch.issues",
                format!("must be a list of up to {MAX_ISSUES} issues"),
            ));
        }
        let mut list = Vec::with_capacity(issues.len());
        for (i, x) in issues.iter().enumerate() {
            if let Some((k, _)) = x.extra.iter().next() {
                return Err(CoreError::invalid(
                    format!("patch.issues[{i}].{k}"),
                    "is not allowed",
                ));
            }
            let field =
                |v: &Option<Option<String>>, f: &str| -> CoreResult<Option<Option<String>>> {
                    match v {
                        Some(Some(s)) => {
                            Ok(
                                text_field(Some(s), &format!("patch.issues[{i}].{f}"), 200, false)?
                                    .map(Some),
                            )
                        }
                        _ => Ok(None),
                    }
                };
            list.push(TrackerIssue {
                id: text_field(
                    Some(&x.id),
                    &format!("patch.issues[{i}].id"),
                    MAX_AUTHOR,
                    true,
                )?
                .unwrap_or_default(),
                text: text_field(
                    Some(&x.text),
                    &format!("patch.issues[{i}].text"),
                    MAX_TEXT,
                    true,
                )?
                .unwrap_or_default(),
                state: x.state,
                source: field(&x.source, "source")?,
                class: field(&x.class, "class")?,
                extra: OrderedMap::new(),
            });
        }
        out.issues = Some(list);
    }
    if out == TrackerPatch::default() && patch.evidence.is_none() {
        return Err(CoreError::invalid("patch", "is empty"));
    }
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// overrides

/// Checks the list bounds of an overrides body: each list holds 200 entries at most and one
/// list is not empty. The records and the status notes are checked by the write.
pub fn overrides_body(body: &OverridesBody) -> CoreResult<()> {
    let up = body.upsert.as_ref().map_or(0, Vec::len);
    let rm = body.remove.as_ref().map_or(0, Vec::len);
    let st = body.status.as_ref().map_or(0, Vec::len);
    if up > MAX_OVERRIDE_BODY_LIST || rm > MAX_OVERRIDE_BODY_LIST || st > MAX_OVERRIDE_BODY_LIST {
        return Err(CoreError::invalid(
            "body",
            "upsert, remove and status must be lists of up to 200 entries",
        ));
    }
    if up == 0 && rm == 0 && st == 0 {
        return Err(CoreError::invalid(
            "body",
            "nothing to do: give upsert, remove or status",
        ));
    }
    for (i, c) in body.status.iter().flatten().enumerate() {
        text_field(
            c.note.as_deref(),
            &format!("status[{i}].note"),
            MAX_TEXT,
            false,
        )?;
    }
    for (i, id) in body.remove.iter().flatten().enumerate() {
        if crate::json::js_len(id) > super::overrides::limits::ID {
            return Err(CoreError::invalid(
                format!("remove[{i}]"),
                "is not a record id",
            ));
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// tokens

/// Checks a token rename and returns `(from, to)`. `to` follows `^[a-z][a-z0-9._-]{0,79}$`.
pub fn token_rename(body: &TokenRenameBody) -> CoreResult<(String, String)> {
    let from = text_field(Some(&body.from), "from", 80, true)?.unwrap_or_default();
    let to = text_field(Some(&body.to), "to", 80, true)?.unwrap_or_default();
    let ok = to.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && to
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c));
    if !ok {
        return Err(CoreError::invalid(
            "to",
            "must match ^[a-z][a-z0-9._-]{0,79}$",
        ));
    }
    Ok((from, to))
}

// ---------------------------------------------------------------------------------------------
// bindings

#[allow(clippy::option_option)] // The value of a nullable field: absent, null or a text.
fn entry_text(
    v: Option<&Option<String>>,
    name: &str,
    max: usize,
) -> CoreResult<Option<Option<String>>> {
    match v {
        Some(Some(s)) => Ok(Some(Some(key_text(Some(s), name, max)?))),
        _ => Ok(None),
    }
}

/// The checked patch of a bindings write: per part, the entries to set (`None`: remove).
#[derive(Clone, Debug, PartialEq, Default)]
pub struct BindingsPatch {
    /// Screen entries.
    pub screens: OrderedMap<ScreenId, Option<ScreenBindingEntry>>,
    /// Element entries.
    pub elements: OrderedMap<crate::ids::ElementId, Option<ElementBinding>>,
    /// Asset entries.
    pub assets: OrderedMap<String, Option<AssetBinding>>,
}

/// Checks a bindings body. `is_flow_screen(id)` is true for a screen of `flow.json`.
pub fn bindings(
    body: &BindingsBody,
    is_flow_screen: &dyn Fn(&str) -> bool,
) -> CoreResult<BindingsPatch> {
    let mut out = BindingsPatch::default();
    let mut n = 0usize;
    if let Some(screens) = &body.screens {
        bounded_list(
            &screens.keys().collect::<Vec<_>>(),
            "screens",
            MAX_BINDINGS_PER_PART,
        )?;
        for (k, e) in screens.iter() {
            if !is_flow_screen(k.as_str()) {
                return Err(CoreError::invalid(
                    format!("screens.{k}"),
                    "is not a screen of flow.json",
                ));
            }
            let name = format!("screens.{k}");
            let v = match e {
                None => None,
                Some(e) => Some(ScreenBindingEntry {
                    widget: entry_text(e.widget.as_ref(), &format!("{name}.widget"), 300)?,
                    class: entry_text(e.class.as_ref(), &format!("{name}.class"), 200)?,
                    definition: entry_text(
                        e.definition.as_ref(),
                        &format!("{name}.definition"),
                        300,
                    )?,
                    note: entry_text(e.note.as_ref(), &format!("{name}.note"), MAX_TEXT)?,
                }),
            };
            out.screens.insert(k.clone(), v);
            n += 1;
        }
    }
    if let Some(elements) = &body.elements {
        bounded_list(
            &elements.keys().collect::<Vec<_>>(),
            "elements",
            MAX_BINDINGS_PER_PART,
        )?;
        for (k, e) in elements.iter() {
            let name = format!("elements.{k}");
            let v = match e {
                None => None,
                Some(e) => Some(ElementBinding {
                    widget: entry_text(e.widget.as_ref(), &format!("{name}.widget"), 200)?,
                    class: entry_text(e.class.as_ref(), &format!("{name}.class"), 200)?,
                    asset: entry_text(e.asset.as_ref(), &format!("{name}.asset"), 300)?,
                    verdict: match e.verdict {
                        Some(Some(v)) => Some(Some(v)),
                        _ => None,
                    },
                    note: entry_text(e.note.as_ref(), &format!("{name}.note"), MAX_TEXT)?,
                }),
            };
            out.elements.insert(k.clone(), v);
            n += 1;
        }
    }
    if let Some(assets) = &body.assets {
        bounded_list(
            &assets.keys().collect::<Vec<_>>(),
            "assets",
            MAX_BINDINGS_PER_PART,
        )?;
        for (k, e) in assets.iter() {
            let key = key_text(Some(k), "assets key", 300)?;
            let name = format!("assets.{key}");
            let v = match e {
                None => None,
                Some(e) => Some(AssetBinding {
                    asset: entry_text(e.asset.as_ref(), &format!("{name}.asset"), 300)?,
                    note: entry_text(e.note.as_ref(), &format!("{name}.note"), MAX_TEXT)?,
                }),
            };
            out.assets.insert(key, v);
            n += 1;
        }
    }
    if n == 0 {
        return Err(CoreError::invalid(
            "body",
            "nothing to do: give screens, elements or assets",
        ));
    }
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// decisions

/// Checks a decisions body. `remove: [key]` is the same as `set: { key: null }`. The result
/// maps each key to its new decision (`None`: remove), with `owner` defaulted to `actor` and
/// `date` set to `now`.
pub fn decisions(
    body: &DecisionsBody,
    actor: &str,
    now: &str,
) -> CoreResult<OrderedMap<String, Option<Decision>>> {
    let remove = body.remove.as_deref().unwrap_or_default();
    bounded_list(remove, "remove", MAX_DECISIONS_PER_BODY)?;
    let mut entries: OrderedMap<String, Option<crate::model::service::DecisionInput>> =
        body.set.clone().unwrap_or_default();
    for k in remove {
        entries.insert(key_text(Some(k), "remove key", 300)?, None);
    }
    if entries.is_empty() || entries.len() > MAX_DECISIONS_PER_BODY {
        return Err(CoreError::invalid(
            "body",
            "give 1 to 500 decisions in set or remove",
        ));
    }
    let mut out = OrderedMap::with_capacity(entries.len());
    for (k, v) in entries.iter() {
        key_text(Some(k), "decision key", 300)?;
        let d = match v {
            None => None,
            Some(v) => Some(Decision {
                decision: v.decision,
                owner: Some(Some(
                    text_field(v.owner.as_deref(), "owner", MAX_AUTHOR, false)?
                        .unwrap_or_else(|| actor.to_owned()),
                )),
                reason: Some(
                    text_field(v.reason.as_deref(), "reason", MAX_TEXT, false)?.unwrap_or_default(),
                ),
                date: Some(Some(now.to_owned())),
            }),
        };
        out.insert(k.clone(), d);
    }
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// screen spec

/// The checked parts of a spec write, in the key order of the reference.
#[derive(Clone, Debug, PartialEq)]
pub struct CheckedSpec {
    /// Data fields.
    pub data: Vec<SpecDataField>,
    /// Intents.
    pub intents: Vec<Intent>,
    /// Focus rules.
    pub focus: Focus,
    /// Dependencies.
    pub dependencies: Vec<String>,
    /// Reviewer.
    pub reviewer: Option<String>,
}

#[allow(clippy::option_option)] // The value of a nullable field: absent, null or a text.
fn opt_text(
    v: Option<&Option<String>>,
    name: &str,
    max: usize,
) -> CoreResult<Option<Option<String>>> {
    let raw = v.and_then(Option::as_deref);
    Ok(Some(Some(
        text_field(raw, name, max, false)?.unwrap_or_default(),
    )))
}

/// Checks the spec of a spec write. `state_ok(state)` is true for a state in which the screen
/// is visible (its flow states, or a state whose golden geometry lists the screen).
pub fn spec(
    spec: &SpecInput,
    state_ok: &dyn Fn(&str) -> bool,
    screen: &str,
) -> CoreResult<CheckedSpec> {
    let data_in = spec.data.as_deref().unwrap_or_default();
    bounded_list(data_in, "spec.data", MAX_SPEC_LIST)?;
    let mut data = Vec::with_capacity(data_in.len());
    for (i, d) in data_in.iter().enumerate() {
        data.push(SpecDataField {
            field: key_text(Some(&d.field), &format!("spec.data[{i}].field"), 120)?,
            r#type: opt_text(d.r#type.as_ref(), "type", 60)?,
            owner: opt_text(d.owner.as_ref(), "owner", MAX_AUTHOR)?,
            read: opt_text(d.read.as_ref(), "read", 300)?,
            event: opt_text(d.event.as_ref(), "event", 300)?,
            note: opt_text(d.note.as_ref(), "note", MAX_TEXT)?,
        });
    }
    let intents_in = spec.intents.as_deref().unwrap_or_default();
    bounded_list(intents_in, "spec.intents", MAX_SPEC_LIST)?;
    let mut seen = HashSet::new();
    let mut intents = Vec::with_capacity(intents_in.len());
    for (i, x) in intents_in.iter().enumerate() {
        safe_name(&x.id, &format!("spec.intents[{i}].id"))?;
        if !seen.insert(x.id.clone()) {
            return Err(CoreError::invalid(
                "spec.intents",
                format!("duplicate id {}", x.id),
            ));
        }
        bounded_list(
            &x.states,
            &format!("spec.intents[{i}].states"),
            MAX_SPEC_LIST,
        )?;
        for s in &x.states {
            safe_name(s.as_str(), "state")?;
            if !state_ok(s.as_str()) {
                return Err(CoreError::invalid(
                    format!("spec.intents[{i}].states"),
                    format!("{s} is not a state in which {screen} is visible"),
                ));
            }
        }
        intents.push(Intent {
            id: x.id.clone(),
            label: opt_text(x.label.as_ref(), "label", 120)?,
            pad: opt_text(x.pad.as_ref(), "pad", 40)?,
            key: opt_text(x.key.as_ref(), "key", 40)?,
            states: x.states.clone(),
            source: x.source,
        });
    }
    let f = spec.focus.clone().unwrap_or(Focus {
        on_open: None,
        after_back: None,
        note: String::new(),
    });
    let focus = Focus {
        on_open: text_field(f.on_open.as_deref(), "focus.onOpen", 200, false)?,
        after_back: text_field(f.after_back.as_deref(), "focus.afterBack", 200, false)?,
        note: text_field(Some(&f.note), "focus.note", MAX_TEXT, false)?.unwrap_or_default(),
    };
    let deps_in = spec.dependencies.as_deref().unwrap_or_default();
    bounded_list(deps_in, "spec.dependencies", MAX_SPEC_DEPENDENCIES)?;
    let mut dependencies = Vec::with_capacity(deps_in.len());
    for (i, d) in deps_in.iter().enumerate() {
        dependencies.push(key_text(Some(d), &format!("spec.dependencies[{i}]"), 200)?);
    }
    let reviewer = text_field(spec.reviewer.as_deref(), "spec.reviewer", MAX_AUTHOR, false)?;
    Ok(CheckedSpec {
        data,
        intents,
        focus,
        dependencies,
        reviewer,
    })
}

/// The default source of an intent of client input.
pub const DEFAULT_INTENT_SOURCE: IntentSource = IntentSource::Authored;

// ---------------------------------------------------------------------------------------------
// concepts, presence, uploads

/// Checks the node tree of a concept layer file: each node is an object, 5000 nodes at most,
/// 40 levels at most (`children`).
pub fn layers(doc: &SceneLayers) -> CoreResult<()> {
    fn walk(nodes: &[Json], depth: usize, count: &mut usize) -> CoreResult<()> {
        if depth > MAX_LAYER_DEPTH {
            return Err(CoreError::invalid("layers", "bad node tree"));
        }
        for n in nodes {
            *count += 1;
            let Some(obj) = n.as_object().filter(|_| *count <= MAX_LAYER_NODES) else {
                return Err(CoreError::invalid(
                    "layers",
                    "a node is not an object, or more than 5000 nodes",
                ));
            };
            match obj.get("children") {
                None => {}
                Some(Json::Array(children)) => walk(children, depth + 1, count)?,
                Some(_) => return Err(CoreError::invalid("layers", "bad node tree")),
            }
        }
        Ok(())
    }
    let mut count = 0;
    walk(&doc.nodes, 0, &mut count)
}

/// Checks a concept body. `is_flow_screen(id)`: a screen of the flow; `screen_states(screen)`: the
/// states of a screen. Returns the title to set (required for a new concept).
pub fn concept(
    body: &ConceptBody,
    is_flow_screen: &dyn Fn(&str) -> bool,
    screen_states: &dyn Fn(&str) -> Vec<String>,
) -> CoreResult<Option<String>> {
    if !is_flow_screen(body.screen.as_str()) {
        return Err(CoreError::invalid("screen", "is not in flow.json"));
    }
    if let Some(Some(state)) = &body.state {
        if !screen_states(body.screen.as_str())
            .iter()
            .any(|s| s == state.as_str())
        {
            return Err(CoreError::invalid(
                "state",
                format!("{state} is not a state of {}", body.screen),
            ));
        }
    }
    if let Some(Some(l)) = &body.layers {
        layers(l)?;
    }
    let is_new = body.id.is_none();
    if is_new || body.title.is_some() {
        Ok(text_field(body.title.as_deref(), "title", 200, true)?)
    } else {
        Ok(None)
    }
}

/// A new concept ID: `c-` and the first 8 characters of a random hex text from the caller.
pub fn new_concept_id(random_hex: &str) -> CoreResult<ItemName> {
    let head: String = random_hex
        .chars()
        .filter(char::is_ascii_hexdigit)
        .take(8)
        .collect();
    ItemName::new(&format!("c-{}", head.to_ascii_lowercase()))
}

/// Checks a presence body; returns the trimmed name.
pub fn presence(body: &PresenceBody) -> CoreResult<String> {
    Ok(text_field(Some(&body.name), "name", MAX_AUTHOR, true)?.unwrap_or_default())
}

/// Picture type of an upload, from its first bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImageKind {
    /// PNG (`89 50 4E 47 0D 0A 1A 0A`).
    Png,
    /// JPEG (`FF D8 FF`).
    Jpeg,
}

impl ImageKind {
    /// The file name the service gives the picture.
    pub fn file_name(self) -> &'static str {
        match self {
            ImageKind::Png => "image.png",
            ImageKind::Jpeg => "image.jpg",
        }
    }
    /// The media type the request must declare.
    pub fn media_type(self) -> &'static str {
        match self {
            ImageKind::Png => "image/png",
            ImageKind::Jpeg => "image/jpeg",
        }
    }
}

/// The picture type of the bytes (magic number), or `None`.
pub fn image_kind(bytes: &[u8]) -> Option<ImageKind> {
    if bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some(ImageKind::Png)
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some(ImageKind::Jpeg)
    } else {
        None
    }
}

/// Checks a picture upload: the bytes are PNG or JPEG and the declared `Content-Type` agrees.
pub fn image_upload(bytes: &[u8], content_type: Option<&str>) -> CoreResult<ImageKind> {
    let Some(kind) = image_kind(bytes) else {
        return Err(CoreError::UnsupportedMedia(
            "The body is not a PNG or JPEG picture (magic bytes)".to_owned(),
        ));
    };
    let declared = content_type
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if declared != kind.media_type() {
        return Err(CoreError::UnsupportedMedia(format!(
            "Content-Type must be {} for these bytes",
            kind.media_type()
        )));
    }
    Ok(kind)
}

/// Checks the `Content-Type` of an intake page upload (`text/html`).
pub fn html_upload(content_type: Option<&str>, bytes: &[u8]) -> CoreResult<()> {
    let ct = content_type.unwrap_or("").to_ascii_lowercase();
    let ok = ct
        .strip_prefix("text/html")
        .is_some_and(|rest| rest.is_empty() || rest.starts_with(';'));
    if !ok {
        return Err(CoreError::UnsupportedMedia(
            "Content-Type must be text/html".to_owned(),
        ));
    }
    if bytes.is_empty() {
        return Err(CoreError::invalid("page", "The page is empty"));
    }
    Ok(())
}

/// True when the text has no control character: used for keys of maps.
pub fn clean_key(s: &str) -> bool {
    !has_control(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounding_is_javascript() {
        assert_eq!(js_round(-1.5).to_bits(), (-1.0f64).to_bits());
        assert_eq!(js_round(2.5).to_bits(), 3.0f64.to_bits());
        assert_eq!(
            (js_round(1.004 * 100.0) / 100.0).to_bits(),
            1.0f64.to_bits()
        );
    }

    #[test]
    fn pictures() {
        assert_eq!(
            image_upload(b"\x89PNG\r\n\x1a\nrest", Some("image/png; x")).unwrap(),
            ImageKind::Png
        );
        assert!(image_upload(b"\x89PNG\r\n\x1a\nrest", Some("image/jpeg")).is_err());
        assert!(image_upload(b"<svg/>", Some("image/png")).is_err());
        assert!(html_upload(Some("text/html; charset=utf-8"), b"<p>").is_ok());
        assert!(html_upload(Some("text/htmlx"), b"<p>").is_err());
    }
}
