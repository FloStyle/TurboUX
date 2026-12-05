//! Registered project folders and the reads that every route shares.
//!
//! A [`Project`] holds a [`FolderStore`] (the one audited path function of `turboux-core`) and
//! caches of the parsed manifest, flow, states and ID maps, each keyed by the modified time and
//! the size of its files. The owner edits these files while the service runs: a changed file is
//! read again on the next request, an unchanged one is not.

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use turboux_core::ids::ProjectId;
use turboux_core::json::{self, Json, ObjectMap};
use turboux_core::model::flow::{Flow, IdMap, IdMapFile, StatesFile};
use turboux_core::model::project::ProjectManifest;
use turboux_core::model::{Document, FileModel};
use turboux_core::storage::{EntryKind, FolderStore, ListEntry, ProjectPath, ProjectStore};
use turboux_core::validate::project::{check_flow, order_id_maps, FlowCheck, MapEntry};
use turboux_core::validate::{MAX_AUTHORED_FILE, MAX_SERVICE_FILE};
use turboux_core::CoreError;

use crate::error::{ApiError, ApiResult};

/// Modified time and size of a file: the cache key of a parsed file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stamp {
    /// Modified time.
    pub modified: Option<SystemTime>,
    /// Size in bytes.
    pub len: u64,
}

impl Stamp {
    /// The stamp of a file, or `None` when it does not exist or is not a file.
    pub fn of(path: &Path) -> Option<Stamp> {
        let meta = std::fs::metadata(path).ok()?;
        meta.is_file().then(|| Stamp {
            modified: meta.modified().ok(),
            len: meta.len(),
        })
    }

    /// Modified time in milliseconds since 1970 (0 when unknown).
    pub fn millis(&self) -> u64 {
        self.modified
            .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
    }
}

/// The parsed manifest: the tree (unknown keys kept) and the checked value.
#[derive(Debug)]
pub struct Manifest {
    /// The file as a tree.
    pub tree: Json,
    /// The checked manifest.
    pub value: ProjectManifest,
}

impl Manifest {
    /// `project.json` `states`, else `states.json`.
    pub fn states_file(&self) -> &str {
        self.value.states.as_deref().unwrap_or("states.json")
    }
    /// `project.json` `ids`, else `ids`.
    pub fn ids_dir(&self) -> &str {
        self.value.ids.as_deref().unwrap_or("ids")
    }
    /// `project.json` `provenance`, else `provenance.json`.
    pub fn provenance_file(&self) -> &str {
        self.value
            .provenance
            .as_deref()
            .unwrap_or("provenance.json")
    }
    /// `project.json` `rules`, else `rules`.
    pub fn rules_dir(&self) -> &str {
        self.value.rules.as_deref().unwrap_or("rules")
    }
    /// Stage size (`stage.designWidth` / `designHeight`, default 1920 x 1080).
    pub fn design_size(&self) -> (f64, f64) {
        let stage = self.tree.get("stage");
        let w = stage
            .and_then(|s| s.get("designWidth"))
            .and_then(Json::as_f64)
            .unwrap_or(1920.0);
        let h = stage
            .and_then(|s| s.get("designHeight"))
            .and_then(Json::as_f64)
            .unwrap_or(1080.0);
        (w, h)
    }
}

/// Flow, states and their check, read together.
#[derive(Debug)]
pub struct FlowData {
    /// `flow.json` as a tree.
    pub tree: Json,
    /// `flow.json` checked.
    pub flow: Flow,
    /// States, as trees (`states.json` list or `states` field).
    pub states_tree: Vec<Json>,
    /// States, checked.
    pub states: StatesFile,
    /// Result of the flow check.
    pub check: FlowCheck,
}

impl FlowData {
    /// Screen IDs in flow order.
    pub fn screen_ids(&self) -> Vec<&str> {
        self.flow.screens.iter().map(|s| s.id.as_str()).collect()
    }
    /// True for a screen of the flow.
    pub fn has_screen(&self, id: &str) -> bool {
        self.flow.screens.iter().any(|s| s.id.as_str() == id)
    }
    /// States of a screen, in the order of `states.json`.
    pub fn screen_states(&self, screen: &str) -> &[String] {
        self.check
            .screen_states
            .get(screen)
            .map_or(&[], Vec::as_slice)
    }
}

/// One ID map in build order.
#[derive(Debug, Clone)]
pub struct MapRow {
    /// File name in the ID map folder.
    pub file: String,
    /// Screen of the map.
    pub screen: String,
    /// Shared map (file name starts with `_`).
    pub shared: bool,
    /// The map as the `/ids` view gives it: `{ file, ...map }`.
    pub tree: Json,
    /// The map, checked.
    pub map: IdMap,
}

type Cached<T> = Mutex<Option<(Vec<Option<Stamp>>, Arc<T>)>>;

/// One registered project folder.
#[derive(Debug)]
pub struct Project {
    /// Project ID (`project.json` `id`).
    pub id: ProjectId,
    /// The folder store.
    pub store: FolderStore,
    manifest: Cached<Manifest>,
    flow: Cached<FlowData>,
    maps: Mutex<Option<(String, Arc<Vec<MapRow>>)>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Project {
    /// Opens a project folder: reads and checks `project.json`. Fails with a plain message.
    pub fn open(dir: &Path) -> Result<Project, String> {
        let store = FolderStore::open(dir).map_err(|e| e.to_string())?;
        let p = Project {
            id: ProjectId::new("placeholder").map_err(|e| e.to_string())?,
            store,
            manifest: Mutex::new(None),
            flow: Mutex::new(None),
            maps: Mutex::new(None),
        };
        let m = p.manifest().map_err(|e| e.to_string())?;
        let id = m.value.id.clone();
        Ok(Project { id, ..p })
    }

    /// The canonical project folder.
    pub fn root(&self) -> &Path {
        self.store.root()
    }

    /// A checked project-relative name.
    pub fn path(rel: &str) -> ApiResult<ProjectPath> {
        ProjectPath::new(rel).map_err(ApiError::from)
    }

    /// The absolute path of a name, checked against links out of the folder.
    pub fn resolve(&self, rel: &ProjectPath) -> ApiResult<PathBuf> {
        self.store.resolve(rel).map_err(ApiError::from)
    }

    /// The stamp of a file, or `None`.
    pub fn stamp(&self, rel: &str) -> Option<Stamp> {
        let p = ProjectPath::new(rel).ok()?;
        let abs = self.store.resolve(&p).ok()?;
        Stamp::of(&abs)
    }

    /// Reads a file (`None` when missing). A file above `limit` is a server fault.
    pub fn read_bytes(&self, rel: &str, limit: usize) -> ApiResult<Option<Vec<u8>>> {
        let p = Self::path(rel)?;
        match self.store.read(&p, limit) {
            Ok(v) => Ok(v),
            Err(CoreError::NotFound(_)) => Ok(None),
            Err(e) => Err(ApiError::from_file(e)),
        }
    }

    /// Reads a JSON file as a tree (`None` when missing). Malformed: a server fault (500).
    pub fn read_tree(&self, rel: &str, limit: usize) -> ApiResult<Option<Json>> {
        match self.read_bytes(rel, limit)? {
            None => Ok(None),
            Some(bytes) => json::parse(&bytes, limit, rel)
                .map(Some)
                .map_err(ApiError::from_file),
        }
    }

    /// A service file (4 MiB at most) as a tree.
    pub fn read_service(&self, rel: &str) -> ApiResult<Option<Json>> {
        self.read_tree(rel, MAX_SERVICE_FILE)
    }

    /// Lists a folder of the project by name (missing folder: empty).
    pub fn list(&self, rel: &str) -> ApiResult<Vec<ListEntry>> {
        let p = Self::path(rel)?;
        self.store.list(Some(&p)).map_err(ApiError::from)
    }

    /// Names of the sub-folders of a folder, sorted.
    pub fn sub_dirs(&self, rel: &str) -> Vec<String> {
        self.list(rel)
            .unwrap_or_default()
            .into_iter()
            .filter(|e| e.kind == EntryKind::Dir)
            .map(|e| e.name)
            .collect()
    }

    /// A cheap signature of files and folders: name, size and modified time of each, from
    /// `stat` and folder listings only (no file read, no link resolution: the signature only
    /// decides whether a cached answer is fresh; every read still goes through the store).
    /// `dirs` are walked to the given depth; links are skipped.
    pub fn quick_signature(&self, files: &[&str], dirs: &[(&str, u8)]) -> String {
        fn walk(abs: &std::path::Path, rel: &str, depth: u8, out: &mut String) {
            let Ok(rd) = std::fs::read_dir(abs) else {
                return;
            };
            let mut entries: Vec<(String, std::fs::DirEntry)> = rd
                .filter_map(Result::ok)
                .filter_map(|e| e.file_name().into_string().ok().map(|n| (n, e)))
                .collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            for (name, e) in entries.into_iter().take(10_000) {
                let Ok(ft) = e.file_type() else { continue };
                if ft.is_symlink() {
                    continue;
                }
                if ft.is_dir() {
                    if depth > 0 {
                        walk(&e.path(), &format!("{rel}/{name}"), depth - 1, out);
                    }
                } else if let Ok(m) = e.metadata() {
                    let st = Stamp {
                        modified: m.modified().ok(),
                        len: m.len(),
                    };
                    let _ = write!(out, "{rel}/{name}:{}:{}|", st.len, st.millis());
                }
            }
        }
        let mut out = String::with_capacity(4096);
        for rel in files {
            if ProjectPath::new(rel).is_err() {
                continue;
            }
            let st = Stamp::of(&self.root().join(rel));
            let _ = write!(out, "{rel}:{:?}|", st.map(|s| (s.len, s.millis())));
        }
        for (rel, depth) in dirs {
            if ProjectPath::new(rel).is_ok() {
                walk(&self.root().join(rel), rel, *depth, &mut out);
            }
        }
        out
    }

    /// True when the file exists.
    pub fn exists(&self, rel: &str) -> bool {
        self.stamp(rel).is_some()
    }

    fn cached<T>(
        slot: &Cached<T>,
        stamps: Vec<Option<Stamp>>,
        load: impl FnOnce() -> ApiResult<T>,
    ) -> ApiResult<Arc<T>> {
        if let Some((key, value)) = lock(slot).as_ref() {
            if *key == stamps {
                return Ok(value.clone());
            }
        }
        let value = Arc::new(load()?);
        *lock(slot) = Some((stamps, value.clone()));
        Ok(value)
    }

    /// The manifest, read again when `project.json` changed. Missing or invalid: an error.
    pub fn manifest(&self) -> ApiResult<Arc<Manifest>> {
        let stamps = vec![self.stamp("project.json")];
        Self::cached(&self.manifest, stamps, || {
            let bytes = self
                .read_bytes("project.json", MAX_AUTHORED_FILE)?
                .ok_or_else(|| ApiError::BadProjectFile("no project.json".to_owned()))?;
            let doc = Document::<ProjectManifest>::load(&bytes).map_err(ApiError::from_file)?;
            Ok(Manifest {
                tree: doc.source,
                value: doc.value,
            })
        })
    }

    /// Flow, states and the flow check. A flow error (no screens, duplicate IDs) is a server
    /// fault with the messages of the check, as in the reference.
    pub fn flow(&self) -> ApiResult<Arc<FlowData>> {
        let m = self.manifest()?;
        let states_rel = m.states_file().to_owned();
        let stamps = vec![self.stamp("flow.json"), self.stamp(&states_rel)];
        let data = Self::cached(&self.flow, stamps, || {
            let bytes = self
                .read_bytes("flow.json", Flow::MAX_BYTES)?
                .ok_or_else(|| ApiError::BadProjectFile("no flow.json".to_owned()))?;
            let doc = Document::<Flow>::load(&bytes).map_err(ApiError::from_file)?;
            let states_tree = match self.read_tree(&states_rel, StatesFile::MAX_BYTES)? {
                None => Vec::new(),
                Some(Json::Array(list)) => list,
                Some(t) => t
                    .get("states")
                    .and_then(Json::as_array)
                    .cloned()
                    .unwrap_or_default(),
            };
            let mut wrapper = ObjectMap::new();
            wrapper.insert("states".into(), Json::Array(states_tree.clone()));
            let states: StatesFile = json::from_tree(&Json::Object(wrapper), "states.json")
                .map_err(ApiError::from_file)?;
            let check = check_flow(&doc.value, &states);
            Ok(FlowData {
                tree: doc.source,
                flow: doc.value,
                states_tree,
                states,
                check,
            })
        })?;
        if !data.check.errors.is_empty() {
            return Err(ApiError::BadProjectFile(format!(
                "flow.json: {}",
                data.check.errors.join("; ")
            )));
        }
        Ok(data)
    }

    /// The ID maps in build order (the first map that claims an element wins). Read again when
    /// a file of the ID map folder or `flow.json` changed.
    pub fn id_maps(&self) -> ApiResult<Arc<Vec<MapRow>>> {
        let m = self.manifest()?;
        let dir = m.ids_dir().to_owned();
        let entries: Vec<ListEntry> = self
            .list(&dir)?
            .into_iter()
            .filter(|e| e.kind == EntryKind::File && crate::tree::ends_with_exact(&e.name, ".json"))
            .collect();
        let mut key = String::new();
        for e in &entries {
            let st = self.stamp(&format!("{dir}/{}", e.name));
            let _ = write!(key, "{}:{:?}|", e.name, st.map(|s| (s.millis(), s.len)));
        }
        let _ = write!(
            key,
            "flow:{:?}",
            self.stamp("flow.json").map(|s| s.millis())
        );
        if let Some((k, v)) = lock(&self.maps).as_ref() {
            if *k == key {
                return Ok(v.clone());
            }
        }
        let mut loaded: Vec<(String, Json, IdMapFile)> = Vec::with_capacity(entries.len());
        for e in &entries {
            let rel = format!("{dir}/{}", e.name);
            let Some(bytes) = self.read_bytes(&rel, IdMapFile::MAX_BYTES)? else {
                continue;
            };
            let doc = Document::<IdMapFile>::load(&bytes).map_err(ApiError::from_file)?;
            loaded.push((e.name.clone(), doc.source, doc.value));
        }
        // The flow can be broken while the maps are fine: the order then falls back to names.
        let flow = self.flow().ok();
        let mut rows_in: Vec<(MapEntry<'_>, Json)> = Vec::new();
        for (file, tree, value) in &loaded {
            let trees: Vec<Json> = match tree {
                Json::Array(list) => list.clone(),
                other => vec![other.clone()],
            };
            for (map, t) in value.maps().into_iter().zip(trees) {
                rows_in.push((MapEntry { file, map }, t));
            }
        }
        let mut by_ptr: HashMap<*const IdMap, Json> = HashMap::new();
        let mut entries_only = Vec::with_capacity(rows_in.len());
        for (entry, t) in rows_in {
            by_ptr.insert(std::ptr::from_ref(entry.map), t);
            entries_only.push(entry);
        }
        let ordered = order_id_maps(entries_only, flow.as_deref().map(|f| &f.flow));
        let mut rows = Vec::with_capacity(ordered.len());
        for entry in ordered {
            let source = by_ptr
                .remove(&std::ptr::from_ref(entry.map))
                .unwrap_or_default();
            let mut tree = ObjectMap::new();
            tree.insert("file".into(), Json::from(entry.file));
            if let Json::Object(m) = source {
                for (k, v) in m.into_entries() {
                    if k.as_ref() != "file" {
                        tree.insert(k, v);
                    }
                }
            }
            rows.push(MapRow {
                file: entry.file.to_owned(),
                screen: entry.screen().to_owned(),
                shared: entry.shared(),
                tree: Json::Object(tree),
                map: entry.map.clone(),
            });
        }
        let rows = Arc::new(rows);
        *lock(&self.maps) = Some((key, rows.clone()));
        Ok(rows)
    }
}

/// The registered projects, in registration order.
#[derive(Debug, Default)]
pub struct Registry {
    list: Vec<Arc<Project>>,
    by_id: HashMap<String, Arc<Project>>,
}

impl Registry {
    /// Opens every folder. Fails on an unreadable manifest or a duplicate ID.
    pub fn open(dirs: &[PathBuf]) -> Result<Registry, String> {
        let mut r = Registry::default();
        let mut seen = HashSet::new();
        for dir in dirs {
            let p = Project::open(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
            if !seen.insert(p.id.as_str().to_owned()) {
                return Err(format!("project id \"{}\" is registered twice", p.id));
            }
            let p = Arc::new(p);
            r.by_id.insert(p.id.as_str().to_owned(), p.clone());
            r.list.push(p);
        }
        Ok(r)
    }

    /// A project by ID, or 404 `Unknown live project`.
    pub fn get(&self, id: &str) -> ApiResult<Arc<Project>> {
        self.by_id
            .get(id)
            .cloned()
            .ok_or_else(|| ApiError::status(404, "Unknown live project"))
    }

    /// The projects in registration order.
    pub fn all(&self) -> &[Arc<Project>] {
        &self.list
    }
}
