//! Job arguments (`planJob` of `server/live-jobs.js`, the argument part only). A client gives a
//! job type and a small object; this module turns it into [`JobArgs`] or refuses it. The paths
//! and command lines are the job runner's work.

use std::collections::HashSet;

use crate::error::{CoreError, CoreResult};
use crate::ids::{ItemName, RecordId, ScreenId};
use crate::json::{Json, ObjectMap};
use crate::model::service::{JobArgs, JobType};

/// Facts of the project that the argument checks need.
#[derive(Clone, Debug, Default)]
pub struct JobContext<'a> {
    /// Screen IDs of `flow.json`.
    pub screens: Option<&'a HashSet<String>>,
    /// IDs of the override records of `overrides.json`.
    pub override_ids: Option<&'a HashSet<String>>,
    /// Intake page names that have an uploaded `page.html`.
    pub intake_pages: Option<&'a HashSet<String>>,
    /// Concepts that exist, as `<screen>/<conceptId>`.
    pub concepts: Option<&'a HashSet<String>>,
    /// True when `project.json` has `game.root`.
    pub has_game_root: bool,
    /// True when `project.json` `source.path` is an absolute path of an `.html` or `.htm` page.
    pub has_source_path: bool,
}

fn check(ok: bool, message: &str) -> CoreResult<()> {
    if ok {
        Ok(())
    } else {
        Err(CoreError::invalid("args", message))
    }
}

fn only_keys(args: &ObjectMap, keys: &[&str]) -> CoreResult<()> {
    for k in args.keys() {
        if !keys.contains(&k.as_ref()) {
            let allowed = if keys.is_empty() {
                "none".to_owned()
            } else {
                keys.join(", ")
            };
            return Err(CoreError::invalid(
                format!("args.{k}"),
                format!("is not allowed for this job (allowed: {allowed})"),
            ));
        }
    }
    Ok(())
}

fn flag(args: &ObjectMap, name: &str) -> CoreResult<bool> {
    match args.get(name) {
        None => Ok(false),
        Some(Json::Bool(b)) => Ok(*b),
        Some(_) => Err(CoreError::invalid(
            format!("args.{name}"),
            "must be a boolean",
        )),
    }
}

fn in_set(set: Option<&HashSet<String>>, value: &str) -> bool {
    set.is_some_and(|s| s.contains(value))
}

/// `^[A-Za-z0-9._*-]{1,120}(,[A-Za-z0-9._*-]{1,120}){0,63}$`.
fn is_state_filter(s: &str) -> bool {
    let parts: Vec<&str> = s.split(',').collect();
    parts.len() <= 64
        && parts.iter().all(|p| {
            (1..=120).contains(&p.len())
                && p.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._*-".contains(&c))
        })
}

/// Checks the arguments of a job type.
// One arm per job type, in the order of the reference: splitting it would hide the table.
#[allow(clippy::too_many_lines)]
pub fn job_args(kind: JobType, args: &ObjectMap, ctx: &JobContext<'_>) -> CoreResult<JobArgs> {
    let screen_arg = |args: &ObjectMap| -> CoreResult<ScreenId> {
        let s = args.get("screen").and_then(Json::as_str).unwrap_or("");
        check(
            in_set(ctx.screens, s),
            "args.screen must be a screen of flow.json",
        )?;
        ScreenId::new(s)
    };
    Ok(match kind {
        JobType::Lint => {
            only_keys(args, &[])?;
            JobArgs::Lint
        }
        JobType::Flow => {
            only_keys(args, &[])?;
            JobArgs::Flow
        }
        JobType::Tracker => {
            only_keys(args, &[])?;
            JobArgs::Tracker
        }
        JobType::Tokens => {
            only_keys(args, &[])?;
            JobArgs::Tokens
        }
        JobType::Components => {
            only_keys(args, &[])?;
            JobArgs::Components
        }
        JobType::ProvenanceFill => {
            only_keys(args, &[])?;
            JobArgs::ProvenanceFill
        }
        JobType::Kit => {
            only_keys(args, &[])?;
            JobArgs::Kit
        }
        JobType::PublishPage => {
            only_keys(args, &[])?;
            JobArgs::PublishPage
        }
        JobType::UnrealIndex => {
            only_keys(args, &[])?;
            check(
                ctx.has_game_root,
                "project.json game.root is not set: the Unreal index needs the game root",
            )?;
            JobArgs::UnrealIndex
        }
        JobType::Sync => {
            only_keys(args, &[])?;
            check(
                ctx.has_source_path,
                "project.json source.path must be the absolute path of the followed page (.html)",
            )?;
            JobArgs::Sync
        }
        JobType::Freeze => {
            only_keys(args, &["screen", "note"])?;
            let screen = screen_arg(args)?;
            let note = match args.get("note") {
                None => None,
                Some(Json::String(n))
                    if crate::json::js_len(n) <= 300 && !n.contains(['\r', '\n']) =>
                {
                    Some(n.to_string())
                }
                Some(_) => {
                    return Err(CoreError::invalid(
                        "args.note",
                        "must be one line of up to 300 characters",
                    ))
                }
            };
            JobArgs::Freeze { screen, note }
        }
        JobType::Export => {
            only_keys(args, &["lite"])?;
            JobArgs::Export {
                lite: flag(args, "lite")?,
            }
        }
        JobType::Golden => {
            only_keys(args, &["only"])?;
            let only = match args.get("only") {
                None => None,
                Some(Json::String(s)) if is_state_filter(s) => Some(s.to_string()),
                Some(_) => {
                    return Err(CoreError::invalid(
                        "args.only",
                        "must be a comma list of state IDs or prefix* patterns",
                    ))
                }
            };
            JobArgs::Golden { only }
        }
        JobType::IntakeCheck => {
            only_keys(args, &["name"])?;
            let name = args.get("name").and_then(Json::as_str).unwrap_or("");
            check(
                ItemName::is_valid(name) && in_set(ctx.intake_pages, name),
                "args.name must be the name of an uploaded intake page",
            )?;
            JobArgs::IntakeCheck {
                name: ItemName::new(name)?,
            }
        }
        JobType::ConceptDiff => {
            only_keys(args, &["screen", "concept", "propose"])?;
            let screen = screen_arg(args)?;
            let concept = args.get("concept").and_then(Json::as_str).unwrap_or("");
            check(
                ItemName::is_valid(concept) && in_set(ctx.concepts, &format!("{screen}/{concept}")),
                "args.concept must be a concept of this screen",
            )?;
            JobArgs::ConceptDiff {
                screen,
                concept: ItemName::new(concept)?,
                propose: flag(args, "propose")?,
            }
        }
        JobType::OverridesVerify => {
            only_keys(args, &["records", "close"])?;
            let list = args.get("records").and_then(Json::as_array);
            let ids: Option<Vec<RecordId>> =
                list.filter(|l| (1..=50).contains(&l.len())).and_then(|l| {
                    l.iter()
                        .map(|r| r.as_str().and_then(|s| RecordId::new(s).ok()))
                        .collect()
                });
            let Some(ids) = ids else {
                return Err(CoreError::invalid(
                    "args.records",
                    "must be a list of 1 to 50 override record IDs",
                ));
            };
            let unknown: Vec<&str> = ids
                .iter()
                .map(RecordId::as_str)
                .filter(|r| !in_set(ctx.override_ids, r))
                .collect();
            if !unknown.is_empty() {
                let text: String = unknown.join(", ").chars().take(200).collect();
                return Err(CoreError::invalid(
                    "args.records",
                    format!("unknown override record {text}"),
                ));
            }
            JobArgs::OverridesVerify {
                records: ids,
                close: flag(args, "close")?,
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    fn args(text: &str) -> ObjectMap {
        parse(text.as_bytes(), 4096, "args")
            .unwrap()
            .as_object()
            .cloned()
            .unwrap()
    }

    #[test]
    fn args_are_checked() {
        let screens: HashSet<String> = ["shop".to_owned()].into_iter().collect();
        let ctx = JobContext {
            screens: Some(&screens),
            ..JobContext::default()
        };
        assert!(job_args(JobType::Lint, &args("{}"), &ctx).is_ok());
        assert!(job_args(JobType::Lint, &args(r#"{"x":1}"#), &ctx).is_err());
        assert!(job_args(
            JobType::Freeze,
            &args(r#"{"screen":"shop","note":"ok"}"#),
            &ctx
        )
        .is_ok());
        assert!(job_args(
            JobType::Freeze,
            &args(r#"{"screen":"shop","note":"a\nb"}"#),
            &ctx
        )
        .is_err());
        assert!(job_args(JobType::Freeze, &args(r#"{"screen":"../x"}"#), &ctx).is_err());
        assert!(job_args(
            JobType::Golden,
            &args(r#"{"only":"home.*,shop.main"}"#),
            &ctx
        )
        .is_ok());
        assert!(job_args(JobType::Golden, &args(r#"{"only":"a;rm -rf"}"#), &ctx).is_err());
        assert!(job_args(JobType::Export, &args(r#"{"lite":"yes"}"#), &ctx).is_err());
        assert!(job_args(JobType::UnrealIndex, &args("{}"), &ctx).is_err());
        assert!(job_args(
            JobType::OverridesVerify,
            &args(r#"{"records":["o-12345678"]}"#),
            &ctx
        )
        .is_err());
    }
}
