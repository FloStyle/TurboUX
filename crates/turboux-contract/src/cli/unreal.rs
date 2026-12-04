//! `unreal`: read-only game index, binding resolution, search, provenance plan.

use std::io::Write;

use super::{fail, log, project_of, write_out, Args, CliResult, Context, ExitCode};
use crate::jsonv::{self};
use crate::unreal::{
    build_index, game_config, load_index, provenance_plan, resolve_bindings, resolve_lines,
    search_index, INDEX_FILE,
};

/// Usage text of the command.
pub const USAGE: &str = "tux unreal index --project <dir>
  Reads project.json \"game\" { root, content: [..], source: [..], assetPrefixes: [..], skipDirs?: [..] }.
  Writes <project>/.turboux/unreal-index.json: .uasset file names with a listed prefix (name, path,
  modified, size; the file content is never opened) and UCLASS / USTRUCT / UENUM / UINTERFACE declarations of the headers.
tux unreal resolve --project <dir> [--json <file>]
  Resolves bindings/unreal.json and the \"native\" names of tracker/status.json: found, missing, ambiguous.
tux unreal search --project <dir> --query <text> [--limit 50]
tux unreal provenance-plan --project <dir> --out <file.json>
  For each provenance key bound to a game asset (bindings \"assets\"), the metadata tags to set in the game.";

/// Runs `unreal` with the process context.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult {
    run_in(&Context::process(), args, out)
}

/// Runs `unreal` in a context.
pub fn run_in(ctx: &Context<'_>, args: &[String], out: &mut dyn Write) -> CliResult {
    let a = Args::parse(args);
    if a.text("project").is_none() {
        log(out, USAGE)?;
        return fail("--project <dir> is required");
    }
    let project = project_of(ctx, &a)?;
    match a.arg(0) {
        Some("index") => {
            let Some(cfg) = game_config(&project) else {
                return fail(
                    "project.json has no \"game\" { root, content, source, assetPrefixes }",
                );
            };
            let doc = build_index(&cfg, &ctx.cwd, &ctx.now())?;
            let file = project
                .dir
                .join(INDEX_FILE.replace('/', std::path::MAIN_SEPARATOR_STR));
            let text = jsonv::ascii_json(&doc, 1);
            let rel = turboux_core::storage::ProjectPath::new(INDEX_FILE)?;
            turboux_core::storage::ProjectStore::write_blob(
                &project.store,
                &rel,
                text.as_bytes(),
                turboux_core::validate::MAX_TOOL_FILE,
            )?;
            let st = doc.get("stats");
            let g = |k: &str| jsonv::js_string(st.and_then(|x| x.get(k)));
            log(
                out,
                &format!(
                    "unreal index: {} assets (of {} .uasset files), {} classes ({} headers), {} ms",
                    g("assets"),
                    g("assetFilesSeen"),
                    g("classes"),
                    g("headersSeen"),
                    g("ms")
                ),
            )?;
            #[allow(clippy::cast_precision_loss)]
            let mb = text.len() as f64 / 1_048_576.0;
            log(out, &format!("  -> {} ({mb:.2} MB)", file.display()))?;
            Ok(ExitCode(0))
        }
        Some("resolve") => {
            let index = load_index(&project)?;
            let r = resolve_bindings(&project, index.as_ref(), None, None);
            if index.is_none() {
                log(out, "no index: run \"tux unreal index\" first")?;
            }
            for l in resolve_lines(&r) {
                log(out, &l)?;
            }
            if let Some(j) = a.text("json") {
                write_out(&ctx.path(j), jsonv::ascii_json(&r.0, 1).as_bytes())?;
            }
            Ok(ExitCode(0))
        }
        Some("search") => {
            let Some(index) = load_index(&project)? else {
                return fail("no index: run \"tux unreal index\" first");
            };
            let limit = if a.truthy("limit") {
                a.number("limit").unwrap_or(50.0)
            } else {
                50.0
            };
            for x in search_index(&index, a.text("query").unwrap_or(""), limit) {
                let kind = jsonv::js_string(x.get("kind"));
                let place = if jsonv::truthy(x.get("path")) {
                    jsonv::js_string(x.get("path"))
                } else {
                    format!(
                        "{}:{}",
                        jsonv::js_string(x.get("file")),
                        jsonv::js_string(x.get("line"))
                    )
                };
                log(
                    out,
                    &format!(
                        "{} {}  {place}",
                        crate::js::pad_end(&kind, 6),
                        jsonv::js_string(x.get("name"))
                    ),
                )?;
            }
            Ok(ExitCode(0))
        }
        Some("provenance-plan") => {
            let Some(o) = a.text("out") else {
                return fail("--out <file.json> is required");
            };
            let index = load_index(&project)?;
            let plan = provenance_plan(&project, index.as_ref(), &ctx.now());
            let path = ctx.path(o);
            write_out(&path, jsonv::ascii_json(&plan, 1).as_bytes())?;
            let sum = plan.get("summary");
            log(
                out,
                &format!(
                    "provenance plan: {} item(s), {} resolved in the index -> {}",
                    jsonv::js_string(sum.and_then(|x| x.get("items"))),
                    jsonv::js_string(sum.and_then(|x| x.get("found"))),
                    path.display()
                ),
            )?;
            Ok(ExitCode(0))
        }
        Some(other) => {
            log(out, USAGE)?;
            fail(format!("unknown subcommand \"{other}\""))
        }
        None => {
            log(out, USAGE)?;
            Ok(ExitCode(2))
        }
    }
}
