//! The one place that maps an error to an HTTP status and a JSON error body.
//!
//! Every handler returns [`ApiResult`]. The body is `{ error, code }`: `error` is the text for a
//! person (the reference sends `{ error }` with the same texts), `code` is a stable machine
//! code. A file system error never sends its absolute path to the client: the path goes to the
//! server log only.

use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use turboux_core::CoreError;

/// Result of a handler.
pub type ApiResult<T> = Result<T, ApiError>;

/// An error of the live service.
#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    /// An error of the project model, the validation or the storage. The status comes from
    /// [`CoreError::http_status`].
    #[error(transparent)]
    Core(#[from] CoreError),
    /// A project file that the service reads is not valid: the fault is on the server side
    /// (HTTP 500), not in the request.
    #[error("{0}")]
    BadProjectFile(String),
    /// An error with an explicit status and a message (the `LiveError` of the reference).
    #[error("{message}")]
    Status {
        /// HTTP status.
        status: u16,
        /// Text for a person.
        message: String,
    },
    /// No valid session key or identity.
    #[error("Session authorization required")]
    Unauthorized,
    /// The user lacks the role of the route.
    #[error("{0}")]
    Forbidden(String),
    /// The route or the resource does not exist.
    #[error("Not found")]
    NotFound,
    /// The service is stopping or a dependency (the worker) is missing.
    #[error("{0}")]
    Unavailable(String),
    /// A limit of concurrent work is reached.
    #[error("{0}")]
    Busy(String),
}

impl ApiError {
    /// A 400 error with a message.
    pub fn bad(message: impl Into<String>) -> Self {
        ApiError::Status {
            status: 400,
            message: message.into(),
        }
    }

    /// An error with a status and a message.
    pub fn status(status: u16, message: impl Into<String>) -> Self {
        ApiError::Status {
            status,
            message: message.into(),
        }
    }

    /// Maps an error of a read of a project file: a malformed or oversized file is a server
    /// fault (500); a refused path or a missing resource keeps its status.
    pub fn from_file(e: CoreError) -> Self {
        match e {
            CoreError::Malformed { .. } | CoreError::TooLarge { .. } => {
                ApiError::BadProjectFile(e.to_string())
            }
            other => ApiError::Core(other),
        }
    }

    /// The HTTP status of the error.
    pub fn http_status(&self) -> StatusCode {
        let code = match self {
            ApiError::Core(CoreError::Io { source, .. })
                if source.kind() == std::io::ErrorKind::NotFound =>
            {
                404
            }
            ApiError::Core(e) => e.http_status(),
            ApiError::BadProjectFile(_) => 500,
            ApiError::Status { status, .. } => *status,
            ApiError::Unauthorized => 401,
            ApiError::Forbidden(_) => 403,
            ApiError::NotFound => 404,
            ApiError::Unavailable(_) => 503,
            ApiError::Busy(_) => 429,
        };
        StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR)
    }

    /// Stable machine code of the error.
    pub fn code(&self) -> &'static str {
        match self {
            ApiError::Core(e) => e.code(),
            ApiError::BadProjectFile(_) => "bad-project-file",
            ApiError::Status { status, .. } => match status {
                400 => "invalid",
                404 => "not-found",
                405 => "method-not-allowed",
                409 => "conflict",
                413 => "too-large",
                415 => "unsupported-media",
                429 => "busy",
                503 => "unavailable",
                _ => "error",
            },
            ApiError::Unauthorized => "unauthorized",
            ApiError::Forbidden(_) => "forbidden",
            ApiError::NotFound => "not-found",
            ApiError::Unavailable(_) => "unavailable",
            ApiError::Busy(_) => "busy",
        }
    }

    /// The text sent to the client. File system errors give a short text with no path.
    pub fn client_message(&self) -> String {
        match self {
            ApiError::Core(CoreError::Io { source, op, .. }) => {
                if source.kind() == std::io::ErrorKind::NotFound {
                    "Not found".to_owned()
                } else {
                    format!("File system error ({op})")
                }
            }
            ApiError::Core(CoreError::Lock(_)) => "Storage lock unavailable".to_owned(),
            other => other.to_string(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = self.http_status();
        if status.is_server_error() {
            // The detail (paths included) stays in the server log.
            eprintln!("turboux-live: {status}: {self}");
        }
        let body = crate::obj! { "error" => self.client_message(), "code" => self.code() };
        json_response(status, &body)
    }
}

/// A JSON answer of the API: compact text with the number text of JavaScript,
/// `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
pub fn json_response(status: StatusCode, value: &turboux_core::json::Json) -> Response {
    let text = crate::tree::text(value);
    let mut res = (status, text).into_response();
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses_come_from_one_table() {
        let conflict = ApiError::from(CoreError::Conflict {
            current: 2,
            expected: 1,
        });
        assert_eq!(conflict.http_status(), StatusCode::CONFLICT);
        assert!(conflict.client_message().starts_with("Revision conflict"));
        let io = ApiError::from(CoreError::io(
            "read",
            "C:/secret/place/file.json",
            std::io::Error::other("x"),
        ));
        assert_eq!(io.http_status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert!(!io.client_message().contains("secret"));
        let gone = ApiError::from(CoreError::io(
            "read",
            "x",
            std::io::Error::from(std::io::ErrorKind::NotFound),
        ));
        assert_eq!(gone.http_status(), StatusCode::NOT_FOUND);
        assert_eq!(
            ApiError::from_file(CoreError::malformed("tracker/status.json", "bad")).http_status(),
            StatusCode::INTERNAL_SERVER_ERROR
        );
        assert_eq!(ApiError::status(415, "x").code(), "unsupported-media");
    }
}
