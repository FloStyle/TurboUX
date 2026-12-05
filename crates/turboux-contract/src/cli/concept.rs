//! `concept diff`: map the layers of a concept to the elements of its screen.

use std::io::Write;

use turboux_core::json::Json;

use super::{fail, log, write_out, Args, CliResult, Context, ExitCode};
use crate::concept::{
    diff_concept, load_concept, propose_records, read_geometry, screen_elements, write_proposals,
    ProposeInput,
};
use crate::freeze::load_contract;
use crate::js::fmt_rect;
use crate::jsonv::{self, int, s, truthy, Obj};
use crate::project::Project;
use crate::scene::flatten_scene;

/// Usage text of the command.
pub const USAGE: &str = "tux concept diff --project <dir> --screen <id> --concept <id> [--golden <dir>] [--state <id>]
    [--min-iou 0.3] [--json <file>] [--propose]
  Reads <project>/concepts/<screen>/<concept>/concept.json and its layer file (turboui-scene v1).
  Elements: the visible element instances of the state (concept.state, else the first contract state),
  from the golden geometry (--golden, default <project>/golden) or else the latest contract.
  Output: matched pairs with their delta [dx, dy, dw, dh], layers with no element, elements with no layer.
  --propose writes one override record per changed pair, status \"proposed\", source { concept }.";

/// Runs `concept` with the process context.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult {
    run_in(&Context::process(), args, out)
}

fn rect_of(v: Option<&Json>) -> String {
    let r = crate::contract::rect_of(v);
    fmt_rect(r.as_deref())
}

fn box_text(b: Option<&Json>) -> String {
    let g = |k: &str| b.and_then(|x| x.get(k)).and_then(Json::as_f64);
    fmt_rect(Some(&[g("x"), g("y"), g("width"), g("height")]))
}

/// Runs `concept` in a context.
#[allow(clippy::too_many_lines)]
pub fn run_in(ctx: &Context<'_>, args: &[String], out: &mut dyn Write) -> CliResult {
    let a = Args::parse(args);
    match a.arg(0) {
        Some("diff") => {}
        Some(other) => {
            log(out, USAGE)?;
            return fail(format!("unknown subcommand \"{other}\""));
        }
        None => {
            log(out, USAGE)?;
            return Ok(ExitCode(2));
        }
    }
    for k in ["project", "screen", "concept"] {
        if a.text(k).is_none() {
            log(out, USAGE)?;
            return fail(format!("--{k} is required"));
        }
    }
    let screen = a.text("screen").unwrap_or("");
    let concept_id = a.text("concept").unwrap_or("");
    let project = Project::open(&ctx.path(a.text("project").unwrap_or("")))?;
    let c = load_concept(&project, screen, concept_id)?;
    let Some(layers_doc) = &c.layers else {
        return fail("the concept has no layer file: nothing to map (a picture alone is compared by eye in the Live view)");
    };
    let contract = if crate::freeze::screen_ok(screen) {
        load_contract(&project, screen, None).ok()
    } else {
        None
    };
    let first_state = contract
        .as_ref()
        .and_then(|x| jsonv::get_list(x, "states").first())
        .map(|x| jsonv::js_string(x.get("id")));
    let state = a
        .text("state")
        .map(str::to_owned)
        .or_else(|| {
            c.concept
                .get("state")
                .filter(|v| truthy(Some(v)))
                .map(|v| jsonv::js_string(Some(v)))
        })
        .or(first_state);
    let Some(state) = state.filter(|x| !x.is_empty()) else {
        return fail("no state: give --state, set concept.state, or freeze the screen");
    };
    let golden_dir = a
        .text("golden")
        .map_or_else(|| project.dir.join("golden"), |g| ctx.path(g));
    let geom_file = golden_dir.join(format!("{state}.geom.json"));
    let geom = read_geometry(&geom_file)?;
    if geom.is_none() && contract.is_none() {
        return fail(format!(
            "no geometry {} and no contract for {screen}",
            geom_file.display()
        ));
    }
    if let (Some(ct), None) = (&contract, &geom) {
        let has = jsonv::get_list(ct, "states")
            .iter()
            .any(|x| jsonv::js_string(x.get("id")) == state);
        if !has {
            return fail(format!("state {state} is not in the contract"));
        }
    }
    let elements = screen_elements(contract.as_ref(), geom.as_ref(), &state);
    let layers = flatten_scene(layers_doc);
    let min_iou = a.number("min-iou").unwrap_or(0.3);
    let diff = diff_concept(&layers, &elements, min_iou);
    let state_key = geom
        .as_ref()
        .and_then(|g| g.state_key.clone())
        .filter(|k| !k.is_empty())
        .or_else(|| {
            contract.as_ref().and_then(|ct| {
                jsonv::get_list(ct, "states")
                    .iter()
                    .find(|x| jsonv::js_string(x.get("id")) == state)
                    .and_then(|x| x.get("stateKey"))
                    .filter(|v| truthy(Some(v)))
                    .map(|v| jsonv::js_string(Some(v)))
            })
        });
    log(
        out,
        &format!(
            "concept {concept_id} on {screen} / {state}: {} layers, {} elements",
            layers.len(),
            elements.len()
        ),
    )?;
    let changed: Vec<&Json> = diff
        .matched
        .iter()
        .filter(|m| truthy(m.get("changed")))
        .collect();
    log(
        out,
        &format!(
            "  matched {} ({} changed), layers with no element {}, elements with no layer {}",
            diff.matched.len(),
            changed.len(),
            diff.layers_only.len(),
            diff.elements_only.len()
        ),
    )?;
    for m in &changed {
        let el = m.get("element");
        let layer = m.get("layer");
        let delta: Vec<String> = m
            .get("delta")
            .and_then(Json::as_array)
            .map(|d| d.iter().map(|x| jsonv::js_string(Some(x))).collect())
            .unwrap_or_default();
        log(
            out,
            &format!(
                "  changed  {} <- \"{}\" {} -> {} delta {} ({})",
                jsonv::js_string(el.and_then(|e| e.get("nid"))),
                jsonv::js_string(layer.and_then(|l| l.get("name"))),
                rect_of(el.and_then(|e| e.get("rect"))),
                box_text(layer.and_then(|l| l.get("box"))),
                delta.join(", "),
                jsonv::js_string(m.get("by"))
            ),
        )?;
    }
    for l in &diff.layers_only {
        log(
            out,
            &format!(
                "  new layer {} \"{}\" {}",
                jsonv::js_string(l.get("id")),
                jsonv::js_string(l.get("name")),
                box_text(l.get("box"))
            ),
        )?;
    }
    for e in &diff.elements_only {
        log(
            out,
            &format!(
                "  no layer {} {}",
                jsonv::js_string(e.get("nid")),
                rect_of(e.get("rect"))
            ),
        )?;
    }
    let mut proposed: Vec<Json> = Vec::new();
    if a.truthy("propose") {
        let author = c
            .concept
            .get("author")
            .filter(|v| truthy(Some(v)))
            .map_or_else(String::new, |v| jsonv::js_string(Some(v)));
        let now = ctx.now();
        let (records, skipped) = propose_records(
            &diff,
            &ProposeInput {
                screen,
                state: &state,
                state_key: state_key.as_deref(),
                concept_id,
                author: &author,
                stage: project.stage(),
                date: &now,
            },
        );
        for (id, reason) in &skipped {
            log(out, &format!("  not proposed {id}: {reason}"))?;
        }
        if records.is_empty() {
            log(out, "  nothing to propose")?;
        } else {
            let rev = write_proposals(
                &project,
                &records,
                &format!(
                    "concept {screen}/{concept_id}: {} proposed record(s)",
                    records.len()
                ),
            )?;
            log(
                out,
                &format!(
                    "  proposed {} override record(s) -> overrides.json revision {rev}",
                    records.len()
                ),
            )?;
        }
        proposed = records
            .iter()
            .map(|r| r.get("id").cloned().unwrap_or(Json::Null))
            .collect();
    }
    if let Some(j) = a.text("json") {
        let result = Obj::new()
            .set("version", int(1))
            .set("screen", s(screen))
            .set("concept", s(concept_id))
            .set("state", s(&state))
            .set(
                "elementsFrom",
                if geom.is_some() {
                    s(&geom_file.display().to_string())
                } else {
                    s("contract")
                },
            )
            .set("matched", Json::Array(diff.matched.clone()))
            .set("layersOnly", Json::Array(diff.layers_only.clone()))
            .set("elementsOnly", Json::Array(diff.elements_only.clone()))
            .set("proposed", Json::Array(proposed))
            .build();
        write_out(&ctx.path(j), jsonv::ascii_json(&result, 1).as_bytes())?;
    }
    Ok(ExitCode(0))
}
