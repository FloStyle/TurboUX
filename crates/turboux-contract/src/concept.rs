//! Concept intake (`concept.mjs` of the reference): map the layers of an artist or design tool
//! concept (a scene document) to the measured elements of its screen, list the deltas, and
//! turn the changed pairs into proposed override records.

use std::collections::HashMap;

use turboux_core::json::{Json, JsonStyle};
use turboux_core::model::capture::Geometry;
use turboux_core::model::records::OverrideTarget;
use turboux_core::storage::{Change as StoreChange, ProjectPath, ProjectStore, UpdateRequest};
use turboux_core::validate::overrides::record_id;
use turboux_core::validate::MAX_SERVICE_FILE;

use crate::js::{num, round2};
use crate::jsonv::{self, int, s, truthy, Obj};
use crate::project::{visibility, Project};
use crate::scene::{contract_instances, instance_id};
use crate::{Error, Result};

/// Intersection over union of two rectangles.
pub fn iou(a: &[f64; 4], b: &[f64; 4]) -> f64 {
    let x = a[0].max(b[0]);
    let y = a[1].max(b[1]);
    let w = (a[0] + a[2]).min(b[0] + b[2]) - x;
    let h = (a[1] + a[3]).min(b[1] + b[3]) - y;
    if w <= 0.0 || h <= 0.0 || w.is_nan() || h.is_nan() {
        return 0.0;
    }
    let i = w * h;
    i / (a[2] * a[3] + b[2] * b[3] - i)
}

fn safe(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

/// A loaded concept.
#[derive(Debug, Clone)]
pub struct Concept {
    /// Project-relative folder.
    pub dir: String,
    /// `concept.json`.
    pub concept: Json,
    /// The layer file, when the concept has one.
    pub layers: Option<Json>,
}

/// Reads `concepts/<screen>/<id>/concept.json` and its layer file (`loadConcept`).
pub fn load_concept(project: &Project, screen: &str, id: &str) -> Result<Concept> {
    if !safe(screen) || !safe(id) {
        return Err(Error::fail(
            "screen and concept IDs are letters, digits, . _ -",
        ));
    }
    let dir = format!("concepts/{screen}/{id}");
    let abs = |f: &str| {
        project
            .dir
            .join(format!("{dir}/{f}").replace('/', std::path::MAIN_SEPARATOR_STR))
            .display()
            .to_string()
    };
    let concept = project
        .read_json(&format!("{dir}/concept.json"), MAX_SERVICE_FILE)?
        .ok_or_else(|| Error::fail(format!("no concept {}", abs("concept.json"))))?;
    let mut layers = None;
    if let Some(l) = concept.get("layers").filter(|v| truthy(Some(v))) {
        let name = jsonv::js_string(Some(l));
        let ok = name.strip_suffix(".json").is_some_and(safe);
        if !ok {
            return Err(Error::fail(
                "concept.layers must be a file name in the concept folder",
            ));
        }
        layers = Some(
            project
                .read_json(&format!("{dir}/{name}"), 4 * MAX_SERVICE_FILE)?
                .ok_or_else(|| Error::fail(format!("layer file not found: {}", abs(&name))))?,
        );
    }
    Ok(Concept {
        dir,
        concept,
        layers,
    })
}

/// One element of the screen.
#[derive(Debug, Clone)]
pub struct ScreenElement {
    /// Node ID.
    pub nid: String,
    /// Element ID.
    pub id: String,
    /// Instance.
    pub n: usize,
    /// Rectangle.
    pub rect: [f64; 4],
    /// Path, from a golden geometry.
    pub path: Option<String>,
}

/// Visible element instances of a geometry (`goldenInstances`).
pub fn golden_instances(geom: &Geometry) -> Vec<ScreenElement> {
    let vis = visibility(geom);
    let mut out = Vec::new();
    for (i, e) in geom.elements.iter().enumerate() {
        let (Some(id), Some(rect)) = (&e.id, e.rect) else {
            continue;
        };
        if !vis.get(i).copied().unwrap_or(false) {
            continue;
        }
        let n = e.idn.unwrap_or(0) as usize;
        out.push(ScreenElement {
            nid: instance_id(id.as_str(), n, id.as_str().contains("[*]")),
            id: id.to_string(),
            n,
            rect,
            path: Some(e.path.clone()),
        });
    }
    out
}

/// The elements of the screen in a state: from a geometry when given, else the contract.
pub fn screen_elements(
    contract: Option<&Json>,
    geom: Option<&Geometry>,
    state: &str,
) -> Vec<ScreenElement> {
    if let Some(g) = geom {
        return golden_instances(g);
    }
    contract
        .map(|c| {
            contract_instances(c, state)
                .into_iter()
                .map(|x| ScreenElement {
                    nid: x.nid,
                    id: x.id,
                    n: x.n,
                    rect: x.rect,
                    path: None,
                })
                .collect()
        })
        .unwrap_or_default()
}

fn box_rect(b: Option<&Json>) -> [f64; 4] {
    let g = |k: &str| {
        b.and_then(|x| x.get(k))
            .and_then(Json::as_f64)
            .unwrap_or(f64::NAN)
    };
    [g("x"), g("y"), g("width"), g("height")]
}

fn rect_json(r: &[f64; 4]) -> Json {
    Json::Array(r.iter().map(|v| jsonv::num(*v)).collect())
}

/// The result of [`diff_concept`] as JSON parts: `matched`, `layersOnly`, `elementsOnly`.
#[derive(Debug, Clone)]
pub struct ConceptDiff {
    /// Matched pairs.
    pub matched: Vec<Json>,
    /// Layers with no element.
    pub layers_only: Vec<Json>,
    /// Elements with no layer.
    pub elements_only: Vec<Json>,
}

/// Maps layers to elements (`diffConcept`): by node ID first, then greedily by overlap
/// (IoU at least `min_iou`). A pair is changed when a delta is above 0.5 px.
pub fn diff_concept(layers: &[Json], elements: &[ScreenElement], min_iou: f64) -> ConceptDiff {
    const TOLERANCE: f64 = 0.5;
    let mut matched = Vec::new();
    let mut free_l = vec![true; layers.len()];
    let mut free_e = vec![true; elements.len()];
    let by_nid: HashMap<&str, usize> = elements
        .iter()
        .enumerate()
        .map(|(i, e)| (e.nid.as_str(), i))
        .collect();
    let mut pair = |li: usize, ei: usize, by: &str, free_l: &mut [bool], free_e: &mut [bool]| {
        let (Some(l), Some(e)) = (layers.get(li), elements.get(ei)) else {
            return;
        };
        let lr = box_rect(l.get("box"));
        let delta: Vec<f64> = lr
            .iter()
            .zip(e.rect.iter())
            .map(|(v, r)| round2(v - r))
            .collect();
        let changed = delta.iter().any(|d| d.abs() > TOLERANCE);
        matched.push(
            Obj::new()
                .set(
                    "layer",
                    Obj::new()
                        .set("id", l.get("id").cloned().unwrap_or(Json::Null))
                        .set("name", l.get("name").cloned().unwrap_or(Json::Null))
                        .set("box", l.get("box").cloned().unwrap_or(Json::Null)),
                )
                .set(
                    "element",
                    Obj::new()
                        .set("id", s(&e.id))
                        .set("nid", s(&e.nid))
                        .set("n", int(e.n))
                        .set("rect", rect_json(&e.rect))
                        .set("path", jsonv::opt_s(e.path.as_deref())),
                )
                .set("by", s(by))
                .set("iou", jsonv::num(round2(iou(&lr, &e.rect))))
                .set(
                    "delta",
                    Json::Array(delta.iter().map(|d| jsonv::num(*d)).collect()),
                )
                .set("changed", Json::Bool(changed))
                .build(),
        );
        if let Some(x) = free_l.get_mut(li) {
            *x = false;
        }
        if let Some(x) = free_e.get_mut(ei) {
            *x = false;
        }
    };
    for (li, l) in layers.iter().enumerate() {
        let id = jsonv::js_string(l.get("id"));
        if let Some(&ei) = by_nid.get(id.as_str()) {
            if free_e.get(ei).copied().unwrap_or(false) {
                pair(li, ei, "id", &mut free_l, &mut free_e);
            }
        }
    }
    let mut cands: Vec<(f64, usize, usize)> = Vec::new();
    for (li, l) in layers.iter().enumerate() {
        if !free_l.get(li).copied().unwrap_or(false) {
            continue;
        }
        let lr = box_rect(l.get("box"));
        for (ei, e) in elements.iter().enumerate() {
            if !free_e.get(ei).copied().unwrap_or(false) {
                continue;
            }
            let sc = iou(&lr, &e.rect);
            if sc >= min_iou {
                cands.push((sc, li, ei));
            }
        }
    }
    cands.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    for (_, li, ei) in cands {
        if free_l.get(li).copied().unwrap_or(false) && free_e.get(ei).copied().unwrap_or(false) {
            pair(li, ei, "overlap", &mut free_l, &mut free_e);
        }
    }
    let layers_only = layers
        .iter()
        .enumerate()
        .filter(|(i, _)| free_l.get(*i).copied().unwrap_or(false))
        .map(|(_, l)| {
            Obj::new()
                .set("id", l.get("id").cloned().unwrap_or(Json::Null))
                .set("name", l.get("name").cloned().unwrap_or(Json::Null))
                .set("box", l.get("box").cloned().unwrap_or(Json::Null))
                .build()
        })
        .collect();
    let elements_only = elements
        .iter()
        .enumerate()
        .filter(|(i, _)| free_e.get(*i).copied().unwrap_or(false))
        .map(|(_, e)| {
            Obj::new()
                .set("id", s(&e.id))
                .set("nid", s(&e.nid))
                .set("rect", rect_json(&e.rect))
                .build()
        })
        .collect();
    ConceptDiff {
        matched,
        layers_only,
        elements_only,
    }
}

/// Inputs of [`propose_records`].
pub struct ProposeInput<'a> {
    /// Screen.
    pub screen: &'a str,
    /// State.
    pub state: &'a str,
    /// State key.
    pub state_key: Option<&'a str>,
    /// Concept ID.
    pub concept_id: &'a str,
    /// Author.
    pub author: &'a str,
    /// Stage selector.
    pub stage: &'a str,
    /// Date (ISO).
    pub date: &'a str,
}

/// Override records with status `proposed` for the changed pairs (`proposeRecords`); a
/// repeated element ID needs a path. Returns the records and the skipped pairs.
pub fn propose_records(
    diff: &ConceptDiff,
    p: &ProposeInput<'_>,
) -> (Vec<Json>, Vec<(String, String)>) {
    let mut records = Vec::new();
    let mut skipped = Vec::new();
    for m in &diff.matched {
        if !truthy(m.get("changed")) {
            continue;
        }
        let el = m.get("element");
        let id = jsonv::js_string(el.and_then(|e| e.get("id")));
        let repeated = id.contains("[*]");
        let mut target = Obj::new().set("id", s(&id));
        let mut typed = OverrideTarget {
            id: turboux_core::ids::ElementId::new(&id).ok(),
            index: None,
            path: None,
        };
        if repeated {
            let path = el.and_then(|e| e.get("path")).filter(|v| truthy(Some(v)));
            let Some(path) = path else {
                skipped.push((
                    jsonv::js_string(el.and_then(|e| e.get("nid"))),
                    "repeated element ID with no path (give --golden)".to_owned(),
                ));
                continue;
            };
            let full = format!("{} > {}", p.stage, jsonv::js_string(Some(path)));
            target.put("path", s(&full));
            typed.path = Some(full);
        }
        let d: Vec<f64> = m
            .get("delta")
            .and_then(Json::as_array)
            .map(|a| a.iter().map(|x| x.as_f64().unwrap_or(f64::NAN)).collect())
            .unwrap_or_default();
        let g = |i: usize| d.get(i).copied().unwrap_or(f64::NAN);
        let layer = m.get("layer");
        let lbox = |k: &str| {
            layer
                .and_then(|l| l.get("box"))
                .and_then(|b| b.get(k))
                .and_then(Json::as_f64)
                .unwrap_or(f64::NAN)
        };
        let mut css = Obj::new();
        if g(0).abs() > 0.5 || g(1).abs() > 0.5 {
            css.put("translate", s(&format!("{}px {}px", num(g(0)), num(g(1)))));
        }
        if g(2).abs() > 0.5 {
            css.put("width", s(&format!("{}px", num(round2(lbox("width"))))));
        }
        if g(3).abs() > 0.5 {
            css.put("height", s(&format!("{}px", num(round2(lbox("height"))))));
        }
        let lname = layer
            .and_then(|l| l.get("name"))
            .filter(|v| truthy(Some(v)))
            .or_else(|| layer.and_then(|l| l.get("id")));
        records.push(
            Obj::new()
                .set("id", s(record_id(&typed, Some(p.state)).as_str()))
                .set("op", s("set"))
                .set("target", target)
                .set("screen", s(p.screen))
                .set("state", s(p.state))
                .set("stateKey", jsonv::opt_s(p.state_key))
                .set("css", css)
                .set(
                    "note",
                    s(&format!(
                        "concept {}: layer \"{}\" ({}, IoU {})",
                        p.concept_id,
                        jsonv::js_string(lname),
                        jsonv::js_string(m.get("by")),
                        jsonv::js_string(m.get("iou"))
                    )),
                )
                .set("author", s(p.author))
                .set("date", s(p.date))
                .set("status", s("proposed"))
                .set(
                    "source",
                    Obj::new().set("concept", s(p.concept_id)).set(
                        "layer",
                        layer
                            .and_then(|l| l.get("id"))
                            .cloned()
                            .unwrap_or(Json::Null),
                    ),
                )
                .build(),
        );
    }
    (records, skipped)
}

/// Upserts records into `overrides.json` (revision + 1, journal line) (`writeProposals`).
/// Returns the new revision.
pub fn write_proposals(project: &Project, records: &[Json], summary: &str) -> Result<u64> {
    let path = ProjectPath::new("overrides.json")?;
    let ids: Vec<String> = records
        .iter()
        .map(|r| jsonv::js_string(r.get("id")))
        .collect();
    let mut problem: Option<String> = None;
    let out = project.store.update(
        &path,
        &UpdateRequest {
            expected: None,
            actor: "tux concept",
            op: "overrides.propose",
            style: JsonStyle::TOOL,
            max_bytes: MAX_SERVICE_FILE,
        },
        &mut |cur| {
            let doc = cur.unwrap_or_else(|| {
                Obj::new()
                    .set("version", Json::from(1u64))
                    .set("revision", Json::from(0u64))
                    .set("records", Json::Array(Vec::new()))
                    .build()
            });
            let Some(list) = doc.get("records").and_then(Json::as_array) else {
                problem = Some("overrides.json has no records list".to_owned());
                return Err(turboux_core::CoreError::invalid(
                    "overrides.json",
                    "no records list",
                ));
            };
            let mut kept: Vec<Json> = list
                .iter()
                .filter(|r| !ids.contains(&jsonv::js_string(r.get("id"))))
                .cloned()
                .collect();
            kept.extend(records.iter().cloned());
            let version = doc
                .get("version")
                .filter(|v| truthy(Some(v)))
                .cloned()
                .unwrap_or_else(|| Json::from(1u64));
            let next = Obj::new()
                .set("version", version)
                .set("revision", Json::from(0u64))
                .set("records", Json::Array(kept))
                .build();
            Ok(StoreChange::doc(next, summary.to_owned()))
        },
    );
    match out {
        Ok(o) => Ok(o.revision.get()),
        Err(e) => Err(problem.map_or_else(|| Error::Core(e), Error::fail)),
    }
}

/// Reads a JSON file of a golden folder named by the command line, or `None`.
pub fn read_geometry(path: &std::path::Path) -> Result<Option<Geometry>> {
    if !path.is_file() {
        return Ok(None);
    }
    let v = crate::freeze::read_outside(path, turboux_core::validate::MAX_TOOL_FILE)?;
    Ok(Some(turboux_core::json::from_tree(&v, "geometry")?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlap() {
        assert_eq!(iou(&[0.0, 0.0, 10.0, 10.0], &[0.0, 0.0, 10.0, 10.0]), 1.0);
        assert_eq!(iou(&[0.0, 0.0, 10.0, 10.0], &[20.0, 0.0, 10.0, 10.0]), 0.0);
        assert_eq!(iou(&[0.0, 0.0, f64::NAN, 10.0], &[0.0, 0.0, 1.0, 1.0]), 0.0);
    }

    #[test]
    fn ids_must_be_safe() {
        assert!(!safe("../x"));
        assert!(!safe(""));
        assert!(safe("a.b-c_1"));
    }
}
