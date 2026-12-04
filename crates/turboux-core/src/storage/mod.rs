//! Storage of a live project: the [`ProjectStore`] trait and its folder implementation
//! [`FolderStore`].
//!
//! The write rule of the reference (`live-contract.md` 4.2): each mutable file has a top-level
//! integer `revision`; a write with a stale expected revision gives [`CoreError::Conflict`] and
//! writes nothing; a write is atomic (temporary file, then rename) and appends one line to
//! `journal.jsonl`. Writes of one project never interleave their read-check-write.

pub mod files;
mod folder;
pub mod path;

pub use folder::FolderStore;
pub use path::{resolve_under, ProjectPath};

use crate::error::{CoreError, CoreResult};
use crate::ids::Revision;
use crate::json::{self, Json, JsonStyle};
use crate::model::{Document, FileModel};

/// Kind of a folder entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EntryKind {
    /// A file.
    File,
    /// A folder.
    Dir,
}

/// One entry of a folder listing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ListEntry {
    /// Entry name (a valid path segment).
    pub name: String,
    /// File or folder.
    pub kind: EntryKind,
    /// Size in bytes (files).
    pub len: u64,
}

/// Facts of one revision-checked write.
#[derive(Clone, Debug)]
pub struct UpdateRequest<'a> {
    /// The revision that the caller read; `None` skips the check (feedback `add`, uploads with
    /// no revision).
    pub expected: Option<Revision>,
    /// Actor of the journal line.
    pub actor: &'a str,
    /// Operation of the journal line.
    pub op: &'a str,
    /// Text style of the written file.
    pub style: JsonStyle,
    /// Largest size of the file, before and after the change.
    pub max_bytes: usize,
}

/// What a change gives back to the store.
#[derive(Clone, Debug)]
pub struct Change {
    /// The new document. The store sets its `revision`.
    pub doc: Json,
    /// One line summary for the journal.
    pub summary: String,
    /// Binary files to write before the document (an upload next to it).
    pub blobs: Vec<(ProjectPath, Vec<u8>)>,
    /// Files to remove before the document is written.
    pub remove: Vec<ProjectPath>,
    /// Files already written by the caller (a streamed upload) to move onto their target
    /// before the document is written. The source must be a file inside the project folder
    /// (the same volume, so the move is a rename); a source outside is refused.
    pub moves: Vec<(std::path::PathBuf, ProjectPath)>,
}

impl Change {
    /// A change of the document only.
    pub fn doc(doc: Json, summary: impl Into<String>) -> Self {
        Change {
            doc,
            summary: summary.into(),
            blobs: Vec::new(),
            remove: Vec::new(),
            moves: Vec::new(),
        }
    }
}

/// Result of a write.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WriteOutcome {
    /// The new revision of the file.
    pub revision: Revision,
    /// The journal summary.
    pub summary: String,
}

/// Storage of one project.
///
/// Every name is a [`ProjectPath`]; an implementation maps it to its medium and refuses a
/// name that leaves the project. Every read has a size limit. Implementations are shared by
/// threads.
pub trait ProjectStore: Send + Sync {
    /// Reads a file, or `None` when it does not exist. Fails with [`CoreError::TooLarge`] above
    /// `limit` bytes, [`CoreError::PathRefused`] for a link out of the project.
    fn read(&self, file: &ProjectPath, limit: usize) -> CoreResult<Option<Vec<u8>>>;

    /// Lists a folder (`None`: the project folder), by name. Links, temporary files and names
    /// that fail the path rules are left out. A missing folder gives an empty list.
    fn list(&self, dir: Option<&ProjectPath>) -> CoreResult<Vec<ListEntry>>;

    /// Revision-checked write of a JSON document (`mutate` of the reference).
    ///
    /// Under the project write lock: reads the file (or `None`), checks `expected` against its
    /// revision ([`CoreError::Conflict`], nothing written), runs `change`, sets `revision` to
    /// the old revision + 1 after `format` and `version`, refuses a text above `max_bytes`,
    /// writes the blobs, removes the files, writes the document atomically and appends the
    /// journal line.
    fn update(
        &self,
        file: &ProjectPath,
        request: &UpdateRequest<'_>,
        change: &mut dyn FnMut(Option<Json>) -> CoreResult<Change>,
    ) -> CoreResult<WriteOutcome>;

    /// Appends one line to `journal.jsonl` (date added by the store), under the write lock.
    fn append_journal(&self, actor: &str, op: &str, summary: &str) -> CoreResult<()>;

    /// Writes a binary file atomically (an upload). Fails above `limit` bytes.
    fn write_blob(&self, file: &ProjectPath, bytes: &[u8], limit: usize) -> CoreResult<()>;

    /// Removes a file; a missing file is not an error.
    fn remove(&self, file: &ProjectPath) -> CoreResult<()>;
}

/// Reads and checks a typed document, or `None` when the file does not exist.
pub fn read_document<T: FileModel>(
    store: &dyn ProjectStore,
    file: &ProjectPath,
) -> CoreResult<Option<Document<T>>> {
    match store.read(file, T::MAX_BYTES)? {
        None => Ok(None),
        Some(bytes) => Document::<T>::load(&bytes).map(Some),
    }
}

/// Revision-checked write of a typed document.
///
/// `empty` makes the document of a missing file. `change` edits the typed value and returns
/// the journal summary. The written text keeps the key order of the file on disk; new keys go
/// at the end of their object.
pub fn update_document<T: FileModel>(
    store: &dyn ProjectStore,
    file: &ProjectPath,
    request: &UpdateRequest<'_>,
    empty: &dyn Fn() -> T,
    change: &mut dyn FnMut(&mut T) -> CoreResult<String>,
) -> CoreResult<WriteOutcome> {
    store.update(file, request, &mut |current: Option<Json>| {
        let (mut value, template) = match current {
            Some(tree) => {
                let value: T =
                    T::deserialize(&tree).map_err(|e| CoreError::malformed(T::WHAT, e))?;
                (value, tree)
            }
            None => (empty(), Json::Null),
        };
        let summary = change(&mut value)?;
        value.check()?;
        let mut tree = json::to_tree(&value)?;
        json::reorder_like(&mut tree, &template);
        Ok(Change::doc(tree, summary))
    })
}
