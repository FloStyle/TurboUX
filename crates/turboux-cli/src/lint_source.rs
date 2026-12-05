//! The lint engine of `turboux-lint` as the lint source of `freeze` (`turboux-contract`).
//!
//! The reference `freeze` calls `lintProject({ projectDir, goldenDir })` and counts the
//! findings of the states of the screen. The contract crate cannot depend on the lint crate (it
//! takes a [`LintSource`]), so the binary joins the two here.

use turboux_contract::freeze::LintSource;
use turboux_contract::project::{Golden, Project};
use turboux_core::json::Json;
use turboux_lint::engine::{lint_project, LintOptions};

/// Runs every lint rule over the project and the golden set, with the project baseline and
/// decisions, as `lintProject` does.
#[derive(Clone, Copy, Debug, Default)]
pub struct EngineLint;

impl LintSource for EngineLint {
    /// Fails when the lint engine fails (a project file that is not valid, a bad baseline):
    /// the reference `freeze` stops on the same errors.
    fn findings(&self, project: &Project, golden: &Golden) -> turboux_contract::Result<Vec<Json>> {
        let run = lint_project(&LintOptions {
            project_dir: &project.dir,
            golden_dir: Some(&golden.dir),
            only: Vec::new(),
            baseline_file: None,
            threads: 0,
        })
        .map_err(|e| turboux_contract::Error::fail(format!("lint: {e}")))?;
        Ok(run
            .findings
            .iter()
            .map(turboux_lint::engine::Finding::to_json)
            .collect())
    }
}
