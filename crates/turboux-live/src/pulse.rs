//! Presence and pulse (`server/live-pulse.js`, `live-contract.md` 9.10).
//!
//! A client polls the pulse every few seconds, so the pulse must stay cheap: the revisions of
//! the project files are kept in memory and checked against the disk (stat only) at most once
//! per second. A file is read again only when its modified time or size changed. The service
//! calls [`Pulse::touch`] after each of its own writes, so an own write shows at once.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use turboux_core::json::{self, Json};
use turboux_core::validate::{MAX_PRESENCE, PRESENCE_TTL_MS};

use crate::error::{ApiError, ApiResult};
use crate::obj;
use crate::project::{Project, Stamp};

/// Pulse kinds, in the order of the reference.
pub const KINDS: [&str; 11] = [
    "feedback",
    "provenance",
    "tracker",
    "overrides",
    "tokens",
    "components",
    "bindings",
    "decisions",
    "spec",
    "concepts",
    "intake",
];

/// Shortest time between two scans of the disk.
pub const RESCAN: Duration = Duration::from_secs(1);

/// The files of each kind, project-relative.
pub fn kind_files(p: &Project) -> ApiResult<Vec<(&'static str, String)>> {
    let m = p.manifest()?;
    let mut out = vec![
        ("feedback", "feedback/comments.json".to_owned()),
        ("provenance", m.provenance_file().to_owned()),
        ("tracker", "tracker/status.json".to_owned()),
        ("overrides", "overrides.json".to_owned()),
        ("tokens", "tokens/tokens.json".to_owned()),
        ("components", "components/components.json".to_owned()),
        ("bindings", "bindings/unreal.json".to_owned()),
        ("decisions", format!("{}/decisions.json", m.rules_dir())),
    ];
    for s in p.sub_dirs("screens") {
        out.push(("spec", format!("screens/{s}/screen.json")));
    }
    for s in p.sub_dirs("concepts") {
        for c in p.sub_dirs(&format!("concepts/{s}")) {
            out.push(("concepts", format!("concepts/{s}/{c}/concept.json")));
        }
    }
    for n in p.sub_dirs("intake") {
        out.push(("intake", format!("intake/{n}/intake.json")));
    }
    Ok(out)
}

#[derive(Debug, Clone)]
struct FileRev {
    kind: &'static str,
    stamp: Stamp,
    rev: u64,
}

#[derive(Debug, Default)]
struct Entry {
    checked: Option<Instant>,
    files: HashMap<String, FileRev>,
    scans: u64,
    reads: u64,
}

#[derive(Debug, Clone)]
struct Seen {
    screen: Option<String>,
    state: Option<String>,
    at: Instant,
    at_ms: u64,
}

/// Revision per kind and the facts of the cache (for tests of the pulse cost).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Revisions {
    /// Revision per kind, in [`KINDS`] order.
    pub by_kind: Vec<(&'static str, u64)>,
    /// Disk scans so far.
    pub scans: u64,
    /// File reads so far.
    pub reads: u64,
}

impl Revisions {
    /// Sum of the revisions.
    pub fn total(&self) -> u64 {
        self.by_kind.iter().map(|(_, r)| r).sum()
    }
    /// The revisions as a `{ kind: revision }` node.
    pub fn tree(&self) -> Json {
        let mut m = json::ObjectMap::new();
        for (k, r) in &self.by_kind {
            m.insert((*k).into(), Json::from(*r));
        }
        Json::Object(m)
    }
}

/// Pulse caches and presence of every project.
#[derive(Debug, Default)]
pub struct Pulse {
    cache: Mutex<HashMap<String, Entry>>,
    presence: Mutex<HashMap<String, HashMap<String, Seen>>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn rev_of_file(p: &Project, rel: &str) -> u64 {
    // A broken file counts as revision 0, as in the reference.
    p.read_service(rel)
        .ok()
        .flatten()
        .map_or(0, |t| json::revision_of(&t))
}

impl Pulse {
    /// The revisions of a project: from memory when the last scan is less than one second old,
    /// else after one stat scan (and a read of each changed file only).
    pub fn revisions(&self, p: &Project) -> ApiResult<Revisions> {
        let id = p.id.as_str().to_owned();
        let due = lock(&self.cache)
            .get(&id)
            .and_then(|e| e.checked)
            .is_none_or(|t| t.elapsed() >= RESCAN);
        if due {
            let files = kind_files(p)?;
            let mut stamps = Vec::with_capacity(files.len());
            for (kind, rel) in files {
                if let Some(st) = p.stamp(&rel) {
                    stamps.push((kind, rel, st));
                }
            }
            let mut fresh: HashMap<String, FileRev> = HashMap::with_capacity(stamps.len());
            let mut reads = 0;
            {
                let cache = lock(&self.cache);
                let old = cache.get(&id);
                for (_, rel, st) in &stamps {
                    if let Some(hit) = old
                        .and_then(|e| e.files.get(rel))
                        .filter(|f| f.stamp == *st)
                    {
                        fresh.insert(rel.clone(), hit.clone());
                    }
                }
            }
            for (kind, rel, st) in stamps {
                if fresh.contains_key(&rel) {
                    continue;
                }
                reads += 1;
                let rev = rev_of_file(p, &rel);
                fresh.insert(
                    rel,
                    FileRev {
                        kind,
                        stamp: st,
                        rev,
                    },
                );
            }
            let mut cache = lock(&self.cache);
            let e = cache.entry(id.clone()).or_default();
            e.files = fresh;
            e.checked = Some(Instant::now());
            e.scans += 1;
            e.reads += reads;
        }
        let cache = lock(&self.cache);
        let e = cache.get(&id);
        let by_kind = KINDS
            .iter()
            .map(|k| {
                let sum = e.map_or(0, |e| {
                    e.files
                        .values()
                        .filter(|f| f.kind == *k)
                        .map(|f| f.rev)
                        .sum()
                });
                (*k, sum)
            })
            .collect();
        Ok(Revisions {
            by_kind,
            scans: e.map_or(0, |e| e.scans),
            reads: e.map_or(0, |e| e.reads),
        })
    }

    /// After a write of this service: stores the new revision with the new stamp, so the next
    /// pulse needs no read.
    pub fn touch(&self, p: &Project, kind: &'static str, rel: &str, rev: u64) {
        let mut cache = lock(&self.cache);
        let e = cache.entry(p.id.as_str().to_owned()).or_default();
        match p.stamp(rel) {
            Some(stamp) => {
                e.files.insert(rel.to_owned(), FileRev { kind, stamp, rev });
            }
            None => {
                e.files.remove(rel);
            }
        }
    }

    /// Users on a project, by name, after the expired ones are dropped.
    pub fn presence(&self, project: &str) -> Vec<Json> {
        let mut all = lock(&self.presence);
        let Some(map) = all.get_mut(project) else {
            return Vec::new();
        };
        let ttl = Duration::from_millis(PRESENCE_TTL_MS);
        map.retain(|_, v| v.at.elapsed() <= ttl);
        let mut names: Vec<&String> = map.keys().collect();
        names.sort();
        names
            .into_iter()
            .filter_map(|n| map.get(n).map(|v| (n, v)))
            .map(|(n, v)| {
                obj! {
                    "name" => n.as_str(),
                    "screen" => v.screen.clone(),
                    "state" => v.state.clone(),
                    "seen" => turboux_core::validate::iso_from_millis(v.at_ms),
                }
            })
            .collect()
    }

    /// Sets the presence of a user (checked name, screen and state). 429 above 200 users.
    pub fn set_presence(
        &self,
        project: &str,
        name: String,
        screen: Option<String>,
        state: Option<String>,
    ) -> ApiResult<Vec<Json>> {
        let now_ms = now_millis();
        {
            let mut all = lock(&self.presence);
            let map = all.entry(project.to_owned()).or_default();
            let ttl = Duration::from_millis(PRESENCE_TTL_MS);
            map.retain(|_, v| v.at.elapsed() <= ttl);
            if !map.contains_key(&name) && map.len() >= MAX_PRESENCE {
                return Err(ApiError::status(429, "Presence limit reached"));
            }
            map.insert(
                name,
                Seen {
                    screen,
                    state,
                    at: Instant::now(),
                    at_ms: now_ms,
                },
            );
        }
        Ok(self.presence(project))
    }
}

/// Milliseconds since 1970.
pub fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}
