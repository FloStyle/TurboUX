//! A golden set (`index.json` and one geometry file per state) and the facts that the rules
//! derive from a geometry: visibility, class lists, the nearest ancestor with an element ID.
//!
//! A geometry file is read once, on first use, and kept: every rule reads the same parsed file.
//! [`Golden::preload`] reads all of them on several threads.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use turboux_core::json::{self, Json};
use turboux_core::model::capture::{GeomElement, Geometry};
use turboux_core::storage::{FolderStore, ProjectStore};
use turboux_core::validate::MAX_TOOL_FILE;

use crate::error::{LintError, LintResult};
use crate::js;
use crate::project::{absolute, read_bytes};

/// A parsed geometry with the per-element facts of the rules.
#[derive(Debug)]
pub struct GeomView {
    /// The geometry file.
    pub geom: Geometry,
    /// `visibilityMap` of the reference, by element index.
    pub visible: Vec<bool>,
    /// Class list of each element (`cls` split on white space).
    pub classes: Vec<Vec<String>>,
    /// True when an ancestor has an element ID (`ancestorIdMap` of the reference).
    pub ancestor_has_id: Vec<bool>,
}

/// The parent path of a geometry path (`a>b>c` gives `a>b`; `a` gives the empty text).
pub fn parent_path(p: &str) -> &str {
    p.rfind('>').and_then(|i| p.get(..i)).unwrap_or("")
}

/// `cls.split(/\s+/).filter(Boolean)`.
pub fn class_list(cls: &str) -> Vec<String> {
    cls.split(js::is_space)
        .filter(|c| !c.is_empty())
        .map(str::to_owned)
        .collect()
}

/// The classes that `hasClasses(e, want)` asks for: `String(want).split(/[\s.]+/)`, empty parts
/// left out.
pub fn wanted_classes(want: &str) -> Vec<String> {
    want.split(|c: char| c == '.' || js::is_space(c))
        .filter(|c| !c.is_empty())
        .map(str::to_owned)
        .collect()
}

/// True when every wanted class is in `have` (an empty list is true, as `every` is).
pub fn has_all(have: &[String], want: &[String]) -> bool {
    want.iter().all(|w| have.iter().any(|h| h == w))
}

fn opacity_of(e: &GeomElement) -> f64 {
    let v = e.style.opacity.as_deref().map_or(1.0, js::number);
    if v.is_finite() {
        v
    } else {
        1.0
    }
}

impl GeomView {
    /// Derives the facts of one geometry. Linear in the element count.
    pub fn new(geom: Geometry) -> GeomView {
        let n = geom.elements.len();
        let [dw, dh] = geom.design;
        let mut op_by_path: HashMap<&str, f64> = HashMap::with_capacity(n);
        let mut id_by_path: HashMap<&str, bool> = HashMap::with_capacity(n);
        let mut visible = Vec::with_capacity(n);
        let mut classes = Vec::with_capacity(n);
        let mut ancestor_has_id = Vec::with_capacity(n);
        for e in &geom.elements {
            let pp = parent_path(&e.path);
            let parent_op = op_by_path.get(pp).copied().unwrap_or(1.0);
            let op = parent_op * opacity_of(e);
            op_by_path.insert(&e.path, op);
            let vis = e.rect.is_some_and(|[x, y, w, h]| {
                w > 0.0
                    && h > 0.0
                    && op > 0.01
                    && e.style.visibility.as_deref() != Some("hidden")
                    && x < dw
                    && y < dh
                    && x + w > 0.0
                    && y + h > 0.0
            });
            visible.push(vis);
            let inherited = id_by_path.get(pp).copied().unwrap_or(false);
            ancestor_has_id.push(inherited);
            id_by_path.insert(&e.path, e.id.is_some() || inherited);
            classes.push(class_list(&e.cls));
        }
        drop(op_by_path);
        drop(id_by_path);
        GeomView {
            geom,
            visible,
            classes,
            ancestor_has_id,
        }
    }

    /// The elements with their index.
    pub fn elements(&self) -> impl Iterator<Item = (usize, &GeomElement)> {
        self.geom.elements.iter().enumerate()
    }

    /// True when element `i` is visible.
    pub fn is_visible(&self, i: usize) -> bool {
        self.visible.get(i).copied().unwrap_or(false)
    }

    /// The class list of element `i`.
    pub fn classes_of(&self, i: usize) -> &[String] {
        self.classes.get(i).map_or(&[], Vec::as_slice)
    }

    /// `hasClasses(e, want)` for element `i`, with `want` already split.
    pub fn has_classes(&self, i: usize, want: &[String]) -> bool {
        has_all(self.classes_of(i), want)
    }
}

/// An open golden set.
#[derive(Debug)]
pub struct Golden {
    /// The folder as given on the command line, absolute.
    pub dir: PathBuf,
    store: FolderStore,
    /// State IDs of `index.json` that have a geometry file, in index order.
    pub ids: Vec<String>,
    cache: Vec<OnceLock<Result<Arc<GeomView>, String>>>,
}

impl Golden {
    /// Opens a golden folder. Fails with `no index.json in <dir>` when the index is missing, and
    /// when the index is not valid JSON.
    pub fn open(dir: &Path) -> LintResult<Golden> {
        let abs = absolute(dir);
        let missing = || LintError::data(format!("no index.json in {}", abs.display()));
        let store = FolderStore::open(&abs).map_err(|_| missing())?;
        let bytes = read_bytes(&store, "index.json", MAX_TOOL_FILE)?.ok_or_else(missing)?;
        let index = json::parse(&bytes, MAX_TOOL_FILE, "golden/index.json")?;
        let names: HashSet<String> = store.list(None)?.into_iter().map(|e| e.name).collect();
        let mut ids = Vec::new();
        for st in js::get_arr(&index, "states").map_or(&[][..], Vec::as_slice) {
            let Some(id) = st.get("id").and_then(Json::as_str) else {
                continue;
            };
            if names.contains(&format!("{id}.geom.json")) {
                ids.push(id.to_owned());
            }
        }
        let cache = ids.iter().map(|_| OnceLock::new()).collect();
        Ok(Golden {
            dir: abs,
            store,
            ids,
            cache,
        })
    }

    /// Position of a state ID, if the set has it.
    pub fn position(&self, id: &str) -> Option<usize> {
        self.ids.iter().position(|x| x == id)
    }

    fn load(&self, i: usize) -> Result<Arc<GeomView>, String> {
        let id = self.ids.get(i).ok_or_else(|| "no such state".to_owned())?;
        let name = format!("{id}.geom.json");
        let bytes = read_bytes(&self.store, &name, MAX_TOOL_FILE)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("{name} does not exist"))?;
        let geom: Geometry =
            turboux_core::model::load_fast(&bytes).map_err(|e| format!("{name}: {e}"))?;
        Ok(Arc::new(GeomView::new(geom)))
    }

    /// The geometry of state number `i` (position in [`Golden::ids`]). Read once. Fails with the
    /// read or parse error of the file.
    pub fn geom(&self, i: usize) -> LintResult<Arc<GeomView>> {
        let cell = self
            .cache
            .get(i)
            .ok_or_else(|| LintError::data("no such state"))?;
        cell.get_or_init(|| self.load(i))
            .clone()
            .map_err(LintError::Data)
    }

    /// Reads every geometry on up to `threads` threads. Errors stay in the cache and come back
    /// from [`Golden::geom`].
    pub fn preload(&self, threads: usize) {
        let n = self.ids.len();
        let threads = threads.clamp(1, 16).min(n.max(1));
        let next = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..threads {
                scope.spawn(|| loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    if i >= n {
                        break;
                    }
                    if let Some(cell) = self.cache.get(i) {
                        cell.get_or_init(|| self.load(i));
                    }
                });
            }
        });
    }

    /// The last two parts of the folder path joined with `/` (`golden` field of the registries).
    pub fn short_name(&self) -> String {
        short_dir(&self.dir)
    }
}

/// `dir.split('\\').join('/').split('/').slice(-2).join('/')`.
pub fn short_dir(dir: &Path) -> String {
    let text = dir.display().to_string().replace('\\', "/");
    let parts: Vec<&str> = text.split('/').collect();
    let from = parts.len().saturating_sub(2);
    parts.get(from..).map(|p| p.join("/")).unwrap_or_default()
}
