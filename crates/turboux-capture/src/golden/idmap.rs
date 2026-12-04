//! Element ID maps of a project (`ids/*.json`) and their resolution in a page (`id-map.mjs`).
//! The golden capture writes an optional `id` on each geometry element, so lint and freeze work
//! by element ID with no browser of their own.

use std::collections::HashMap;
use std::path::Path;

use serde_json::{json, Value};
use turboux_core::model::flow::{Flow, IdMapFile};
use turboux_core::model::Document;
use turboux_core::validate::project::{order_id_maps, MapEntry};

/// One map, in resolution order.
#[derive(Clone, Debug, PartialEq)]
pub struct LoadedMap {
    /// File name (`menu.json`).
    pub file: String,
    /// Screen (or shared map name).
    pub screen: String,
    /// Condition expression.
    pub when: String,
    /// Shared map (file name starts with `_`).
    pub shared: bool,
    /// `(id, selector, component)` of each element.
    pub elements: Vec<(String, String, Option<String>)>,
}

/// The maps of `<project>/<ids_dir>`, in the order of [`order_id_maps`] (flow `screenOrder`
/// first: defect 2 of `phase-contract.md` section 7). A missing folder gives no map. A file that does
/// not parse fails.
pub fn load_id_maps(project_dir: &Path, ids_dir: &str) -> Result<Vec<LoadedMap>, String> {
    let dir = project_dir.join(ids_dir);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut names: Vec<String> = std::fs::read_dir(&dir)
        .map_err(|e| format!("{}: {e}", dir.display()))?
        .filter_map(|e| e.ok().and_then(|e| e.file_name().into_string().ok()))
        .filter(|n| {
            std::path::Path::new(n)
                .extension()
                .is_some_and(|e| e == "json")
        })
        .collect();
    names.sort();
    let mut docs: Vec<(String, IdMapFile)> = Vec::with_capacity(names.len());
    for n in names {
        let p = dir.join(&n);
        let bytes = std::fs::read(&p).map_err(|e| format!("{}: {e}", p.display()))?;
        let doc = Document::<IdMapFile>::load(&bytes).map_err(|e| format!("ids/{n}: {e}"))?;
        docs.push((n, doc.value));
    }
    let flow = std::fs::read(project_dir.join("flow.json"))
        .ok()
        .and_then(|b| Document::<Flow>::load(&b).ok())
        .map(|d| d.value);
    let mut entries = Vec::new();
    for (file, doc) in &docs {
        for m in doc.maps() {
            entries.push(MapEntry { file, map: m });
        }
    }
    Ok(order_id_maps(entries, flow.as_ref())
        .into_iter()
        .map(|e| LoadedMap {
            file: e.file.to_owned(),
            screen: e.screen().to_owned(),
            when: e.map.when.clone().unwrap_or_else(|| "true".to_owned()),
            shared: e.shared(),
            elements: e
                .map
                .elements
                .iter()
                .map(|x| {
                    (
                        x.id.as_str().to_owned(),
                        x.selector.clone(),
                        x.component.as_ref().map(|c| c.as_str().to_owned()),
                    )
                })
                .collect(),
        })
        .collect())
}

/// The maps of a project with the folder name of its manifest (`ids`). A missing or broken
/// manifest or map gives no map: the capture must not fail on side data (reference behavior).
pub fn load_project_id_maps(project_dir: &Path) -> Vec<LoadedMap> {
    let Ok(bytes) = std::fs::read(project_dir.join("project.json")) else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_slice::<Value>(&bytes) else {
        return Vec::new();
    };
    let name = v
        .get("ids")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("ids");
    load_id_maps(project_dir, name).unwrap_or_default()
}

/// Browser expression: `{ screens, byPath: { path: { id, n } }, badSelectors }`. The path rule is
/// the one of `__tux.measure` in the harness.
pub fn id_resolver_expression(maps: &[LoadedMap], stage: &str) -> String {
    let slim: Vec<Value> = maps
        .iter()
        .map(|m| {
            json!({
                "screen": m.screen, "when": m.when, "shared": m.shared,
                "elements": m.elements.iter().map(|(id, sel, _)| json!({ "id": id, "selector": sel })).collect::<Vec<_>>(),
            })
        })
        .collect();
    format!(
        r"(function(maps, stageSel){{
  var S = document.querySelector(stageSel); if (!S) return {{ screens: [], byPath: {{}} }};
  function pathOf(el){{ var parts = []; while (el && el !== S) {{ var i = 1; for (var s = el.previousElementSibling; s; s = s.previousElementSibling) i++; parts.unshift(el.tagName.toLowerCase() + ':nth-child(' + i + ')'); el = el.parentElement; }} return el === S ? parts.join('>') : null; }}
  var screens = [], byPath = {{}}, bad = [];
  maps.forEach(function(m){{
    var on = false; try {{ on = !!(0, eval)(m.when); }} catch (e) {{ on = false; }}
    if (!on) return;
    if (!m.shared) screens.push(m.screen);
    m.elements.forEach(function(e){{
      var list; try {{ list = S.querySelectorAll(e.selector); }} catch (x) {{ bad.push(e.id); return; }}
      for (var i = 0; i < list.length; i++) {{ var p = pathOf(list[i]); if (p && !byPath[p]) byPath[p] = {{ id: e.id, n: i }}; }}
    }});
  }});
  return {{ screens: screens, byPath: byPath, badSelectors: bad }};
}})({}, {})",
        Value::Array(slim),
        Value::String(stage.to_owned())
    )
}

/// The resolved IDs of one state.
#[derive(Clone, Debug, Default)]
pub struct Resolved {
    /// Screens of the active non-shared maps.
    pub screens: Vec<String>,
    /// Element path -> (ID, index among the matches).
    pub by_path: HashMap<String, (String, u32)>,
    /// IDs whose selector threw.
    pub bad_selectors: Vec<String>,
}

/// Reads the result of [`id_resolver_expression`]. Bounded by the caller's limits on strings.
pub fn parse_resolved(v: &Value) -> Resolved {
    let strings = |k: &str| -> Vec<String> {
        v.get(k)
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .map(|x| match x {
                        Value::String(s) => s.clone(),
                        other => other.to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    let mut by_path = HashMap::new();
    if let Some(m) = v.get("byPath").and_then(Value::as_object) {
        by_path.reserve(m.len());
        for (p, hit) in m {
            if let Some(id) = hit.get("id").and_then(Value::as_str) {
                let n = hit
                    .get("n")
                    .and_then(Value::as_u64)
                    .and_then(|n| u32::try_from(n).ok())
                    .unwrap_or(0);
                by_path.insert(p.clone(), (id.to_owned(), n));
            }
        }
    }
    Resolved {
        screens: strings("screens"),
        by_path,
        bad_selectors: strings("badSelectors"),
    }
}
