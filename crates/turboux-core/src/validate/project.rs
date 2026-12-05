//! Rules of the hand-written project files: the manifest (`validateManifest`), the flow
//! (`checkFlow`), the states (`normalizeStates`) and the order of the ID maps (`orderIdMaps`).

use std::collections::{HashMap, HashSet};

use crate::error::{CoreError, CoreResult};
use crate::model::flow::{Flow, IdMap, Pattern, StatesFile};
use crate::model::project::ProjectManifest;

/// Version of `project.json`.
pub const MANIFEST_VERSION: u32 = 2;

/// Checks the manifest rules that serde cannot express. Every problem is listed (the owner
/// edits the file by hand; one round trip per typo is slow).
pub fn manifest(m: &ProjectManifest) -> CoreResult<()> {
    let mut errs = Vec::new();
    if m.version != MANIFEST_VERSION {
        errs.push(format!("version must be {MANIFEST_VERSION}"));
    }
    if m.title.is_empty() {
        errs.push("title must be a non-empty string".to_owned());
    }
    if m.source.file.is_empty() {
        errs.push("source.file must be a non-empty string".to_owned());
    }
    if let Some(sha) = &m.source.sha256 {
        let hex = sha.len() == 64
            && sha
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c));
        if !sha.is_empty() && !hex {
            errs.push("source.sha256 must be 64 hex characters".to_owned());
        }
    }
    if m.stage.selector.is_empty() {
        errs.push("stage.selector must be a non-empty string".to_owned());
    }
    if m.shell.is_empty() {
        errs.push("shell must be a non-empty string".to_owned());
    }
    if m.asset_dirs.iter().any(|d| {
        d.is_empty()
            || d == "."
            || d == ".."
            || !d
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
    }) {
        errs.push("assetDirs must be an array of plain folder names".to_owned());
    }
    if let Some(patches) = m
        .build
        .as_ref()
        .and_then(|b| b.single.as_ref())
        .and_then(|s| s.patches.as_ref())
    {
        for (i, p) in patches.iter().enumerate() {
            if p.find.is_empty() {
                errs.push(format!(
                    "build.single.patches[{i}].find must be a non-empty string"
                ));
            }
        }
    }
    if errs.is_empty() {
        Ok(())
    } else {
        Err(CoreError::InvalidList(
            errs.into_iter()
                .map(|e| format!("project.json: {e}"))
                .collect(),
        ))
    }
}

/// Result of [`check_flow`].
#[derive(Clone, Debug, Default)]
pub struct FlowCheck {
    /// Problems that make the data unusable (no screens, duplicate IDs).
    pub errors: Vec<String>,
    /// Everything else: the page still draws, the owner fixes the data at his pace.
    pub warnings: Vec<String>,
    /// State -> screen.
    pub state_screen: HashMap<String, String>,
    /// Screen -> states, in the order of `states.json`.
    pub screen_states: HashMap<String, Vec<String>>,
}

/// Checks the flow against the states (`checkFlow` of `tux/lib/flow-data.mjs`), with the same
/// messages. A state belongs to a screen by its own `screen` field or by the `states` list of
/// the screen.
// One function, in the order of `checkFlow`, so a review can compare it line by line.
#[allow(clippy::too_many_lines)]
pub fn check_flow(flow: &Flow, states: &StatesFile) -> FlowCheck {
    let mut c = FlowCheck::default();
    if flow.version != Some(1) {
        let v = flow
            .version
            .map_or_else(|| "undefined".to_owned(), |v| v.to_string());
        c.warnings.push(format!("version is {v}, expected 1"));
    }
    if flow.screens.is_empty() {
        c.errors.push("screens is empty or missing".to_owned());
    }
    let mut ids: HashSet<&str> = HashSet::new();
    let groups: HashSet<&str> = flow
        .groups
        .iter()
        .flatten()
        .map(|g| g.id.as_str())
        .collect();
    for s in &flow.screens {
        if !ids.insert(s.id.as_str()) {
            c.errors
                .push(format!("screen \"{}\" is defined twice", s.id));
        }
        match s.group.as_deref() {
            None | Some("") => c.warnings.push(format!("screen \"{}\" has no group", s.id)),
            Some(g) if !groups.is_empty() && !groups.contains(g) => {
                c.warnings.push(format!(
                    "screen \"{}\": group \"{g}\" is not in groups",
                    s.id
                ));
            }
            Some(_) => {}
        }
        let patterns: Vec<&Pattern> = s.pattern.as_ref().map(|p| p.patterns()).unwrap_or_default();
        for p in patterns {
            if !p.is_known() {
                c.warnings.push(format!(
                    "screen \"{}\": pattern \"{p}\" is not one of {}",
                    s.id,
                    Pattern::KNOWN.join(", ")
                ));
            }
        }
    }
    if let Some(start) = &flow.start {
        if !ids.contains(start.as_str()) {
            c.warnings
                .push(format!("start \"{start}\" is not a screen"));
        }
    }
    for (i, e) in flow.edges.iter().flatten().enumerate() {
        let at = format!("edge {} ({} -> {})", i + 1, e.from, e.to);
        if !ids.contains(e.from.as_str()) {
            c.warnings
                .push(format!("{at}: unknown screen \"{}\" in from", e.from));
        }
        if !ids.contains(e.to.as_str()) {
            c.warnings
                .push(format!("{at}: unknown screen \"{}\" in to", e.to));
        }
        if e.via.as_deref().is_none_or(str::is_empty) {
            c.warnings.push(format!("{at}: no via"));
        }
        if let Some(k) = &e.kind {
            if !k.is_known() {
                c.warnings
                    .push(format!("{at}: kind \"{k}\" is not one of back, global"));
            }
        }
    }
    let known: HashSet<&str> = states.states.iter().map(|s| s.id.as_str()).collect();
    for s in &flow.screens {
        for st in s.states.iter().flatten() {
            if !known.contains(st.as_str()) {
                c.warnings.push(format!(
                    "screen \"{}\" lists state \"{st}\", which is not in states.json",
                    s.id
                ));
                continue;
            }
            match c.state_screen.get(st.as_str()) {
                Some(other) if other != s.id.as_str() => {
                    c.warnings.push(format!(
                        "state \"{st}\" is listed by \"{other}\" and \"{}\"",
                        s.id
                    ));
                }
                Some(_) => {}
                None => {
                    c.state_screen.insert(st.to_string(), s.id.to_string());
                }
            }
        }
    }
    for st in &states.states {
        let Some(screen) = &st.screen else { continue };
        if !ids.contains(screen.as_str()) {
            c.warnings.push(format!(
                "state \"{}\" has screen \"{screen}\", which is not in the flow",
                st.id
            ));
        } else if let Some(other) = c
            .state_screen
            .get(st.id.as_str())
            .filter(|o| o.as_str() != screen.as_str())
        {
            c.warnings.push(format!(
                "state \"{}\": screen \"{screen}\" in states.json, \"{other}\" in flow.json",
                st.id
            ));
        } else {
            c.state_screen.insert(st.id.to_string(), screen.to_string());
        }
    }
    for st in &states.states {
        if !c.state_screen.contains_key(st.id.as_str()) {
            c.warnings
                .push(format!("state \"{}\" belongs to no screen", st.id));
        }
    }
    for s in &flow.screens {
        c.screen_states.entry(s.id.to_string()).or_default();
    }
    for st in &states.states {
        if let Some(sc) = c.state_screen.get(st.id.as_str()) {
            if let Some(list) = c.screen_states.get_mut(sc) {
                list.push(st.id.to_string());
            }
        }
    }
    for s in &flow.screens {
        let list = c
            .screen_states
            .get(s.id.as_str())
            .cloned()
            .unwrap_or_default();
        if list.is_empty() {
            c.warnings.push(format!("screen \"{}\" has no state", s.id));
        }
        if let Some(d) = &s.default {
            if !list.iter().any(|x| x == d.as_str()) {
                c.warnings.push(format!(
                    "screen \"{}\": default state \"{d}\" is not one of its states",
                    s.id
                ));
            }
        }
    }
    c
}

/// The state of the screen picture: its `default` state when it is one of its states, else
/// its first state (`defaultState`).
pub fn default_state<'a>(
    flow_screen_default: Option<&str>,
    screen_states: &'a [String],
) -> Option<&'a str> {
    match flow_screen_default {
        Some(d) => screen_states
            .iter()
            .find(|s| s.as_str() == d)
            .or_else(|| screen_states.first()),
        None => screen_states.first(),
    }
    .map(String::as_str)
}

/// Checks `states.json` (`normalizeStates`): unique IDs. The ID rule and the setup step forms
/// are checked by the types.
pub fn states(doc: &StatesFile) -> CoreResult<()> {
    let mut seen = HashSet::new();
    for s in &doc.states {
        if !seen.insert(s.id.as_str()) {
            return Err(CoreError::invalid(
                "states.json",
                format!("duplicate id {}", s.id),
            ));
        }
    }
    Ok(())
}

/// One map with its file facts, for [`order_id_maps`].
#[derive(Clone, Debug)]
pub struct MapEntry<'a> {
    /// File name of the map (`shop.json`, `_shared.json`).
    pub file: &'a str,
    /// The map.
    pub map: &'a IdMap,
}

impl MapEntry<'_> {
    /// Screen of the map: its `screen` field, else the file name without `.json`.
    pub fn screen(&self) -> &str {
        self.map
            .screen
            .as_deref()
            .unwrap_or_else(|| self.file.strip_suffix(".json").unwrap_or(self.file))
    }
    /// A shared map: the file name starts with `_`.
    pub fn shared(&self) -> bool {
        self.file.starts_with('_')
    }
}

/// Orders the ID maps (`orderIdMaps`): the first map that claims an element wins.
///
/// With `flow.screenOrder`: the screens of `screenOrder`, then the other flow screens in flow
/// order, then maps of unknown screens, then the shared maps; ties by file name, then input
/// order. Without it: screen maps by file name, shared maps last. The port uses the flow order
/// from the start (defect 2 of `phase-contract.md` section 7).
pub fn order_id_maps<'a>(maps: Vec<MapEntry<'a>>, flow: Option<&Flow>) -> Vec<MapEntry<'a>> {
    let order = flow
        .and_then(|f| f.screen_order.as_ref())
        .filter(|o| !o.is_empty());
    let mut rows: Vec<(usize, MapEntry<'a>)> = maps.into_iter().enumerate().collect();
    match (order, flow) {
        (Some(order), Some(flow)) => {
            let mut rank: HashMap<&str, u64> = HashMap::new();
            for id in order {
                let n = rank.len() as u64;
                rank.entry(id.as_str()).or_insert(n);
            }
            for s in &flow.screens {
                let n = rank.len() as u64;
                rank.entry(s.id.as_str()).or_insert(n);
            }
            let key = |m: &MapEntry<'_>| -> u64 {
                if m.shared() {
                    2_000_000_000
                } else {
                    rank.get(m.screen()).copied().unwrap_or(1_000_000_000)
                }
            };
            rows.sort_by(|(ia, a), (ib, b)| {
                key(a)
                    .cmp(&key(b))
                    .then_with(|| a.file.cmp(b.file))
                    .then(ia.cmp(ib))
            });
        }
        _ => {
            rows.sort_by(|(ia, a), (ib, b)| {
                a.shared()
                    .cmp(&b.shared())
                    .then_with(|| a.file.cmp(b.file))
                    .then(ia.cmp(ib))
            });
        }
    }
    rows.into_iter().map(|(_, m)| m).collect()
}
