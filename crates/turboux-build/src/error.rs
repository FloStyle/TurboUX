//! Errors of the build crate.

use std::path::Path;

use turboux_core::CoreError;

/// An error of a split or a build.
///
/// The text of [`BuildError::Fail`] is the message of the reference tool for the same failure:
/// the command line prints it after `tux <command>: `.
#[derive(Debug, thiserror::Error)]
pub enum BuildError {
    /// The command cannot go on. The text is for the user.
    #[error("{0}")]
    Fail(String),
    /// A file or folder could not be read or written.
    #[error("cannot {action} {path}: {source}")]
    Io {
        /// What the tool tried to do ("read", "write", ...).
        action: &'static str,
        /// The file or folder.
        path: String,
        /// The cause.
        #[source]
        source: std::io::Error,
    },
    /// A rule of the project contract refused an input.
    #[error(transparent)]
    Core(#[from] CoreError),
    /// A fixed regular expression of this crate did not compile (a defect of the crate).
    #[error("internal error: {0}")]
    Internal(String),
}

impl BuildError {
    /// A failure with a message for the user.
    pub fn fail(msg: impl Into<String>) -> Self {
        BuildError::Fail(msg.into())
    }

    /// An I/O failure on a path.
    pub fn io(action: &'static str, path: &Path, source: std::io::Error) -> Self {
        BuildError::Io {
            action,
            path: path.display().to_string(),
            source,
        }
    }
}

/// Result of this crate.
pub type BuildResult<T> = Result<T, BuildError>;

/// Defines a function that returns a static compiled byte regular expression.
///
/// The patterns are constants of this crate; a compile error is a defect and comes back as
/// [`BuildError::Internal`] instead of a panic.
macro_rules! static_bytes_re {
    ($(#[$m:meta])* $name:ident, $pat:expr) => {
        $(#[$m])*
        fn $name() -> $crate::error::BuildResult<&'static regex::bytes::Regex> {
            static R: std::sync::LazyLock<Result<regex::bytes::Regex, regex::Error>> =
                std::sync::LazyLock::new(|| regex::bytes::Regex::new($pat));
            R.as_ref()
                .map_err(|e| $crate::error::BuildError::Internal(e.to_string()))
        }
    };
}
pub(crate) use static_bytes_re;
