//! Data that the live service derives from project files: the parts of the reference tooling
//! that the read routes need at request time.
//!
//! The tool functions of `turboux-contract` do the rest: the canvas document
//! (`canvas::build_canvas_doc`), the scene export and its check (`scene::contract_to_scene`,
//! `validate_scene`), the feedback validation and merge (`feedback`), the thumbnail downscale,
//! JPEG encoder and cache key (`image`). The modules here are the parts that the service needs
//! and the tool does not offer; each module says why.
//!
//! | Module | Reference | Stays because |
//! |---|---|---|
//! | [`tracker`] | `buildTracker` of `tux/lib/tracker-data.mjs` (the summary part) | the summary reads contract heads, not whole contracts |
//! | [`feedback`] | `commentKey` of `server/live.js` | only the service gives a comment an ID |
//! | [`unreal`] | `resolveBindings`, `searchIndex` of `tux/lib/unreal.mjs`, `bindingsView` | a tolerant read of a cached index tree; the view assembly |
//! | [`thumb`] | `thumbDataUri` of `tux/lib/flow-image.mjs`, `decodePng` | bounded reads, a checked and atomic cache, a strict decoder |

pub mod feedback;
pub mod thumb;
pub mod tracker;
pub mod unreal;
