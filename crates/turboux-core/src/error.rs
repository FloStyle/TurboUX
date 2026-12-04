//! The one error type of the crate.
//!
//! Every fallible function of `turboux-core` returns [`CoreError`]. Each variant has a stable
//! machine code ([`CoreError::code`]) and a suggested HTTP status ([`CoreError::http_status`]),
//! so that a server maps errors in one place. The display text is for a person: it names the
//! field or the file, and it never contains file contents.

use std::path::PathBuf;

/// Result alias of the crate.
pub type CoreResult<T> = Result<T, CoreError>;

/// One error of the project model, the validation or the storage.
///
/// The variants are closed: a new failure mode gets a new variant and a new code. The codes
/// are part of the API contract of the server and must never change for an existing variant.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum CoreError {
    /// A value breaks a validation rule. `field` names the place (`comment.text`,
    /// `upsert[2].css.color`); `message` says what is wrong.
    #[error("{field}: {message}")]
    Invalid {
        /// Dotted path of the value.
        field: String,
        /// Reason in plain words.
        message: String,
    },
    /// Several validation errors of one value (a record, a body). The list has one entry or more.
    #[error("{}", .0.join("; "))]
    InvalidList(Vec<String>),
    /// The bytes are not valid JSON, or the JSON does not have the shape of the model.
    #[error("{what} is not valid: {message}")]
    Malformed {
        /// The file or body kind (`overrides.json`, `request body`).
        what: String,
        /// The parser message (line and column when known).
        message: String,
    },
    /// The expected revision is not the revision on disk. Nothing was written.
    #[error("Revision conflict: the file is at revision {current}, the request expected {expected}. Reload and try again.")]
    Conflict {
        /// Revision of the file on disk.
        current: u64,
        /// Revision that the caller sent.
        expected: u64,
    },
    /// A name or a resource that does not exist.
    #[error("{0}")]
    NotFound(String),
    /// An input is larger than its limit (bytes, entries or characters).
    #[error("{what} exceeds {limit} {unit}")]
    TooLarge {
        /// What was too large.
        what: String,
        /// The limit.
        limit: u64,
        /// The unit of the limit (`bytes`, `entries`, `characters`).
        unit: &'static str,
    },
    /// A count limit of a stored file is reached (comments, records, bindings).
    #[error("{0}")]
    LimitReached(String),
    /// A project-relative name was refused by the path rules, or a resolved path left the
    /// project folder.
    #[error("Path refused: {0}")]
    PathRefused(String),
    /// The bytes of an upload do not match the declared media type.
    #[error("{0}")]
    UnsupportedMedia(String),
    /// A file system operation failed.
    #[error("{op} failed for {}: {source}", path.display())]
    Io {
        /// The operation (`read`, `rename`, `append`).
        op: &'static str,
        /// The absolute path of the operation.
        path: PathBuf,
        /// The cause.
        #[source]
        source: std::io::Error,
    },
    /// A lock of the store is poisoned or cannot be taken.
    #[error("Storage lock unavailable: {0}")]
    Lock(String),
}

impl CoreError {
    /// Stable machine code of the variant. The server sends it to the client next to the text.
    pub fn code(&self) -> &'static str {
        match self {
            CoreError::Invalid { .. } | CoreError::InvalidList(_) => "invalid",
            CoreError::Malformed { .. } => "malformed",
            CoreError::Conflict { .. } => "conflict",
            CoreError::NotFound(_) => "not-found",
            CoreError::TooLarge { .. } => "too-large",
            CoreError::LimitReached(_) => "limit-reached",
            CoreError::PathRefused(_) => "path-refused",
            CoreError::UnsupportedMedia(_) => "unsupported-media",
            CoreError::Io { .. } => "io",
            CoreError::Lock(_) => "lock",
        }
    }

    /// HTTP status that the reference server gives for this kind of error.
    ///
    /// `Malformed` maps to 400: a body from a client. A malformed project file read by the
    /// server is a 500 there; the server decides that from the context, not from the code.
    pub fn http_status(&self) -> u16 {
        match self {
            CoreError::Invalid { .. }
            | CoreError::InvalidList(_)
            | CoreError::Malformed { .. }
            | CoreError::LimitReached(_) => 400,
            CoreError::PathRefused(_) => 403,
            CoreError::NotFound(_) => 404,
            CoreError::Conflict { .. } => 409,
            CoreError::TooLarge { .. } => 413,
            CoreError::UnsupportedMedia(_) => 415,
            CoreError::Io { .. } | CoreError::Lock(_) => 500,
        }
    }

    /// Shorthand for [`CoreError::Invalid`].
    pub fn invalid(field: impl Into<String>, message: impl Into<String>) -> Self {
        CoreError::Invalid {
            field: field.into(),
            message: message.into(),
        }
    }

    /// Shorthand for [`CoreError::Malformed`].
    pub fn malformed(what: impl Into<String>, message: impl std::fmt::Display) -> Self {
        CoreError::Malformed {
            what: what.into(),
            message: message.to_string(),
        }
    }

    /// Shorthand for [`CoreError::Io`].
    pub fn io(op: &'static str, path: impl Into<PathBuf>, source: std::io::Error) -> Self {
        CoreError::Io {
            op,
            path: path.into(),
            source,
        }
    }
}
