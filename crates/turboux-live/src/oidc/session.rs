//! Server-side sessions and pending sign-ins, behind the [`SessionStore`] trait.
//!
//! The browser holds only a random session ID (256 bits from the OS). The store keys a
//! session by the SHA-256 of that ID ([`SessionKey`]), so a copy of the store (a backup, a
//! file read by another account) gives no usable cookie. The refresh token stays in the
//! store and never goes to the browser.
//!
//! Implementations:
//! - [`MemoryStore`]: bounded, with expiry; a restart ends every session.
//! - [`FileStore`]: the memory store plus one file per session under
//!   `<data root>/sessions/`, written through the audited storage of `turboux-core`, so a
//!   restart keeps the sessions.
//!
//! Several replicas need a shared store (a database or a cache service). The trait is async
//! for that reason, and it also holds the pending sign-ins and the last roles of each user,
//! so a shared implementation covers the whole sign-in state. This crate does not build one.

use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::identity::{Role, User};
use crate::oidc::util::{hex, now_secs, sha256};

/// The future of a store call.
pub type StoreFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, StoreError>> + Send + 'a>>;

/// A store failure (disk, connection). The request that needed the store fails with 503.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("session store: {0}")]
pub struct StoreError(pub String);

/// The SHA-256 of a session ID or of a sign-in `state`: the key of the store.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct SessionKey([u8; 32]);

impl SessionKey {
    /// The key of a secret value sent by the browser.
    pub fn of(secret: &str) -> SessionKey {
        SessionKey(sha256(secret))
    }

    /// Hexadecimal text (file names).
    pub fn hex(&self) -> String {
        hex(&self.0)
    }
}

impl fmt::Debug for SessionKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SessionKey(..)")
    }
}

/// One signed-in session.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Session {
    /// Stable user ID.
    pub user_id: String,
    /// `sub` of the ID token (a refreshed token must keep it).
    pub subject: String,
    /// Display name.
    pub name: String,
    /// Role names.
    pub roles: Vec<String>,
    /// CSRF token of the session (sent by `GET /api/session`, checked on every write).
    pub csrf: String,
    /// Creation time (Unix seconds).
    pub created: u64,
    /// Time of the last request (Unix seconds), updated at most once a minute.
    pub last_seen: u64,
    /// Time of the next check with the provider (Unix seconds).
    pub reauth_at: u64,
    /// Refresh token of the provider, when it gave one. Server side only.
    pub refresh_token: Option<String>,
}

impl fmt::Debug for Session {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Session")
            .field("user_id", &self.user_id)
            .field("roles", &self.roles)
            .field("created", &self.created)
            .finish_non_exhaustive()
    }
}

/// Parses a role name.
pub fn parse_role(name: &str) -> Option<Role> {
    match name {
        "viewer" => Some(Role::Viewer),
        "commenter" => Some(Role::Commenter),
        "editor" => Some(Role::Editor),
        "owner" => Some(Role::Owner),
        _ => None,
    }
}

impl Session {
    /// The user of the session.
    pub fn user(&self) -> User {
        User {
            id: self.user_id.clone(),
            name: self.name.clone(),
            roles: self.roles.iter().filter_map(|r| parse_role(r)).collect(),
        }
    }

    /// True when the session is past its idle or absolute lifetime at `now`.
    pub fn expired(&self, now: u64, idle: u64, absolute: u64) -> bool {
        now >= self.created.saturating_add(absolute) || now >= self.last_seen.saturating_add(idle)
    }
}

/// A sign-in that started (`GET /auth/login`) and waits for the callback. Single use.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingLogin {
    /// Nonce sent in the authorization request.
    pub nonce: String,
    /// PKCE verifier.
    pub verifier: String,
    /// Same-origin path to open after the sign-in.
    pub return_to: String,
    /// SHA-256 (hexadecimal) of the browser binding cookie.
    pub binding: String,
    /// Creation time (Unix seconds).
    pub created: u64,
}

impl fmt::Debug for PendingLogin {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("PendingLogin(..)")
    }
}

/// Life of a pending sign-in.
pub const PENDING_TTL: u64 = 600;
/// Pending sign-ins kept at most.
pub const MAX_PENDING: usize = 10_000;
/// Users whose last roles are kept at most.
pub const MAX_USERS: usize = 100_000;

/// Server-side state of the sign-in.
///
/// Contract: every call is short (a map, a file, a request to a shared cache). `take_pending`
/// removes the entry whatever the caller does next (single use). `get` returns a session even
/// when it is expired: the caller checks the lifetimes and removes it.
pub trait SessionStore: Send + Sync + fmt::Debug {
    /// A session by key.
    fn get(&self, key: SessionKey) -> StoreFuture<'_, Option<Session>>;
    /// Adds or replaces a session.
    fn put(&self, key: SessionKey, session: Session) -> StoreFuture<'_, ()>;
    /// Replaces a session only when it is still present (a touch or a refresh never brings a
    /// revoked session back). Returns false when it is absent.
    fn update(&self, key: SessionKey, session: Session) -> StoreFuture<'_, bool>;
    /// Removes a session (revocation). No error when it is absent.
    fn remove(&self, key: SessionKey) -> StoreFuture<'_, ()>;
    /// Adds a pending sign-in under the key of its `state`.
    fn put_pending(&self, key: SessionKey, pending: PendingLogin) -> StoreFuture<'_, ()>;
    /// Takes a pending sign-in (removes it).
    fn take_pending(&self, key: SessionKey) -> StoreFuture<'_, Option<PendingLogin>>;
    /// Stores the roles of a user and returns the roles of the previous sign-in.
    fn swap_roles(
        &self,
        user_id: String,
        roles: Vec<String>,
    ) -> StoreFuture<'_, Option<Vec<String>>>;
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Sessions in memory, bounded: when full, expired sessions go first, then the least recently
/// used one. Pending sign-ins: bounded the same way, [`PENDING_TTL`].
#[derive(Debug)]
pub struct MemoryStore {
    sessions: Mutex<HashMap<SessionKey, Session>>,
    pending: Mutex<HashMap<SessionKey, PendingLogin>>,
    roles: Mutex<HashMap<String, Vec<String>>>,
    max: usize,
    idle: u64,
    absolute: u64,
}

impl MemoryStore {
    /// A store of at most `max` sessions with the lifetimes of the configuration (seconds).
    pub fn new(max: usize, idle: u64, absolute: u64) -> MemoryStore {
        MemoryStore {
            sessions: Mutex::new(HashMap::new()),
            pending: Mutex::new(HashMap::new()),
            roles: Mutex::new(HashMap::new()),
            max: max.max(1),
            idle,
            absolute,
        }
    }

    fn get_now(&self, key: SessionKey) -> Option<Session> {
        lock(&self.sessions).get(&key).cloned()
    }

    /// Inserts; returns the keys that were evicted to make room.
    fn put_now(&self, key: SessionKey, session: Session) -> Vec<SessionKey> {
        let mut m = lock(&self.sessions);
        let mut evicted = Vec::new();
        if !m.contains_key(&key) && m.len() >= self.max {
            let now = now_secs();
            let (idle, absolute) = (self.idle, self.absolute);
            m.retain(|k, s| {
                let keep = !s.expired(now, idle, absolute);
                if !keep {
                    evicted.push(*k);
                }
                keep
            });
            if m.len() >= self.max {
                if let Some(oldest) = m.iter().min_by_key(|(_, s)| s.last_seen).map(|(k, _)| *k) {
                    m.remove(&oldest);
                    evicted.push(oldest);
                }
            }
        }
        m.insert(key, session);
        evicted
    }

    fn update_now(&self, key: SessionKey, session: Session) -> bool {
        match lock(&self.sessions).get_mut(&key) {
            Some(slot) => {
                *slot = session;
                true
            }
            None => false,
        }
    }

    fn contains(&self, key: SessionKey) -> bool {
        lock(&self.sessions).contains_key(&key)
    }

    fn remove_now(&self, key: SessionKey) {
        lock(&self.sessions).remove(&key);
    }

    fn put_pending_now(&self, key: SessionKey, p: PendingLogin) {
        let mut m = lock(&self.pending);
        if m.len() >= MAX_PENDING {
            let now = now_secs();
            m.retain(|_, x| now < x.created.saturating_add(PENDING_TTL));
            if m.len() >= MAX_PENDING {
                if let Some(oldest) = m.iter().min_by_key(|(_, x)| x.created).map(|(k, _)| *k) {
                    m.remove(&oldest);
                }
            }
        }
        m.insert(key, p);
    }

    fn take_pending_now(&self, key: SessionKey) -> Option<PendingLogin> {
        let p = lock(&self.pending).remove(&key)?;
        (now_secs() < p.created.saturating_add(PENDING_TTL)).then_some(p)
    }

    fn swap_roles_now(&self, user_id: String, roles: Vec<String>) -> Option<Vec<String>> {
        let mut m = lock(&self.roles);
        if m.len() >= MAX_USERS && !m.contains_key(&user_id) {
            m.clear();
        }
        m.insert(user_id, roles)
    }

    /// Count of sessions held (tests, metrics).
    pub fn len(&self) -> usize {
        lock(&self.sessions).len()
    }

    /// True when no session is held.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

fn ready<'a, T: Send + 'a>(v: T) -> StoreFuture<'a, T> {
    Box::pin(std::future::ready(Ok(v)))
}

impl SessionStore for MemoryStore {
    fn get(&self, key: SessionKey) -> StoreFuture<'_, Option<Session>> {
        ready(self.get_now(key))
    }
    fn put(&self, key: SessionKey, session: Session) -> StoreFuture<'_, ()> {
        self.put_now(key, session);
        ready(())
    }
    fn update(&self, key: SessionKey, session: Session) -> StoreFuture<'_, bool> {
        ready(self.update_now(key, session))
    }
    fn remove(&self, key: SessionKey) -> StoreFuture<'_, ()> {
        self.remove_now(key);
        ready(())
    }
    fn put_pending(&self, key: SessionKey, pending: PendingLogin) -> StoreFuture<'_, ()> {
        self.put_pending_now(key, pending);
        ready(())
    }
    fn take_pending(&self, key: SessionKey) -> StoreFuture<'_, Option<PendingLogin>> {
        ready(self.take_pending_now(key))
    }
    fn swap_roles(
        &self,
        user_id: String,
        roles: Vec<String>,
    ) -> StoreFuture<'_, Option<Vec<String>>> {
        ready(self.swap_roles_now(user_id, roles))
    }
}

/// Largest session file.
pub const MAX_SESSION_FILE: usize = 16 * 1024;

/// Sessions in memory and in files: `<data>/sessions/s-<key>.json` and
/// `<data>/sessions/u-<sha256 of user id>.json` (last roles). Pending sign-ins stay in memory
/// (a restart during a sign-in asks the user to sign in again).
///
/// The memory map is the authority while the process runs; the files make a restart keep the
/// sessions. A disk lock orders file writes and deletions, and a write checks the memory map
/// under that lock, so a revoked session never comes back from its file.
///
/// The folder must be private to the service account: a session file holds the refresh token.
#[derive(Debug)]
pub struct FileStore {
    mem: Arc<MemoryStore>,
    folder: turboux_core::storage::FolderStore,
    disk: Arc<Mutex<()>>,
}

fn session_name(key: SessionKey) -> String {
    format!("s-{}.json", key.hex())
}

fn store_err(e: impl fmt::Display) -> StoreError {
    StoreError(e.to_string())
}

fn rel(name: &str) -> Result<turboux_core::storage::ProjectPath, StoreError> {
    turboux_core::storage::ProjectPath::new(name).map_err(store_err)
}

impl FileStore {
    /// Opens `<data>/sessions/`, loads the sessions that are still valid and deletes the
    /// others. Fails when the folder cannot be made or read.
    pub fn open(
        data_root: &std::path::Path,
        max: usize,
        idle: u64,
        absolute: u64,
    ) -> Result<FileStore, StoreError> {
        use turboux_core::storage::{EntryKind, ProjectStore};
        let dir = data_root.join("sessions");
        std::fs::create_dir_all(&dir).map_err(store_err)?;
        let folder = turboux_core::storage::FolderStore::open(&dir).map_err(store_err)?;
        let mem = MemoryStore::new(max, idle, absolute);
        let now = now_secs();
        for entry in folder.list(None).map_err(store_err)? {
            if entry.kind != EntryKind::File {
                continue;
            }
            let Ok(path) = rel(&entry.name) else { continue };
            let read = || folder.read(&path, MAX_SESSION_FILE).ok().flatten();
            if entry.name.starts_with("u-") {
                if let Some((id, roles)) =
                    read().and_then(|b| serde_json::from_slice::<(String, Vec<String>)>(&b).ok())
                {
                    mem.swap_roles_now(id, roles);
                }
                continue;
            }
            let key = entry
                .name
                .strip_prefix("s-")
                .and_then(|n| n.strip_suffix(".json"))
                .and_then(parse_key);
            let session = read().and_then(|b| serde_json::from_slice::<Session>(&b).ok());
            match (key, session) {
                (Some(k), Some(s)) if !s.expired(now, idle, absolute) => {
                    for gone in mem.put_now(k, s) {
                        let _ = folder.remove(&rel(&session_name(gone))?);
                    }
                }
                (Some(_), _) => {
                    let _ = folder.remove(&path);
                }
                _ => {}
            }
        }
        Ok(FileStore {
            mem: Arc::new(mem),
            folder,
            disk: Arc::new(Mutex::new(())),
        })
    }

    /// The memory part (tests).
    pub fn memory(&self) -> &MemoryStore {
        &self.mem
    }

    /// Writes the file of a session when the session is still in memory (else removes it),
    /// then removes the files of evicted sessions. Runs on a blocking thread.
    async fn sync(&self, key: SessionKey, evicted: Vec<SessionKey>) -> Result<(), StoreError> {
        use turboux_core::storage::ProjectStore;
        let (mem, folder, disk) = (self.mem.clone(), self.folder.clone(), self.disk.clone());
        on_disk(move || {
            let _guard = lock(&disk);
            match mem.get_now(key) {
                Some(s) => {
                    let bytes = serde_json::to_vec(&s).map_err(store_err)?;
                    folder
                        .write_blob(&rel(&session_name(key))?, &bytes, MAX_SESSION_FILE)
                        .map_err(store_err)?;
                }
                None => folder
                    .remove(&rel(&session_name(key))?)
                    .map_err(store_err)?,
            }
            for gone in evicted {
                folder
                    .remove(&rel(&session_name(gone))?)
                    .map_err(store_err)?;
            }
            Ok(())
        })
        .await
    }
}

fn parse_key(hexkey: &str) -> Option<SessionKey> {
    if hexkey.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, slot) in out.iter_mut().enumerate() {
        let pair = hexkey.get(i * 2..i * 2 + 2)?;
        *slot = u8::from_str_radix(pair, 16).ok()?;
    }
    Some(SessionKey(out))
}

async fn on_disk<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, StoreError> + Send + 'static,
) -> Result<T, StoreError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| StoreError("disk task failed".to_owned()))?
}

impl SessionStore for FileStore {
    fn get(&self, key: SessionKey) -> StoreFuture<'_, Option<Session>> {
        ready(self.mem.get_now(key))
    }

    fn put(&self, key: SessionKey, session: Session) -> StoreFuture<'_, ()> {
        Box::pin(async move {
            if serde_json::to_vec(&session).map_err(store_err)?.len() > MAX_SESSION_FILE {
                return Err(StoreError("session too large".to_owned()));
            }
            let evicted = self.mem.put_now(key, session);
            self.sync(key, evicted).await
        })
    }

    fn update(&self, key: SessionKey, session: Session) -> StoreFuture<'_, bool> {
        Box::pin(async move {
            if !self.mem.update_now(key, session) {
                return Ok(false);
            }
            self.sync(key, Vec::new()).await?;
            Ok(self.mem.contains(key))
        })
    }

    fn remove(&self, key: SessionKey) -> StoreFuture<'_, ()> {
        Box::pin(async move {
            self.mem.remove_now(key);
            self.sync(key, Vec::new()).await
        })
    }

    fn put_pending(&self, key: SessionKey, pending: PendingLogin) -> StoreFuture<'_, ()> {
        self.mem.put_pending_now(key, pending);
        ready(())
    }

    fn take_pending(&self, key: SessionKey) -> StoreFuture<'_, Option<PendingLogin>> {
        ready(self.mem.take_pending_now(key))
    }

    fn swap_roles(
        &self,
        user_id: String,
        roles: Vec<String>,
    ) -> StoreFuture<'_, Option<Vec<String>>> {
        Box::pin(async move {
            use turboux_core::storage::ProjectStore;
            let before = self.mem.swap_roles_now(user_id.clone(), roles.clone());
            if before.as_ref() != Some(&roles) {
                let (folder, disk) = (self.folder.clone(), self.disk.clone());
                on_disk(move || {
                    let _guard = lock(&disk);
                    let name = format!("u-{}.json", hex(&sha256(&user_id)));
                    let bytes = serde_json::to_vec(&(user_id, roles)).map_err(store_err)?;
                    folder
                        .write_blob(&rel(&name)?, &bytes, MAX_SESSION_FILE)
                        .map_err(store_err)
                })
                .await?;
            }
            Ok(before)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(user: &str, last_seen: u64) -> Session {
        Session {
            user_id: user.to_owned(),
            subject: user.to_owned(),
            name: user.to_owned(),
            roles: vec!["viewer".to_owned()],
            csrf: "c".to_owned(),
            created: last_seen,
            last_seen,
            reauth_at: last_seen + 3600,
            refresh_token: Some("rt".to_owned()),
        }
    }

    #[test]
    fn the_memory_store_is_bounded_and_evicts_the_oldest() {
        let s = MemoryStore::new(2, 3600, 7200);
        let now = now_secs();
        s.put_now(SessionKey::of("a"), session("a", now - 10));
        s.put_now(SessionKey::of("b"), session("b", now));
        s.put_now(SessionKey::of("c"), session("c", now));
        assert_eq!(s.len(), 2);
        assert!(s.get_now(SessionKey::of("a")).is_none());
        assert!(s.get_now(SessionKey::of("c")).is_some());
    }

    #[test]
    fn pending_sign_ins_are_single_use() {
        let s = MemoryStore::new(2, 3600, 7200);
        let p = PendingLogin {
            nonce: "n".into(),
            verifier: "v".into(),
            return_to: "/".into(),
            binding: "b".into(),
            created: now_secs(),
        };
        s.put_pending_now(SessionKey::of("st"), p);
        assert!(s.take_pending_now(SessionKey::of("st")).is_some());
        assert!(s.take_pending_now(SessionKey::of("st")).is_none());
    }

    #[test]
    fn expiry_uses_both_lifetimes() {
        let s = session("a", 1000);
        assert!(!s.expired(1500, 600, 7200));
        assert!(s.expired(1600, 600, 7200), "idle");
        let mut busy = s.clone();
        busy.last_seen = 8100;
        assert!(busy.expired(8200, 600, 7200), "absolute");
        assert!(!format!("{s:?}").contains("rt"), "no token in Debug");
    }

    #[tokio::test]
    async fn the_file_store_keeps_sessions_across_a_restart() {
        let dir = std::env::temp_dir().join(format!(
            "turboux-sessions-test-{}-{}",
            std::process::id(),
            now_secs()
        ));
        let now = now_secs();
        {
            let Ok(f) = FileStore::open(&dir, 10, 3600, 7200) else {
                panic!("open")
            };
            assert!(f.put(SessionKey::of("a"), session("a", now)).await.is_ok());
            assert!(f
                .put(SessionKey::of("old"), session("old", now - 4000))
                .await
                .is_ok());
            assert!(f
                .swap_roles("a".into(), vec!["viewer".into()])
                .await
                .is_ok());
        }
        let Ok(f) = FileStore::open(&dir, 10, 3600, 7200) else {
            panic!("reopen")
        };
        assert!(f.get(SessionKey::of("a")).await.ok().flatten().is_some());
        assert!(
            f.get(SessionKey::of("old")).await.ok().flatten().is_none(),
            "expired: removed"
        );
        assert_eq!(
            f.swap_roles("a".into(), vec!["editor".into()])
                .await
                .ok()
                .flatten(),
            Some(vec!["viewer".to_owned()])
        );
        assert!(f.remove(SessionKey::of("a")).await.is_ok());
        let names: Vec<String> = std::fs::read_dir(dir.join("sessions"))
            .map(|r| {
                r.filter_map(|e| e.ok()?.file_name().into_string().ok())
                    .collect()
            })
            .unwrap_or_default();
        assert!(!names.iter().any(|n| n.starts_with("s-")), "{names:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
