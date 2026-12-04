//! The state of the live service: the project registry, the caches, presence, jobs, events,
//! identity, and the limits of the expensive routes.

use std::collections::HashMap;
use std::fmt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tokio::sync::{watch, Semaphore};
use turboux_core::json::Json;

use crate::error::{ApiError, ApiResult};
use crate::events::{Event, Hub};
use crate::identity::{HasIdentity, IdentityProvider};
use crate::jobs::{Jobs, ToolRunner};
use crate::project::{Project, Registry, Stamp};
use crate::pulse::Pulse;

/// A saved canvas project of the host store (frame positions, baseline).
#[derive(Clone, Debug, PartialEq)]
pub struct SavedProject {
    /// Revision of the saved record.
    pub revision: u64,
    /// The record data: `{ baseline, working, editor }`.
    pub data: Json,
}

/// The project store of the host, read by the canvas route (saved frame positions).
///
/// Contract: `read` returns the saved record of a project ID, or `None`; it reads a bounded
/// record and does not block for long (it runs on a blocking thread).
pub trait CanvasStore: Send + Sync + fmt::Debug {
    /// The saved record, or `None`.
    fn read(&self, project: &str) -> Result<Option<SavedProject>, String>;
}

/// Limits of concurrent work on the expensive routes.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Summaries, canvases and other heavy reads at once.
    pub heavy_reads: usize,
    /// Thumbnail encodes at once.
    pub thumbnails: usize,
    /// Uploads at once.
    pub uploads: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            heavy_reads: 8,
            thumbnails: 4,
            uploads: 4,
        }
    }
}

/// Configuration of the service.
#[derive(Debug)]
pub struct LiveConfig {
    /// Project folders.
    pub projects: Vec<PathBuf>,
    /// Identity provider of every request.
    pub identity: Arc<dyn IdentityProvider>,
    /// Runner of the tooling commands (`None`: jobs and rebuilds answer "worker not available").
    pub runner: Option<Arc<dyn ToolRunner>>,
    /// The host store of saved canvas projects.
    pub canvas_store: Option<Arc<dyn CanvasStore>>,
    /// Folder of the tooling: its `tux/runtime` scripts (when present) are the page runtime of
    /// the live page builds; else the scripts embedded in `turboux-build`.
    pub tool_root: Option<PathBuf>,
    /// Limits of concurrent work.
    pub limits: Limits,
}

/// One cached parsed file.
pub(crate) type FileCache<T> = Mutex<HashMap<String, (Stamp, Arc<T>)>>;

pub(crate) struct Inner {
    pub registry: Registry,
    pub identity: Arc<dyn IdentityProvider>,
    pub jobs: Arc<Jobs>,
    pub pulse: Pulse,
    pub hub: Arc<Hub>,
    pub canvas_store: Option<Arc<dyn CanvasStore>>,

    pub heavy: Semaphore,
    pub thumbs: Semaphore,
    pub uploads: Semaphore,
    pub index_cache: FileCache<Json>,
    pub contract_cache: FileCache<(Json, Json)>,
    pub visible_cache: FileCache<Vec<String>>,
    pub review_cache: FileCache<Json>,
    pub summary_cache: Mutex<
        HashMap<
            String,
            (
                String,
                Arc<(Json, Vec<crate::derive::canvas::SummaryScreen>)>,
            ),
        >,
    >,
    pub builds: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub audit: Mutex<()>,
    pub stop: watch::Sender<bool>,
    pub runtime: Arc<turboux_build::Runtime>,
}

/// The state of the router. Cheap to clone.
#[derive(Clone)]
pub struct LiveState(pub(crate) Arc<Inner>);

impl fmt::Debug for LiveState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LiveState")
            .field("projects", &self.0.registry.all().len())
            .finish_non_exhaustive()
    }
}

impl HasIdentity for LiveState {
    fn identity(&self) -> &Arc<dyn IdentityProvider> {
        &self.0.identity
    }
}

pub(crate) fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl LiveState {
    /// Opens every project folder. Fails with a plain message on an unreadable manifest, an ID
    /// that breaks the rule or a duplicate ID. Must run inside a Tokio runtime (jobs spawn tasks).
    pub fn new(config: LiveConfig) -> Result<LiveState, String> {
        let registry = Registry::open(&config.projects)?;
        // The page runtime of the tooling folder when it has one (a newer bundle), else the
        // scripts embedded in turboux-build.
        let runtime = config
            .tool_root
            .as_ref()
            .map(|r| r.join("tux").join("runtime"))
            .filter(|d| d.is_dir())
            .and_then(|d| turboux_build::Runtime::from_dir(d.as_path()).ok())
            .unwrap_or_else(turboux_build::Runtime::embedded);
        let hub = Arc::new(Hub::default());
        let jobs_hub = hub.clone();
        let jobs = Arc::new(Jobs::new(config.runner, move |e| {
            jobs_hub.publish(
                &e.project,
                Event {
                    name: "job",
                    data: e.data,
                },
            );
        }));
        Ok(LiveState(Arc::new(Inner {
            registry,
            identity: config.identity,
            jobs,
            pulse: Pulse::default(),
            hub,
            canvas_store: config.canvas_store,

            heavy: Semaphore::new(config.limits.heavy_reads.max(1)),
            thumbs: Semaphore::new(config.limits.thumbnails.max(1)),
            uploads: Semaphore::new(config.limits.uploads.max(1)),
            index_cache: Mutex::new(HashMap::new()),
            contract_cache: Mutex::new(HashMap::new()),
            visible_cache: Mutex::new(HashMap::new()),
            review_cache: Mutex::new(HashMap::new()),
            summary_cache: Mutex::new(HashMap::new()),
            builds: Mutex::new(HashMap::new()),
            audit: Mutex::new(()),
            stop: watch::channel(false).0,
            runtime: Arc::new(runtime),
        })))
    }

    /// A project by ID (404 `Unknown live project`).
    pub fn project(&self, id: &str) -> ApiResult<Arc<Project>> {
        self.0.registry.get(id)
    }

    /// The IDs of the registered projects.
    pub fn project_ids(&self) -> Vec<String> {
        self.0
            .registry
            .all()
            .iter()
            .map(|p| p.id.as_str().to_owned())
            .collect()
    }

    /// The identity provider.
    pub fn identity_provider(&self) -> &Arc<dyn IdentityProvider> {
        &self.0.identity
    }

    /// The job registry.
    pub fn jobs(&self) -> &Arc<Jobs> {
        &self.0.jobs
    }

    /// The pulse caches and presence.
    pub fn pulse(&self) -> &Pulse {
        &self.0.pulse
    }

    /// The event hub.
    pub fn hub(&self) -> &Arc<Hub> {
        &self.0.hub
    }

    /// True once [`LiveState::shutdown`] started.
    pub fn stopping(&self) -> bool {
        *self.0.stop.borrow()
    }

    /// A receiver that turns true when the service stops.
    pub fn stop_signal(&self) -> watch::Receiver<bool> {
        self.0.stop.subscribe()
    }

    /// Stops the service work: event streams end, running jobs are stopped and their tasks end
    /// (at most `wait`). Writes in progress finish: each one holds the project write lock until
    /// its atomic rename and its journal line are done.
    pub async fn shutdown(&self, wait: std::time::Duration) {
        let _ = self.0.stop.send(true);
        self.0.jobs.shutdown(wait).await;
    }

    /// A parsed file through a cache keyed by its stamp. `load` reads and parses the file.
    pub(crate) fn cached<T>(
        cache: &FileCache<T>,
        key: String,
        stamp: Stamp,
        load: impl FnOnce() -> ApiResult<T>,
    ) -> ApiResult<Arc<T>> {
        if let Some((st, v)) = lock(cache).get(&key) {
            if *st == stamp {
                return Ok(v.clone());
            }
        }
        let v = Arc::new(load()?);
        let mut c = lock(cache);
        if c.len() > 4096 {
            c.clear();
        }
        c.insert(key, (stamp, v.clone()));
        Ok(v)
    }

    /// Waits for a permit of a limited route; 429 when the service is busy for too long.
    pub(crate) async fn permit<'a>(
        &self,
        sem: &'a Semaphore,
        what: &str,
    ) -> ApiResult<tokio::sync::SemaphorePermit<'a>> {
        match tokio::time::timeout(std::time::Duration::from_secs(10), sem.acquire()).await {
            Ok(Ok(p)) => Ok(p),
            _ => Err(ApiError::Busy(format!(
                "Too many {what} at once: try again"
            ))),
        }
    }

    pub(crate) fn inner(&self) -> &Inner {
        &self.0
    }
}
