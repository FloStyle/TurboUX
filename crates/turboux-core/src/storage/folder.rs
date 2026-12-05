//! [`FolderStore`]: a project folder on disk.

use std::collections::HashMap;
use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use super::path::{resolve_under, ProjectPath};
use super::{Change, EntryKind, ListEntry, ProjectStore, UpdateRequest, WriteOutcome};
use crate::error::{CoreError, CoreResult};
use crate::ids::Revision;
use crate::json::{self, Json, JsonStyle};
use crate::model::service::JournalEntry;
use crate::validate::now_iso;

use super::files::JOURNAL;
/// Lock file of the writers of one project, shared with other processes.
pub const LOCK_FILE: &str = ".turboux/write.lock";
/// Attempts of a rename that Windows refuses for a short time (antivirus, an editor).
const RENAME_ATTEMPTS: u32 = 7;

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// One lock per canonical project folder, shared by every store of this process.
fn project_lock(root: &Path) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    guard.entry(root.to_path_buf()).or_default().clone()
}

/// A project folder on disk.
///
/// Thread safe. Writes of one folder are serialized by a process lock (one per canonical
/// folder) and by an OS file lock on `.turboux/write.lock`, which other processes (the
/// command line tools) can take too.
#[derive(Debug, Clone)]
pub struct FolderStore {
    root: PathBuf,
    lock: Arc<Mutex<()>>,
}

impl FolderStore {
    /// Opens an existing project folder. Fails when it does not exist or is not a folder.
    pub fn open(root: impl AsRef<Path>) -> CoreResult<Self> {
        let root = root.as_ref();
        let canonical = fs::canonicalize(root).map_err(|e| CoreError::io("open", root, e))?;
        if !canonical.is_dir() {
            return Err(CoreError::NotFound(format!(
                "{} is not a folder",
                root.display()
            )));
        }
        Ok(FolderStore {
            lock: project_lock(&canonical),
            root: canonical,
        })
    }

    /// The canonical project folder.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The absolute path of a name, checked by [`resolve_under`].
    pub fn resolve(&self, rel: &ProjectPath) -> CoreResult<PathBuf> {
        resolve_under(&self.root, rel)
    }

    /// Takes the write lock of the project: the process lock, then the file lock.
    fn write_lock(&self) -> CoreResult<WriteLock<'_>> {
        let guard = self
            .lock
            .lock()
            .map_err(|_| CoreError::Lock("process lock poisoned".to_owned()))?;
        let lock_rel = ProjectPath::new(LOCK_FILE)?;
        let lock_path = self.resolve(&lock_rel)?;
        if let Some(parent) = lock_path.parent() {
            fs::create_dir_all(parent).map_err(|e| CoreError::io("create folder", parent, e))?;
        }
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|e| CoreError::io("open lock", &lock_path, e))?;
        file.lock()
            .map_err(|e| CoreError::io("lock", &lock_path, e))?;
        Ok(WriteLock {
            _guard: guard,
            file,
        })
    }

    fn read_path(path: &Path, limit: usize) -> CoreResult<Option<Vec<u8>>> {
        let file = match fs::File::open(path) {
            Ok(f) => f,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(CoreError::io("read", path, e)),
        };
        let meta = file
            .metadata()
            .map_err(|e| CoreError::io("read", path, e))?;
        if !meta.is_file() {
            return Err(CoreError::NotFound(format!(
                "{} is not a file",
                path.display()
            )));
        }
        let too_large = || CoreError::TooLarge {
            what: path
                .file_name()
                .map_or_else(String::new, |n| n.to_string_lossy().into_owned()),
            limit: limit as u64,
            unit: "bytes",
        };
        if meta.len() > limit as u64 {
            return Err(too_large());
        }
        // The size can change between the stat and the read: read at most limit + 1 bytes.
        let mut bytes = Vec::with_capacity(usize::try_from(meta.len()).unwrap_or(0).min(limit));
        file.take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| CoreError::io("read", path, e))?;
        if bytes.len() > limit {
            return Err(too_large());
        }
        Ok(Some(bytes))
    }

    /// Renames a file that the caller staged inside the project folder onto a checked name.
    fn move_staged(&self, staged: &Path, target: &ProjectPath) -> CoreResult<()> {
        let source = fs::canonicalize(staged).map_err(|e| CoreError::io("resolve", staged, e))?;
        let meta =
            fs::symlink_metadata(&source).map_err(|e| CoreError::io("inspect", &source, e))?;
        if !source.starts_with(&self.root) || !meta.is_file() {
            return Err(CoreError::PathRefused(
                "a staged file must be a file inside the project folder".to_owned(),
            ));
        }
        let dest = self.resolve(target)?;
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| CoreError::io("create folder", parent, e))?;
        }
        let mut attempt = 0;
        loop {
            match fs::rename(&source, &dest) {
                Ok(()) => return Ok(()),
                Err(e) if attempt + 1 < RENAME_ATTEMPTS && transient(&e) => {
                    attempt += 1;
                    std::thread::sleep(Duration::from_millis(25 * u64::from(attempt)));
                }
                Err(e) => return Err(CoreError::io("rename", &dest, e)),
            }
        }
    }

    fn append_journal_locked(&self, actor: &str, op: &str, summary: &str) -> CoreResult<()> {
        let entry = JournalEntry {
            date: now_iso(),
            actor: actor.to_owned(),
            op: op.to_owned(),
            summary: summary.to_owned(),
            extra: json::OrderedMap::new(),
        };
        let mut line = json::to_text(&entry, JsonStyle::JOURNAL)?;
        line.push('\n');
        let path = self.resolve(&ProjectPath::new(JOURNAL)?)?;
        let mut file = fs::OpenOptions::new()
            .append(true)
            .create(true)
            .open(&path)
            .map_err(|e| CoreError::io("append", &path, e))?;
        file.write_all(line.as_bytes())
            .map_err(|e| CoreError::io("append", &path, e))?;
        file.sync_data()
            .map_err(|e| CoreError::io("append", &path, e))
    }
}

struct WriteLock<'a> {
    _guard: MutexGuard<'a, ()>,
    file: fs::File,
}

impl Drop for WriteLock<'_> {
    fn drop(&mut self) {
        // An unlock error leaves the OS to release the lock when the handle closes.
        let _ = self.file.unlock();
    }
}

/// True for a rename error that Windows gives while another process holds the target open.
fn transient(e: &std::io::Error) -> bool {
    matches!(
        e.kind(),
        ErrorKind::PermissionDenied | ErrorKind::ResourceBusy
    ) || matches!(e.raw_os_error(), Some(5 | 32 | 33))
}

/// Writes `bytes` to `path` atomically: a temporary file in the same folder, flush to disk,
/// then rename over the target, with the Windows retry of the reference. `before_rename` runs
/// between the flush and the rename (tests use it to simulate a crash). On any error the
/// temporary file is removed and the target is unchanged.
pub(crate) fn write_atomic_with(
    path: &Path,
    bytes: &[u8],
    before_rename: &dyn Fn(&Path) -> std::io::Result<()>,
) -> CoreResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| CoreError::PathRefused("no parent folder".to_owned()))?;
    fs::create_dir_all(parent).map_err(|e| CoreError::io("create folder", parent, e))?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp = parent.join(format!("{name}.tmp-{}-{n}", std::process::id()));
    let result = (|| -> CoreResult<()> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|e| CoreError::io("create", &temp, e))?;
        file.write_all(bytes)
            .map_err(|e| CoreError::io("write", &temp, e))?;
        file.sync_all()
            .map_err(|e| CoreError::io("flush", &temp, e))?;
        drop(file);
        before_rename(&temp).map_err(|e| CoreError::io("write", &temp, e))?;
        let mut attempt = 0;
        loop {
            match fs::rename(&temp, path) {
                Ok(()) => return Ok(()),
                Err(e) if attempt + 1 < RENAME_ATTEMPTS && transient(&e) => {
                    attempt += 1;
                    std::thread::sleep(Duration::from_millis(25 * u64::from(attempt)));
                }
                Err(e) => return Err(CoreError::io("rename", path, e)),
            }
        }
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[allow(clippy::unnecessary_wraps)] // The hook type of write_atomic_with returns a result.
fn no_hook(_: &Path) -> std::io::Result<()> {
    Ok(())
}

impl ProjectStore for FolderStore {
    fn read(&self, file: &ProjectPath, limit: usize) -> CoreResult<Option<Vec<u8>>> {
        let path = self.resolve(file)?;
        Self::read_path(&path, limit)
    }

    fn list(&self, dir: Option<&ProjectPath>) -> CoreResult<Vec<ListEntry>> {
        let path = match dir {
            Some(d) => self.resolve(d)?,
            None => self.root.clone(),
        };
        let entries = match fs::read_dir(&path) {
            Ok(e) => e,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(CoreError::io("list", &path, e)),
        };
        let mut out = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|e| CoreError::io("list", &path, e))?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if super::path::segment_problem(&name).is_some() || name.contains(".tmp-") {
                continue;
            }
            let Ok(ft) = entry.file_type() else { continue };
            let kind = if ft.is_symlink() {
                continue;
            } else if ft.is_dir() {
                EntryKind::Dir
            } else if ft.is_file() {
                EntryKind::File
            } else {
                continue;
            };
            let len = if kind == EntryKind::File {
                entry.metadata().map_or(0, |m| m.len())
            } else {
                0
            };
            out.push(ListEntry { name, kind, len });
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    fn update(
        &self,
        file: &ProjectPath,
        request: &UpdateRequest<'_>,
        change: &mut dyn FnMut(Option<Json>) -> CoreResult<Change>,
    ) -> CoreResult<WriteOutcome> {
        let _lock = self.write_lock()?;
        let path = self.resolve(file)?;
        let current = match Self::read_path(&path, request.max_bytes)? {
            None => None,
            Some(bytes) => Some(json::parse(&bytes, request.max_bytes, file.as_str())?),
        };
        let current_rev = Revision::new(current.as_ref().map_or(0, json::revision_of))?;
        if let Some(expected) = request.expected {
            if expected != current_rev {
                return Err(CoreError::Conflict {
                    current: current_rev.get(),
                    expected: expected.get(),
                });
            }
        }
        let next = current_rev.next()?;
        let Change {
            mut doc,
            summary,
            blobs,
            remove,
            moves,
        } = change(current)?;
        json::with_revision(&mut doc, next.get());
        let text = json::to_string(&doc, request.style);
        if text.len() > request.max_bytes {
            return Err(CoreError::TooLarge {
                what: format!("{file} after the change"),
                limit: request.max_bytes as u64,
                unit: "bytes",
            });
        }
        for (blob, bytes) in &blobs {
            let p = self.resolve(blob)?;
            write_atomic_with(&p, bytes, &no_hook)?;
        }
        for (staged, target) in &moves {
            self.move_staged(staged, target)?;
        }
        for gone in &remove {
            let p = self.resolve(gone)?;
            match fs::remove_file(&p) {
                Ok(()) => {}
                Err(e) if e.kind() == ErrorKind::NotFound => {}
                Err(e) => return Err(CoreError::io("remove", &p, e)),
            }
        }
        write_atomic_with(&path, text.as_bytes(), &no_hook)?;
        self.append_journal_locked(request.actor, request.op, &summary)?;
        Ok(WriteOutcome {
            revision: next,
            summary,
        })
    }

    fn append_journal(&self, actor: &str, op: &str, summary: &str) -> CoreResult<()> {
        let _lock = self.write_lock()?;
        self.append_journal_locked(actor, op, summary)
    }

    fn write_blob(&self, file: &ProjectPath, bytes: &[u8], limit: usize) -> CoreResult<()> {
        if bytes.len() > limit {
            return Err(CoreError::TooLarge {
                what: file.to_string(),
                limit: limit as u64,
                unit: "bytes",
            });
        }
        let _lock = self.write_lock()?;
        let path = self.resolve(file)?;
        write_atomic_with(&path, bytes, &no_hook)
    }

    fn remove(&self, file: &ProjectPath) -> CoreResult<()> {
        let _lock = self.write_lock()?;
        let path = self.resolve(file)?;
        match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(CoreError::io("remove", &path, e)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("turboux-core-{tag}-{}-{n}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn crash_between_temp_file_and_rename_keeps_the_old_file() {
        let dir = temp_dir("crash");
        let file = dir.join("overrides.json");
        fs::write(&file, b"old").unwrap();
        let crash =
            |_: &Path| -> std::io::Result<()> { Err(std::io::Error::other("simulated crash")) };
        assert!(write_atomic_with(&file, b"new", &crash).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"old");
        let left: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left.len(), 1, "the temporary file is removed: {left:?}");
        write_atomic_with(&file, b"new", &no_hook).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"new");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_temporary_file_left_by_a_real_crash_is_ignored() {
        let dir = temp_dir("leftover");
        fs::write(dir.join("tracker.json.tmp-1-2"), b"half").unwrap();
        fs::write(dir.join("tracker.json"), b"{}").unwrap();
        let store = FolderStore::open(&dir).unwrap();
        let names: Vec<String> = store
            .list(None)
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(names, vec!["tracker.json".to_owned()]);
        drop(store);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_staged_file_moves_only_from_inside_the_project() {
        let dir = temp_dir("staged");
        let outside = temp_dir("outside");
        let store = FolderStore::open(&dir).unwrap();
        fs::create_dir_all(dir.join(".turboux/uploads")).unwrap();
        let staged = dir.join(".turboux/uploads/u1");
        fs::write(&staged, b"bytes").unwrap();
        let target = ProjectPath::new("intake/a/page.html").unwrap();
        let doc = ProjectPath::new("intake/a/intake.json").unwrap();
        let request = UpdateRequest {
            expected: None,
            actor: "t",
            op: "intake.upload",
            style: JsonStyle::SERVICE,
            max_bytes: 1 << 20,
        };
        let mut change = |_: Option<Json>| {
            let mut c = Change::doc(Json::Object(json::OrderedMap::new()), "s");
            c.moves.push((staged.clone(), target.clone()));
            Ok(c)
        };
        store.update(&doc, &request, &mut change).unwrap();
        assert_eq!(fs::read(dir.join("intake/a/page.html")).unwrap(), b"bytes");
        assert!(!staged.exists());
        let foreign = outside.join("x");
        fs::write(&foreign, b"no").unwrap();
        let mut change = |_: Option<Json>| {
            let mut c = Change::doc(Json::Object(json::OrderedMap::new()), "s");
            c.moves.push((foreign.clone(), target.clone()));
            Ok(c)
        };
        assert!(matches!(
            store.update(&doc, &request, &mut change),
            Err(CoreError::PathRefused(_))
        ));
        assert!(foreign.exists());
        drop(store);
        fs::remove_dir_all(dir).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }
}
