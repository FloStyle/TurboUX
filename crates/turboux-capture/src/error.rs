//! Errors of the capture crate.

use std::path::Path;

use turboux_core::CoreError;

/// Every failure of this crate. Messages are plain English and name the file, the call or the
/// limit that failed.
#[derive(Debug, thiserror::Error)]
pub enum CaptureError {
    /// No browser executable was found, or the given one does not exist.
    #[error("{0}")]
    NoBrowser(String),
    /// The browser did not start, or stopped before its `DevTools` endpoint was ready.
    #[error("browser start: {0}")]
    Launch(String),
    /// The `DevTools` connection failed or closed.
    #[error("CDP connection: {0}")]
    Connection(String),
    /// A `DevTools` call returned an error.
    #[error("{method}: {message}")]
    Protocol {
        /// The CDP method.
        method: String,
        /// The error text of the browser.
        message: String,
    },
    /// A time limit was reached.
    #[error("{0}")]
    Timeout(String),
    /// An evaluated expression threw in the page.
    #[error("page exception: {0}")]
    PageException(String),
    /// The page returned more data than a limit allows (elements, string length, message size).
    #[error("limit exceeded: {0}")]
    Limit(String),
    /// A file or a value has a wrong shape.
    #[error("{0}")]
    Invalid(String),
    /// An input/output error on a file.
    #[error("{op} {path}: {source}")]
    Io {
        /// The operation.
        op: &'static str,
        /// The file.
        path: String,
        /// The cause.
        source: std::io::Error,
    },
    /// A PNG file could not be read or written.
    #[error("PNG: {0}")]
    Png(String),
    /// An error of the core crate (project files, paths).
    #[error(transparent)]
    Core(#[from] CoreError),
}

/// Result of this crate.
pub type CaptureResult<T> = Result<T, CaptureError>;

impl CaptureError {
    /// An I/O error on a path.
    pub fn io(op: &'static str, path: &Path, source: std::io::Error) -> Self {
        CaptureError::Io {
            op,
            path: path.display().to_string(),
            source,
        }
    }
}
