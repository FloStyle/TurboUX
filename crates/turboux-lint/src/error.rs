//! The error type of the crate.

use turboux_core::CoreError;

/// Result alias of the crate.
pub type LintResult<T> = Result<T, LintError>;

/// A failure of a tool of this crate. The text names the file, the key or the rule; it never
/// holds file contents.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum LintError {
    /// An error of the project model or the storage (read, parse, path, write).
    #[error(transparent)]
    Core(#[from] CoreError),
    /// A project file has a shape that the tool refuses (the message of the reference when it
    /// has one).
    #[error("{0}")]
    Data(String),
    /// A rule gave a finding that breaks the engine contract (a bad severity).
    #[error("{rule}: {message}")]
    Rule {
        /// Rule ID.
        rule: String,
        /// What is wrong.
        message: String,
    },
    /// A file outside the project (an output file, a golden folder) could not be read or written.
    #[error("{op} failed for {path}: {source}")]
    Io {
        /// The operation.
        op: &'static str,
        /// The path as given.
        path: String,
        /// The cause.
        #[source]
        source: std::io::Error,
    },
}

impl LintError {
    /// A data error with a message.
    pub fn data(message: impl Into<String>) -> Self {
        LintError::Data(message.into())
    }

    /// An I/O error on a path given on the command line.
    pub fn io(op: &'static str, path: &std::path::Path, source: std::io::Error) -> Self {
        LintError::Io {
            op,
            path: path.display().to_string(),
            source,
        }
    }
}
