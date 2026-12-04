//! `turboux-live`: the live service of TurboUX as a native axum router.
//!
//! A live project is a folder in which each screen is the real interactive HTML mockup of a
//! game. This crate serves those folders: the read and write routes of `SPEC_TURBOUX2`
//! sections 4 and 9.13, uploads, the static content (the live page, assets, thumbnails,
//! sandboxed intake pages), background jobs, presence and pulse, server-sent events, and the
//! MCP tools of the live service.
//!
//! Entry points:
//! - [`LiveState::new`] with a [`LiveConfig`] opens the projects;
//! - [`router`] gives the axum router; the host merges it into its own and adds its Host and
//!   Origin guard ([`security::host_origin_guard`]);
//! - [`mcp::tool_definitions`] and [`mcp::call_tool`] give the MCP tools;
//! - [`LiveState::shutdown`] stops the jobs and the event streams.
//!
//! Seams: [`identity::IdentityProvider`] (single sign-on later), [`jobs::ToolRunner`] and
//! [`jobs::CliTool`] (in-process tooling later), [`state::CanvasStore`] (the project store of
//! the host), [`jobs::EXPORTERS`] (downloads of a hosted session).

#![forbid(unsafe_code)]

pub mod derive;
pub mod error;
pub mod events;
pub mod http;
pub mod identity;
pub mod jobs;
pub mod mcp;
pub mod project;
pub mod pulse;
pub mod security;
pub mod standalone;
pub mod state;
pub mod statics;
pub mod tree;
pub mod views;
pub mod writes;

pub use error::{ApiError, ApiResult};
pub use http::router;
pub use identity::{AuthUser, IdentityProvider, LocalKey, Role, User};
pub use jobs::{ToolRunner, WorkerProcess};
pub use security::HostPolicy;
pub use state::{CanvasStore, LiveConfig, LiveState, Limits, SavedProject};
