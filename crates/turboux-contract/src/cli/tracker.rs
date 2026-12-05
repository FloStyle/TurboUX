//! `tracker`: one HTML page with the integration status of each screen, and its data as JSON.

use std::collections::HashMap;
use std::io::Write;
use std::time::Instant;

use turboux_core::json::Json;
use turboux_core::model::capture::Geometry;
use turboux_core::storage::FolderStore;
use turboux_core::validate::{MAX_AUTHORED_FILE, MAX_TOOL_FILE};

use super::flow::{base_name, short_date};
use super::{fail, log, write_out, Args, CliResult, Context, ExitCode};
use crate::feedback::{merge_feedback, read_feedback_files, validate_feedback};
use crate::flow::{check, default_state, golden_images, load_flow};
use crate::jsonv::{self, get_list, truthy, Obj};
use crate::project::{latin1, read_rel, Project, MAX_SOURCE_FILE};
use crate::tracker::{
    build_tracker, compile_provenance, latest_revision, measure_screens, source_asset_refs,
    tracker_page, PageMeta, TrackerInput, TrackerMap,
};

/// Usage text of the command.
pub const USAGE: &str = "tux tracker --project <dir> [--golden <golden dir>] [--lint <findings.json>] --out <file.html> [--json <file>]";

/// Runs `tracker` with the process context.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult {
    run_in(&Context::process(), args, out)
}

/// Contracts per screen (`loadContracts`): `{ revision, date, elements, states }`.
pub fn load_contracts(project: &Project) -> crate::Result<Vec<(String, Json)>> {
    let mut out: Vec<(String, Json)> = Vec::new();
    for sc in project.dirs("screens")? {
        let latest = project.read_json_quiet(&format!("screens/{sc}/latest.json"));
        let Some(rev) = latest_revision(latest.as_ref()) else {
            continue;
        };
        let c = project.read_json_quiet(&format!(
            "screens/{sc}/rev-{}/contract.json",
            crate::js::num(rev)
        ));
        let key = c
            .as_ref()
            .and_then(|c| c.get("screen"))
            .filter(|v| truthy(Some(v)))
            .map_or_else(|| sc.clone(), |v| jsonv::js_string(Some(v)));
        let date = c
            .as_ref()
            .and_then(|c| c.get("date"))
            .filter(|v| truthy(Some(v)))
            .or_else(|| {
                latest
                    .as_ref()
                    .and_then(|l| l.get("date"))
                    .filter(|v| truthy(Some(v)))
            })
            .cloned()
            .unwrap_or(Json::Null);
        let count = |k: &str| {
            c.as_ref()
                .and_then(|c| c.get(k))
                .and_then(Json::as_array)
                .map_or(Json::Null, |a| jsonv::int(a.len()))
        };
        let v = Obj::new()
            .set("revision", jsonv::num(rev))
            .set("date", date)
            .set("elements", count("elements"))
            .set("states", count("states"))
            .build();
        match out.iter_mut().find(|x| x.0 == key) {
            Some(slot) => slot.1 = v,
            None => out.push((key, v)),
        }
    }
    Ok(out)
}

/// Runs `tracker` in a context.
#[allow(clippy::too_many_lines)]
pub fn run_in(ctx: &Context<'_>, args: &[String], out: &mut dyn Write) -> CliResult {
    let a = Args::parse(args);
    let Some(p) = a.text("project") else {
        return fail(format!("--project <dir> is required. {USAGE}"));
    };
    let Some(o) = a.text("out") else {
        return fail(format!("--out <file.html> is required. {USAGE}"));
    };
    let project = Project::open(&ctx.path(p))?;
    let html_path = ctx.path(o);
    let json_path = a.text("json").map_or_else(
        || {
            html_path
                .parent()
                .map_or_else(|| ctx.path("tracker.json"), |d| d.join("tracker.json"))
        },
        |j| ctx.path(j),
    );
    let golden_dir = a.text("golden").map(|g| ctx.path(g));
    if let Some(g) = &golden_dir {
        if !g.exists() {
            return fail(format!("golden folder not found: {}", g.display()));
        }
    }
    let lint_file = a.text("lint").map(|l| ctx.path(l));
    if let Some(l) = &lint_file {
        if !l.exists() {
            return fail(format!("lint file not found: {}", l.display()));
        }
    }
    let t0 = Instant::now();
    let f = load_flow(&project)?;
    let c = check(&f);
    if !c.errors.is_empty() {
        return fail(format!("flow.json: {}", c.errors.join("; ")));
    }
    let status = project.read_json("tracker/status.json", MAX_AUTHORED_FILE)?;
    if status.is_none() {
        log(
            out,
            "note: no tracker/status.json; evidence and notes are empty",
        )?;
    }
    let mut maps: Vec<TrackerMap> = Vec::new();
    for file in project.files(project.ids_dir())? {
        if !file.ends_with(".json") {
            continue;
        }
        let Some(v) =
            project.read_json(&format!("{}/{file}", project.ids_dir()), MAX_AUTHORED_FILE)?
        else {
            continue;
        };
        let list = match v {
            Json::Array(a) => a,
            other => vec![other],
        };
        for m in list {
            maps.push(TrackerMap {
                screen: m.get("screen").and_then(Json::as_str).map(str::to_owned),
                elements: get_list(&m, "elements")
                    .iter()
                    .map(|e| {
                        (
                            jsonv::js_string(e.get("id")),
                            jsonv::js_string(e.get("selector")),
                        )
                    })
                    .collect(),
            });
        }
    }
    let provenance = project.read_json(project.provenance_file(), MAX_AUTHORED_FILE)?;
    if provenance.is_none() {
        log(out, "note: no provenance.json")?;
    }
    let store = match &golden_dir {
        Some(g) => Some(FolderStore::open(g)?),
        None => None,
    };
    let mut geoms: HashMap<String, Vec<turboux_core::model::capture::GeomElement>> = HashMap::new();
    let mut state_keys: Vec<(String, String)> = Vec::new();
    let golden_index = match &store {
        Some(st) => crate::project::read_json_rel(st, "index.json", MAX_TOOL_FILE)?,
        None => None,
    };
    if let Some(st) = &store {
        for s in &f.states.states {
            let id = s.id.to_string();
            let Some(bytes) = read_rel(st, &format!("{id}.geom.json"), MAX_TOOL_FILE)? else {
                continue;
            };
            let g: Geometry = turboux_core::json::parse_typed(&bytes, MAX_TOOL_FILE, &id)?;
            if let Some(k) = g.state_key.filter(|k| !k.is_empty()) {
                state_keys.push((id.clone(), k));
            }
            geoms.insert(id, g.elements);
        }
    }
    let stage = Some(project.stage());
    let rules = compile_provenance(provenance.as_ref());
    let screen_states: Vec<(String, Vec<String>)> = f
        .doc
        .value
        .screens
        .iter()
        .map(|s| {
            (
                s.id.to_string(),
                crate::flow::screen_states(&c, s.id.as_str()).to_vec(),
            )
        })
        .collect();
    let measures = measure_screens(&screen_states, &geoms, &rules, &maps, stage);
    let mut texts: Vec<(String, String)> = Vec::new();
    for d in ["styles", "modules"] {
        for x in project.files(d)? {
            if let Some(b) = project.read(&format!("{d}/{x}"), MAX_SOURCE_FILE)? {
                texts.push((format!("{d}/{x}"), crate::project::utf8(&b)));
            }
        }
    }
    let _ = latin1;
    let dirs: Vec<String> = match project
        .manifest
        .source
        .get("assetDirs")
        .and_then(Json::as_array)
    {
        Some(a) => a.iter().map(|x| jsonv::js_string(Some(x))).collect(),
        None => ["img", "fonts", "video", "vendor"]
            .iter()
            .map(|x| (*x).to_owned())
            .collect(),
    };
    let source_refs = source_asset_refs(&texts, &dirs);
    let contracts = load_contracts(&project)?;
    let lint = match &lint_file {
        Some(l) => Some(crate::freeze::read_outside(l, MAX_TOOL_FILE)?),
        None => None,
    };
    let files = read_feedback_files(&project)?;
    let bad: Vec<String> = files
        .iter()
        .filter(|x| {
            x.doc
                .as_ref()
                .is_none_or(|d| !validate_feedback(d).is_empty())
        })
        .map(|x| x.file.clone())
        .collect();
    let comments = merge_feedback(&files);
    let mut pobj = Obj::new();
    for k in ["id", "title"] {
        if let Some(v) = project.manifest.source.get(k) {
            pobj.put(k, v.clone());
        }
    }
    let mut tr = build_tracker(&TrackerInput {
        project: pobj.build(),
        flow: &f,
        check: &c,
        status: status.as_ref(),
        maps: &maps,
        rules: &rules,
        measures: &measures,
        contracts: &contracts,
        lint: lint.as_ref(),
        comments: &comments,
        golden_index: golden_index.as_ref(),
        source_refs: &source_refs,
        state_keys: &state_keys,
    });
    let mut warns: Vec<Json> = c
        .warnings
        .iter()
        .map(|w| jsonv::s(&format!("flow: {w}")))
        .chain(
            bad.iter()
                .map(|b| jsonv::s(&format!("feedback/{b}: not a valid feedback file, skipped"))),
        )
        .collect();
    warns.extend(get_list(&tr, "warnings").iter().cloned());
    let golden_name = golden_dir.as_deref().map(base_name);
    if let Some(m) = tr.as_object_mut() {
        m.insert("warnings".into(), Json::Array(warns));
        m.insert(
            "inputs".into(),
            Obj::new()
                .set("golden", jsonv::opt_s(golden_name.as_deref()))
                .set(
                    "lint",
                    jsonv::opt_s(
                        lint_file
                            .as_ref()
                            .map(|l| l.display().to_string())
                            .as_deref(),
                    ),
                )
                .set(
                    "status",
                    jsonv::opt_s(status.as_ref().map(|_| "tracker/status.json")),
                )
                .set("contracts", jsonv::int(contracts.len()))
                .build(),
        );
    }
    let pics: Vec<String> = f
        .doc
        .value
        .screens
        .iter()
        .filter_map(|s| default_state(&f.doc.value, &c, s.id.as_str()).map(str::to_owned))
        .collect();
    let cache = html_path.parent().map(|d| d.join(".thumbs"));
    let mut lines = Vec::new();
    let images = golden_images(store.as_ref(), &pics, cache.as_deref(), &mut |l| {
        lines.push(l.to_owned());
    })?;
    for l in &lines {
        log(out, l)?;
    }
    let now = ctx.now();
    let date = short_date(&now);
    let lint_name = lint_file.as_deref().map(base_name);
    let groups = f
        .doc
        .source
        .get("groups")
        .filter(|v| truthy(Some(v)))
        .cloned()
        .unwrap_or(Json::Array(Vec::new()));
    let html = tracker_page(
        &tr,
        &groups,
        &images,
        &PageMeta {
            title: project.title(),
            date: &date,
            golden: golden_name.as_deref(),
            lint: lint_name.as_deref(),
            status: status.as_ref().map(|_| "tracker/status.json"),
        },
    );
    write_out(&html_path, html.as_bytes())?;
    let doc = crate::contract::spread(&tr, Some(&Obj::new().set("date", jsonv::s(&now)).build()));
    write_out(&json_path, jsonv::pretty(&doc, 2).as_bytes())?;
    for w in get_list(&tr, "warnings") {
        log(out, &format!("warning: {}", jsonv::js_string(Some(w))))?;
    }
    let tt = tr.get("totals");
    let g = |k: &str| jsonv::js_string(tt.and_then(|x| x.get(k)));
    let g2 =
        |k: &str, k2: &str| jsonv::js_string(tt.and_then(|x| x.get(k)).and_then(|x| x.get(k2)));
    log(
        out,
        &format!(
            "tracker: {} screens, {} states, {} IDs, {} contracts, {} open comments, {} open issues, {} provenance rules to review",
            g("screens"),
            g("states"),
            g("ids"),
            g("contracts"),
            g2("comments", "open"),
            g2("issues", "open"),
            get_list(&tr, "review").len()
        ),
    )?;
    #[allow(clippy::cast_precision_loss)]
    let mb = html.len() as f64 / 1_048_576.0;
    log(
        out,
        &format!(
            "written {} ({mb:.2} MB) and {} ({:.1} s)",
            html_path.display(),
            json_path.display(),
            t0.elapsed().as_secs_f64()
        ),
    )?;
    Ok(ExitCode(0))
}
