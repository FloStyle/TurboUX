//! The tracker merge that the summary route uses: `buildTracker` of
//! `tux/lib/tracker-data.mjs` with no golden geometry measure (the summary of the reference
//! passes an empty measure map: the tracker job measures).
//!
//! Only the parts that the summary reads are built: per screen the title, group, pattern,
//! default state, golden facts, contract, lint counts, evidence, game, owner and issues; the
//! screen of each comment; the totals; the warnings.
//!
//! Why this is not `turboux_contract::tracker::build_tracker`: the tool builds the whole
//! tracker document. It takes the full latest contract of each screen (it copies its elements
//! and states into the row), the flow, states and ID maps of its own project model, and the
//! compiled provenance rules. The summary needs none of that: it reads the head of each latest
//! contract (cached per file stamp), and it reuses the flow and the ID maps that the service
//! already holds. The tool path would parse every latest `contract.json` in full and the flow
//! files a second time on each summary rebuild. The constants are those of the tool.

use std::collections::{HashMap, HashSet};

use turboux_core::json::{Json, ObjectMap};

use crate::obj;
use crate::project::{FlowData, MapRow};
use crate::tree::{arr_at, num, str_at, truthy};

pub use turboux_contract::tracker::{EVIDENCE, PROVENANCE};

/// The last contract of a screen (`loadContracts`).
#[derive(Clone, Debug, PartialEq)]
pub struct ContractRef {
    /// Screen (the `screen` field of the contract, else the folder name).
    pub screen: String,
    /// Revision (the value of `latest.json`).
    pub revision: Json,
    /// Date of the contract, else of `latest.json`, else `null`.
    pub date: Json,
}

/// Inputs of the merge.
#[derive(Debug)]
pub struct TrackerInput<'a> {
    /// Flow, states and the flow check.
    pub flow: &'a FlowData,
    /// `tracker/status.json`.
    pub status: Option<&'a Json>,
    /// ID maps in build order.
    pub maps: &'a [MapRow],
    /// `provenance.json`.
    pub provenance: Option<&'a Json>,
    /// Last contracts, in folder order.
    pub contracts: &'a [ContractRef],
    /// Last lint findings file.
    pub lint: Option<&'a Json>,
    /// Merged comments.
    pub comments: &'a [Json],
    /// `golden/index.json`.
    pub golden_index: Option<&'a Json>,
    /// State -> state key, from the golden index.
    pub state_keys: &'a [(String, String)],
}

/// One screen of the merge.
#[derive(Clone, Debug)]
pub struct TrackerScreen {
    /// Screen ID.
    pub id: String,
    /// Title (the ID when the flow has none).
    pub title: Json,
    /// Group (`""` when none).
    pub group: Json,
    /// Patterns (a list).
    pub pattern: Json,
    /// Default state, or `null`.
    pub default_state: Option<String>,
    /// `{ failed, errors }` of the golden index.
    pub golden: Json,
    /// Last contract.
    pub contract: Option<ContractRef>,
    /// Lint counts `{ error, warning, info, fresh }` when a lint file exists.
    pub lint: Option<Json>,
    /// Evidence level, or `null`.
    pub evidence: Option<String>,
    /// Game status (as in the file), or `null`.
    pub game: Json,
    /// Owner (as in the file), or `null`.
    pub owner: Json,
    /// State of each issue (`open` when absent).
    pub issue_states: Vec<String>,
}

/// Result of the merge.
#[derive(Debug)]
pub struct Tracker {
    /// One row per flow screen, in flow order.
    pub screens: Vec<TrackerScreen>,
    /// The screen of each comment, in comment order.
    pub comment_screens: Vec<Option<String>>,
    /// Totals that the summary reads.
    pub totals: Totals,
    /// Warnings of the merge.
    pub warnings: Vec<String>,
}

/// Totals of the merge.
#[derive(Debug)]
pub struct Totals {
    /// Flow screens.
    pub screens: u64,
    /// States.
    pub states: u64,
    /// States that belong to a screen.
    pub states_mapped: u64,
    /// Element IDs of the maps.
    pub ids: u64,
    /// Screens with a contract.
    pub contracts: u64,
    /// `{ open, total }` issues.
    pub issues: Json,
    /// Count per evidence level.
    pub evidence: Json,
    /// Count per game status.
    pub game: Json,
    /// Count of provenance rules per value.
    pub provenance_rules: Json,
    /// `{ error, warning, info, fresh }` when a lint file exists.
    pub lint: Option<Json>,
}

/// `[\d+]` -> `[*]`: a repeated element ID names its family.
pub fn norm_id(id: &str) -> String {
    let mut out = String::with_capacity(id.len());
    let mut rest = id;
    while let Some(open) = rest.find('[') {
        let (head, tail) = rest.split_at(open);
        out.push_str(head);
        let after = tail.get(1..).unwrap_or("");
        let digits = after.bytes().take_while(u8::is_ascii_digit).count();
        if digits > 0 && after.as_bytes().get(digits) == Some(&b']') {
            out.push_str("[*]");
            rest = after.get(digits + 1..).unwrap_or("");
        } else {
            out.push('[');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

/// `latestRevision`: the revision named by `latest.json` (a number, digits in a text, or the
/// `revision`, `rev` or `latest` field), or `None`.
pub fn latest_revision(latest: &Json, depth: u8) -> Option<Json> {
    if depth > 8 {
        return None;
    }
    match latest {
        Json::Number(_) => Some(latest.clone()),
        Json::String(s) => {
            let start = s.find(|c: char| c.is_ascii_digit())?;
            let digits: String = s
                .get(start..)
                .unwrap_or("")
                .chars()
                .take_while(char::is_ascii_digit)
                .collect();
            digits.parse::<f64>().ok().map(num)
        }
        Json::Object(m) => {
            for k in ["revision", "rev", "latest"] {
                match m.get(k) {
                    None | Some(Json::Null) => {}
                    Some(v) => return latest_revision(v, depth + 1),
                }
            }
            None
        }
        _ => None,
    }
}

/// `Array.isArray(s.pattern) ? s.pattern : [s.pattern || 'unknown']` of a flow screen tree.
pub fn patterns_of(screen: Option<&Json>) -> Json {
    match screen.and_then(|s| s.get("pattern")) {
        Some(Json::Array(list)) => Json::Array(list.clone()),
        p if truthy(p) => Json::Array(vec![p.cloned().unwrap_or(Json::Null)]),
        _ => Json::Array(vec![Json::from("unknown")]),
    }
}

/// `String(v)` as an object key of JavaScript.
fn js_key(v: &Json) -> String {
    match v {
        Json::String(s) => s.to_string(),
        Json::Bool(b) => b.to_string(),
        Json::Number(_) => crate::tree::text(v),
        Json::Array(items) => items
            .iter()
            .map(|x| {
                if x.is_null() {
                    String::new()
                } else {
                    js_key(x)
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        Json::Object(_) => "[object Object]".to_owned(),
        Json::Null => "null".to_owned(),
    }
}

fn or_null(v: Option<&Json>) -> Json {
    if truthy(v) {
        v.cloned().unwrap_or(Json::Null)
    } else {
        Json::Null
    }
}

/// The merge (`buildTracker`, the parts that the summary reads).
// One function in the order of buildTracker, so a review can compare it line by line.
#[allow(clippy::too_many_lines)]
pub fn build(input: &TrackerInput<'_>) -> Tracker {
    let flow = &input.flow.flow;
    let screen_states = &input.flow.check.screen_states;
    let empty = ObjectMap::new();
    let status_screens = input
        .status
        .and_then(|s| s.get("screens"))
        .and_then(Json::as_object)
        .unwrap_or(&empty);
    let flow_ids: HashSet<&str> = flow.screens.iter().map(|s| s.id.as_str()).collect();
    let mut warnings = Vec::new();
    for k in status_screens.keys() {
        if !flow_ids.contains(k.as_ref()) {
            warnings.push(format!("status.json: screen \"{k}\" is not in flow.json"));
        }
    }
    let mut contracts: Vec<&ContractRef> = Vec::new();
    for c in input.contracts {
        // A later folder with the same screen replaces the earlier one in place (Map.set).
        if let Some(slot) = contracts.iter_mut().find(|x| x.screen == c.screen) {
            *slot = c;
        } else {
            contracts.push(c);
        }
    }
    for c in &contracts {
        if !flow_ids.contains(c.screen.as_str()) {
            warnings.push(format!(
                "contract for screen \"{}\", which is not in flow.json",
                c.screen
            ));
        }
    }
    let state_screen = &input.flow.check.state_screen;
    let golden_states: HashMap<&str, &Json> = input
        .golden_index
        .map(|g| arr_at(g, "states"))
        .unwrap_or_default()
        .iter()
        .filter_map(|s| str_at(s, "id").map(|id| (id, s)))
        .collect();

    // Lint per screen.
    let findings: Option<&[Json]> = input.lint.map(|doc| match doc {
        Json::Array(list) => list.as_slice(),
        other => arr_at(other, "findings"),
    });
    let mut lint_by: HashMap<String, [u64; 4]> = HashMap::new();
    for f in findings.unwrap_or_default() {
        let by_screen = str_at(f, "screen")
            .filter(|s| !s.is_empty() && screen_states.contains_key(*s))
            .map(str::to_owned);
        let sc = by_screen.or_else(|| {
            str_at(f, "state")
                .filter(|s| !s.is_empty())
                .and_then(|s| state_screen.get(s).cloned())
        });
        let status = str_at(f, "status");
        let sev = if status == Some("exception") {
            2
        } else {
            match str_at(f, "severity") {
                Some("error") => 0,
                Some("warning") => 1,
                _ => 2,
            }
        };
        if let Some(sc) = sc {
            let b = lint_by.entry(sc).or_default();
            if let Some(slot) = b.get_mut(sev) {
                *slot += 1;
            }
            if status != Some("accepted") && status != Some("exception") {
                b[3] += 1;
            }
        }
    }

    // Comments per screen.
    let mut id_screen: HashMap<String, &str> = HashMap::new();
    for m in input.maps {
        if !m.screen.is_empty() && m.screen != "_shared" {
            for e in &m.map.elements {
                id_screen.insert(norm_id(e.id.as_str()), m.screen.as_str());
            }
        }
    }
    let mut key_screens: HashMap<&str, Vec<&str>> = HashMap::new();
    for (st, key) in input.state_keys {
        let Some(sc) = state_screen.get(st) else {
            continue;
        };
        let list = key_screens.entry(key.as_str()).or_default();
        if !list.contains(&sc.as_str()) {
            list.push(sc.as_str());
        }
    }
    let comment_screens: Vec<Option<String>> = input
        .comments
        .iter()
        .map(|c| {
            let element = c.get("elementId").map_or_else(String::new, |v| match v {
                Json::String(s) => s.to_string(),
                Json::Null => String::new(),
                other => js_key(other),
            });
            if let Some(sc) = id_screen.get(&norm_id(&element)) {
                return Some((*sc).to_owned());
            }
            let key = str_at(c, "stateKey")?;
            match key_screens.get(key) {
                Some(list) if list.len() == 1 => list.first().map(|s| (*s).to_owned()),
                _ => None,
            }
        })
        .collect();

    let tree_screens = arr_at(&input.flow.tree, "screens");
    let screens: Vec<TrackerScreen> = flow
        .screens
        .iter()
        .enumerate()
        .map(|(index, s)| {
            let st = status_screens
                .get(s.id.as_str())
                .filter(|v| truthy(Some(v)));
            let list = screen_states
                .get(s.id.as_str())
                .map_or(&[][..], Vec::as_slice);
            let default_state = match &s.default {
                Some(d) if list.iter().any(|x| x == d.as_str()) => Some(d.as_str().to_owned()),
                _ => list.first().cloned(),
            };
            let mut errors = 0u64;
            let mut failed = 0u64;
            for id in list {
                if let Some(g) = golden_states.get(id.as_str()) {
                    errors += arr_at(g, "errors").len() as u64;
                    if str_at(g, "status") != Some("ok") {
                        failed += 1;
                    }
                }
            }
            let pattern = patterns_of(tree_screens.get(index));
            let evidence = st
                .and_then(|v| str_at(v, "evidence"))
                .filter(|e| EVIDENCE.contains(e))
                .map(str::to_owned);
            let issue_states = st
                .map(|v| arr_at(v, "issues"))
                .unwrap_or_default()
                .iter()
                .map(|i| {
                    let state = i.get("state");
                    if truthy(state) {
                        state.map_or_else(String::new, js_key)
                    } else {
                        "open".to_owned()
                    }
                })
                .collect();
            let lint = input.lint.map(|_| {
                let b = lint_by.get(s.id.as_str()).copied().unwrap_or_default();
                obj! { "error" => b[0], "warning" => b[1], "info" => b[2], "fresh" => b[3] }
            });
            TrackerScreen {
                id: s.id.as_str().to_owned(),
                title: match s.title.as_deref() {
                    Some(t) if !t.is_empty() => Json::from(t),
                    _ => Json::from(s.id.as_str()),
                },
                group: Json::from(s.group.as_deref().unwrap_or("")),
                pattern,
                default_state,
                golden: obj! { "failed" => failed, "errors" => errors },
                contract: contracts
                    .iter()
                    .find(|c| c.screen == s.id.as_str())
                    .map(|c| (*c).clone()),
                lint,
                evidence,
                game: or_null(st.and_then(|v| v.get("game"))),
                owner: or_null(st.and_then(|v| v.get("owner"))),
                issue_states,
            }
        })
        .collect();
    for s in &screens {
        if s.evidence.is_none() {
            warnings.push(format!(
                "screen \"{}\" has no evidence level in status.json",
                s.id
            ));
        }
    }

    let mut evidence = ObjectMap::new();
    for e in EVIDENCE {
        let n = screens
            .iter()
            .filter(|s| s.evidence.as_deref() == Some(e))
            .count();
        evidence.insert(e.into(), Json::from(n as u64));
    }
    let mut game = ObjectMap::new();
    for s in &screens {
        let k = if truthy(Some(&s.game)) {
            js_key(&s.game)
        } else {
            "none".to_owned()
        };
        let n = game.get(k.as_str()).and_then(Json::as_u64).unwrap_or(0) + 1;
        game.insert(k.into(), Json::from(n));
    }
    let mut provenance_rules = ObjectMap::new();
    let rules: Vec<&Json> = input
        .provenance
        .map(|p| {
            arr_at(p, "elements")
                .iter()
                .chain(arr_at(p, "assets").iter())
                .collect()
        })
        .unwrap_or_default();
    for p in PROVENANCE {
        let n = rules
            .iter()
            .filter(|r| str_at(r, "provenance") == Some(p))
            .count();
        provenance_rules.insert(p.into(), Json::from(n as u64));
    }
    let open = screens
        .iter()
        .map(|s| {
            s.issue_states
                .iter()
                .filter(|x| *x != "fixed" && *x != "closed")
                .count() as u64
        })
        .sum::<u64>();
    let total = screens
        .iter()
        .map(|s| s.issue_states.len() as u64)
        .sum::<u64>();
    let lint = findings.map(|list| {
        let mut c = [0u64; 3];
        let mut fresh = 0u64;
        for f in list {
            let status = str_at(f, "status");
            let sev = if status == Some("exception") {
                Some("info")
            } else if truthy(f.get("severity")) {
                str_at(f, "severity")
            } else {
                Some("info")
            };
            match sev {
                Some("error") => c[0] += 1,
                Some("warning") => c[1] += 1,
                Some("info") => c[2] += 1,
                _ => {}
            }
            if status != Some("accepted") && status != Some("exception") {
                fresh += 1;
            }
        }
        obj! { "error" => c[0], "warning" => c[1], "info" => c[2], "fresh" => fresh }
    });
    let totals = Totals {
        screens: screens.len() as u64,
        states: input.flow.states_tree.len() as u64,
        states_mapped: state_screen.len() as u64,
        ids: input.maps.iter().map(|m| m.map.elements.len() as u64).sum(),
        contracts: screens.iter().filter(|s| s.contract.is_some()).count() as u64,
        issues: obj! { "open" => open, "total" => total },
        evidence: Json::Object(evidence),
        game: Json::Object(game),
        provenance_rules: Json::Object(provenance_rules),
        lint,
    };
    Tracker {
        screens,
        comment_screens,
        totals,
        warnings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn element_families_and_latest_revisions() {
        assert_eq!(norm_id("list.item[12].label[3]"), "list.item[*].label[*]");
        assert_eq!(norm_id("a[x]"), "a[x]");
        assert_eq!(norm_id("a[1"), "a[1");
        assert_eq!(
            latest_revision(&obj! { "revision" => 3u64 }, 0),
            Some(Json::from(3u64))
        );
        assert_eq!(
            latest_revision(&Json::from("rev-12"), 0),
            Some(Json::from(12u64))
        );
        assert_eq!(
            latest_revision(&obj! { "rev" => obj! { "latest" => "x" } }, 0),
            None
        );
        assert_eq!(latest_revision(&Json::Bool(true), 0), None);
    }
}
