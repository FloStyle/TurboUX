//! Fixed names of the project files (relative to the project folder), and the names that
//! include an identifier. A name never comes from a request body: the service builds it here
//! from checked IDs.

use super::path::ProjectPath;
use crate::error::CoreResult;
use crate::ids::{ItemName, ScreenId, StateId};

/// Project manifest.
pub const PROJECT: &str = "project.json";
/// Screen flow.
pub const FLOW: &str = "flow.json";
/// Default states file (`project.json` `states` can rename it).
pub const STATES: &str = "states.json";
/// Default ID map folder (`project.json` `ids`).
pub const IDS: &str = "ids";
/// Default provenance file (`project.json` `provenance`).
pub const PROVENANCE: &str = "provenance.json";
/// Default rules folder (`project.json` `rules`).
pub const RULES: &str = "rules";
/// Override records.
pub const OVERRIDES: &str = "overrides.json";
/// Comments written by the service.
pub const FEEDBACK: &str = "feedback/comments.json";
/// Folder of the feedback files (service file and imported files).
pub const FEEDBACK_DIR: &str = "feedback";
/// Authored tracker status.
pub const TRACKER: &str = "tracker/status.json";
/// Token registry.
pub const TOKENS: &str = "tokens/tokens.json";
/// Component registry.
pub const COMPONENTS: &str = "components/components.json";
/// Game bindings.
pub const BINDINGS: &str = "bindings/unreal.json";
/// Lint decisions (under the default rules folder).
pub const DECISIONS: &str = "rules/decisions.json";
/// Lint baseline (under the default rules folder).
pub const LINT_BASELINE: &str = "rules/lint-baseline.json";
/// Split group rules.
pub const SPLIT_GROUPS: &str = "split.groups.json";
/// Journal of the writes.
pub const JOURNAL: &str = "journal.jsonl";
/// Golden set folder.
pub const GOLDEN: &str = "golden";
/// Golden index.
pub const GOLDEN_INDEX: &str = "golden/index.json";
/// Work folder of the service.
pub const WORK: &str = ".turboux";
/// Last job per type.
pub const JOBS: &str = ".turboux/jobs.json";
/// Last lint findings.
pub const LINT_FINDINGS: &str = ".turboux/lint/findings.json";
/// Unreal index.
pub const UNREAL_INDEX: &str = ".turboux/unreal-index.json";

/// A fixed name as a checked path.
pub fn fixed(name: &str) -> CoreResult<ProjectPath> {
    ProjectPath::new(name)
}

/// `golden/<state>.geom.json`.
pub fn geometry(state: &StateId) -> CoreResult<ProjectPath> {
    ProjectPath::new(&format!("golden/{state}.geom.json"))
}

/// `golden/<state>.png`.
pub fn golden_picture(state: &StateId) -> CoreResult<ProjectPath> {
    ProjectPath::new(&format!("golden/{state}.png"))
}

/// `screens/<screen>/screen.json`.
pub fn screen_spec(screen: &ScreenId) -> CoreResult<ProjectPath> {
    ProjectPath::new(&format!("screens/{screen}/screen.json"))
}

/// `screens/<screen>/latest.json`.
pub fn contract_latest(screen: &ScreenId) -> CoreResult<ProjectPath> {
    ProjectPath::new(&format!("screens/{screen}/latest.json"))
}

/// `screens/<screen>/rev-<N>/contract.json` (N from 1).
pub fn contract(screen: &ScreenId, revision: u64) -> CoreResult<ProjectPath> {
    ProjectPath::new(&format!("screens/{screen}/rev-{revision}/contract.json"))
}

/// `screens/<screen>/rev-<N>/pack.md`.
pub fn pack(screen: &ScreenId, revision: u64) -> CoreResult<ProjectPath> {
    ProjectPath::new(&format!("screens/{screen}/rev-{revision}/pack.md"))
}

/// `concepts/<screen>/<concept>/concept.json`.
pub fn concept(screen: &ScreenId, concept: &ItemName) -> CoreResult<ProjectPath> {
    ProjectPath::new(&format!("concepts/{screen}/{concept}/concept.json"))
}

/// A file of a concept folder (`image.png`, `image.jpg`, `layers.json`).
pub fn concept_file(screen: &ScreenId, concept: &ItemName, file: &str) -> CoreResult<ProjectPath> {
    ProjectPath::new(&format!("concepts/{screen}/{concept}/{file}"))
}

/// `intake/<name>/intake.json`.
pub fn intake(name: &ItemName) -> CoreResult<ProjectPath> {
    ProjectPath::new(&format!("intake/{name}/intake.json"))
}

/// `intake/<name>/page.html` (untrusted bytes).
pub fn intake_page(name: &ItemName) -> CoreResult<ProjectPath> {
    ProjectPath::new(&format!("intake/{name}/page.html"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_fixed_name_passes_the_path_rules() {
        for name in [
            PROJECT,
            FLOW,
            STATES,
            IDS,
            PROVENANCE,
            RULES,
            OVERRIDES,
            FEEDBACK,
            FEEDBACK_DIR,
            TRACKER,
            TOKENS,
            COMPONENTS,
            BINDINGS,
            DECISIONS,
            LINT_BASELINE,
            SPLIT_GROUPS,
            JOURNAL,
            GOLDEN,
            GOLDEN_INDEX,
            WORK,
            JOBS,
            LINT_FINDINGS,
            UNREAL_INDEX,
        ] {
            assert!(fixed(name).is_ok(), "{name}");
        }
        let s = ScreenId::new("shop").unwrap();
        assert_eq!(
            contract(&s, 2).unwrap().as_str(),
            "screens/shop/rev-2/contract.json"
        );
    }
}
