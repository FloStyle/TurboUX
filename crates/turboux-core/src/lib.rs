//! `turboux-core`: the contract of a TurboUX live project.
//!
//! A live project is a folder in which each screen is the real interactive HTML mockup of a
//! game. This crate holds:
//!
//! - [`model`]: one Rust type per project file and per API payload of the live service;
//! - [`validate`]: every bound and rule of the reference implementation, as functions that
//!   return [`CoreError`] (never a panic);
//! - [`storage`]: the [`storage::ProjectStore`] trait and [`storage::FolderStore`], with the
//!   audited path function, revisions, atomic writes and the journal;
//! - [`json`]: lossless JSON (key order, number text) and the exact text styles of the
//!   reference writers;
//! - [`ids`]: checked identifier newtypes;
//! - [`embedded`]: the token, media types, base64 and restore of the embedded files of a split;
//! - [`command`]: the command registry type of the `turboux` binary;
//! - [`tsgen`]: the TypeScript declarations generated from the types.
//!
//! Entry points: [`model::Document::load`] to read a file, [`storage::read_document`] and
//! [`storage::update_document`] to read and write through a store,
//! [`validate::overrides::normalize_record`] for client override records.

#![forbid(unsafe_code)]

#[macro_use]
mod text_enum;

pub mod command;
pub mod embedded;
pub mod error;
pub mod ids;
pub mod json;
pub mod model;
pub mod storage;
pub mod tsgen;
pub mod validate;

pub use error::{CoreError, CoreResult};
