//! `scene`: the frozen contract of a screen as a scene document.

use std::io::Write;

use turboux_core::json::Json;

use super::{fail, log, write_out, Args, CliResult, Context, ExitCode};
use crate::freeze::{load_contract, screen_ok};
use crate::jsonv::{self, num, Obj};
use crate::project::Project;
use crate::scene::{contract_to_scene, count_nodes, token_map, validate_scene, SceneOptions};

/// Usage text of the command.
pub const USAGE: &str = "tux scene --project <dir> --screen <id> [--rev N] [--state <state id>] --out <file.json>
  Reads <project>/screens/<screen>/rev-<N>/contract.json (default: latest.json). One frame, one node per
  visible element instance of the state (default: the first state of the contract), nested by element ID.";

/// Runs `scene` with the process context.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult {
    run_in(&Context::process(), args, out)
}

/// Runs `scene` in a context.
pub fn run_in(ctx: &Context<'_>, args: &[String], out: &mut dyn Write) -> CliResult {
    let a = Args::parse(args);
    for k in ["project", "screen", "out"] {
        if a.text(k).is_none() {
            log(out, USAGE)?;
            return fail(format!("--{k} is required"));
        }
    }
    let screen = a.text("screen").unwrap_or("");
    if !screen_ok(screen) {
        return fail("bad --screen");
    }
    let project = Project::open(&ctx.path(a.text("project").unwrap_or("")))?;
    let contract = load_contract(&project, screen, a.number("rev"))?;
    let title = project.flow_quiet().and_then(|f| {
        f.value
            .screens
            .iter()
            .find(|s| s.id.as_str() == screen)
            .and_then(|s| s.title.clone())
            .filter(|t| !t.is_empty())
    });
    let stage = &project.m().stage;
    let dim = |v: Option<f64>, d: f64| v.filter(|x| *x != 0.0 && !x.is_nan()).unwrap_or(d);
    let viewport = Obj::new()
        .set("width", num(dim(stage.design_width, 1920.0)))
        .set("height", num(dim(stage.design_height, 1080.0)))
        .set("safeArea", num(0.06))
        .build();
    let registry = project.read_json_quiet("tokens/tokens.json");
    let tokens = token_map(registry.as_ref());
    let scene = contract_to_scene(
        &contract,
        &SceneOptions {
            project_id: project.id(),
            state: a.text("state"),
            viewport,
            tokens,
            title: title.as_deref(),
        },
    )?;
    let errs = validate_scene(&scene);
    if !errs.is_empty() {
        return fail(format!("scene is not valid:\n  {}", errs.join("\n  ")));
    }
    let path = ctx.path(a.text("out").unwrap_or(""));
    write_out(&path, jsonv::ascii_json(&scene, 1).as_bytes())?;
    let tokens_n = scene
        .get("tokens")
        .and_then(Json::as_object)
        .map_or(0, turboux_core::json::OrderedMap::len);
    log(
        out,
        &format!(
            "scene {screen} rev {}, state {}: {} nodes, {tokens_n} tokens -> {}",
            jsonv::js_string(contract.get("revision")),
            jsonv::js_string(scene.get("source").and_then(|x| x.get("state"))),
            count_nodes(&scene),
            path.display()
        ),
    )?;
    Ok(ExitCode(0))
}
