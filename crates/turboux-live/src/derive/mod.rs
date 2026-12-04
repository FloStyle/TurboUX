//! Data that the live service derives from project files: the parts of the reference tooling
//! that the read routes need at request time.
//!
//! | Module | Reference |
//! |---|---|
//! | [`tracker`] | `buildTracker` of `tux/lib/tracker-data.mjs` (the summary part) |
//! | [`canvas`] | `buildCanvasDoc` of `tux/lib/canvas-doc.mjs`, `liveSeedLayout` of `src/live-layout.js` |
//! | [`feedback`] | `loadComments`, `mergeFeedback`, `validateFeedback` |
//! | [`unreal`] | `resolveBindings`, `searchIndex` of `tux/lib/unreal.mjs`, `bindingsView` |
//! | [`scene`] | `contractToScene`, `validateScene` of `tux/lib/scene.mjs` |
//! | [`thumb`] | `thumbDataUri` of `tux/lib/flow-image.mjs`, `decodePng` |
//!
//! The tooling port (agent RC3) owns the scene export and the bindings resolution: when its
//! crate lands, these two modules give way to its functions.

pub mod canvas;
pub mod feedback;
pub mod scene;
pub mod thumb;
pub mod tracker;
pub mod unreal;
