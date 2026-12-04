//! The sign-in audit log: one append-only JSON line per event, at
//! `<data root>/audit/auth.jsonl`.
//!
//! Events: `sign_in`, `sign_out`, `sign_in_refused` (with a reason class), `session_end`
//! (expiry, revocation), `role_change` (roles differ from the previous sign-in of the user),
//! `request_refused` (CSRF, origin, no role) and `write` (every state-changing request: user,
//! method, path without the query, status).
//!
//! Rule: a line never holds a token, an authorization code, a cookie, a CSRF token or a secret.
//! The callers pass only reason classes, user IDs, names, roles, methods and paths; each text
//! field is cut to [`MAX_FIELD`] characters and a line is at most [`MAX_LINE`] bytes.
//!
//! A writer thread owns the file, so a request never waits for the disk.

use std::io::Write as _;
use std::path::PathBuf;
use std::sync::mpsc;

use serde_json::{Map, Value};

use crate::identity::Role;

/// Longest text field of an audit line, in characters.
pub const MAX_FIELD: usize = 200;
/// Longest audit line, in bytes.
pub const MAX_LINE: usize = 2048;
/// Lines that wait for the writer at most; above it a writer call waits.
const QUEUE: usize = 4096;

enum Msg {
    Line(String),
    Flush(mpsc::SyncSender<()>),
}

/// The audit log. Cheap to share behind an `Arc`.
#[derive(Debug)]
pub struct Audit {
    tx: Option<mpsc::SyncSender<Msg>>,
    path: Option<PathBuf>,
}

impl std::fmt::Debug for Msg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Msg")
    }
}

fn cut(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control())
        .take(MAX_FIELD)
        .collect()
}

/// Role names of a list.
pub fn role_names(roles: &[Role]) -> Value {
    Value::Array(
        roles
            .iter()
            .map(|r| Value::String(r.as_str().to_owned()))
            .collect(),
    )
}

impl Audit {
    /// An audit log that writes to `<data>/audit/auth.jsonl`. The folder is made when it is
    /// missing; the path goes through the audited path function of `turboux-core`.
    ///
    /// Fails when the folder cannot be made or opened.
    pub fn open(data_root: &std::path::Path) -> Result<Audit, String> {
        let dir = data_root.join("audit");
        std::fs::create_dir_all(&dir).map_err(|e| format!("audit folder: {e}"))?;
        let store = turboux_core::storage::FolderStore::open(&dir).map_err(|e| e.to_string())?;
        let rel =
            turboux_core::storage::ProjectPath::new("auth.jsonl").map_err(|e| e.to_string())?;
        let path = store.resolve(&rel).map_err(|e| e.to_string())?;
        let (tx, rx) = mpsc::sync_channel::<Msg>(QUEUE);
        let file_path = path.clone();
        std::thread::Builder::new()
            .name("turboux-audit".to_owned())
            .spawn(move || writer(&file_path, &rx))
            .map_err(|e| format!("audit writer: {e}"))?;
        Ok(Audit {
            tx: Some(tx),
            path: Some(path),
        })
    }

    /// An audit log that drops every line (tests of other parts).
    pub fn disabled() -> Audit {
        Audit {
            tx: None,
            path: None,
        }
    }

    /// The file of the log, when it has one.
    pub fn path(&self) -> Option<&std::path::Path> {
        self.path.as_deref()
    }

    /// Appends one event. `fields` are added after `date` and `event`; text values are cut.
    pub fn event(&self, event: &str, fields: &[(&str, Value)]) {
        let Some(tx) = &self.tx else { return };
        let mut m = Map::new();
        m.insert(
            "date".to_owned(),
            Value::String(turboux_core::validate::now_iso()),
        );
        m.insert("event".to_owned(), Value::String(cut(event)));
        for (k, v) in fields {
            let v = match v {
                Value::String(s) => Value::String(cut(s)),
                Value::Array(a) => Value::Array(
                    a.iter()
                        .take(16)
                        .map(|x| match x {
                            Value::String(s) => Value::String(cut(s)),
                            other => other.clone(),
                        })
                        .collect(),
                ),
                other => other.clone(),
            };
            m.insert((*k).to_owned(), v);
        }
        let mut line = Value::Object(m).to_string();
        if line.len() > MAX_LINE {
            line = serde_json::json!({
                "date": turboux_core::validate::now_iso(),
                "event": cut(event),
                "truncated": true,
            })
            .to_string();
        }
        line.push('\n');
        let _ = tx.send(Msg::Line(line));
    }

    /// Waits until every line sent before this call is on disk (tests, shutdown).
    pub fn flush(&self) {
        let Some(tx) = &self.tx else { return };
        let (done, wait) = mpsc::sync_channel(1);
        if tx.send(Msg::Flush(done)).is_ok() {
            let _ = wait.recv_timeout(std::time::Duration::from_secs(5));
        }
    }
}

fn writer(path: &std::path::Path, rx: &mpsc::Receiver<Msg>) {
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(path)
        .ok();
    if file.is_none() {
        eprintln!("turboux-live: the sign-in audit log cannot be opened");
    }
    while let Ok(msg) = rx.recv() {
        match msg {
            Msg::Line(line) => {
                if let Some(f) = file.as_mut() {
                    if f.write_all(line.as_bytes()).is_err() {
                        eprintln!("turboux-live: a sign-in audit line was not written");
                    }
                }
            }
            Msg::Flush(done) => {
                if let Some(f) = file.as_mut() {
                    let _ = f.flush();
                }
                let _ = done.send(());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_are_bounded_and_flushed() {
        let dir = std::env::temp_dir().join(format!(
            "turboux-audit-test-{}-{}",
            std::process::id(),
            crate::oidc::util::now_secs()
        ));
        let a = Audit::open(&dir).unwrap_or_else(|_| Audit::disabled());
        a.event(
            "sign_in_refused",
            &[
                ("reason", Value::String("x\n".repeat(500))),
                ("roles", role_names(&[Role::Viewer])),
            ],
        );
        a.flush();
        let text =
            std::fs::read_to_string(dir.join("audit").join("auth.jsonl")).unwrap_or_default();
        let line = text.lines().next().unwrap_or_default();
        assert!(line.len() <= MAX_LINE);
        let v: Value = serde_json::from_str(line).unwrap_or(Value::Null);
        assert_eq!(v["event"], "sign_in_refused");
        assert_eq!(v["reason"].as_str().map(str::len), Some(MAX_FIELD));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
