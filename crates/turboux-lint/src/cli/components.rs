//! `components`: derive the component registry of a project (data part).
//!
//! The reference captures the templates in a headless browser during `extract`. Here the
//! capture is another tool's job: `--templates <dir>` reads its result (`<dir>/templates.json`,
//! the object of [`crate::components::template_expression`] merged over the states), and
//! `--no-templates` keeps the templates of the previous registry as the reference does. With
//! neither flag and at least one template job, the command fails and says so. `--vocabulary`
//! merges `components/vocabulary.json` into the registry (see
//! [`crate::components::apply_vocabulary`]); the reference has no such step.

use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use turboux_core::json::{self, Json, JsonStyle};
use turboux_core::storage::ProjectStore;
use turboux_core::validate::MAX_SERVICE_FILE;

use super::{now, say, usage_fail, Args, CliError, CliResult};
use crate::components::{
    anonymous_clusters, apply_vocabulary, build_registry, mapped_components, sanitize_html,
    state_screen_map, template_jobs, RegistryInput, StyleFiles, Templates, COMPONENTS_FILE,
    MAX_TEMPLATES_FILE, NOTE, VOCABULARY_FILE,
};
use crate::error::LintError;
use crate::golden::{short_dir, Golden};
use crate::idmap::load_id_maps;
use crate::js::{self, Obj};
use crate::project::{exists, list_dir, read_json_lenient, rel, write_text, Project};

/// Usage text of the reference. The flags of this port that the reference does not have
/// (`--templates <dir>`, `--vocabulary`) are in the module doc, so the text stays equal.
pub const USAGE: &str = "tux components extract --project <dir> [--golden <dir>] [--no-templates] [--min-repeat 3] [--http-port N] [--cdp-port N]
  Writes <project>/components/components.json and components/templates/<id>.html (sanitized outer HTML
  of one instance, captured in a headless browser on the exact build). --golden defaults to <project>/golden.
tux components list --project <dir> [--status mapped|candidate]";

/// The failure of `extract` when templates must be captured and no capture result is given.
/// The `turboux` binary recognizes this text to say that the capture is not in the build.
pub const TEMPLATE_CAPTURE_NEEDED: &str = "the template capture needs a browser: give --templates <dir> with the captured templates, or --no-templates";

/// Runs `components` and gives its exit code.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult<ExitCode> {
    run_code(args, out).map(super::exit)
}

fn read_templates(dir: &Path) -> CliResult<Templates> {
    let file = dir.join("templates.json");
    let f = std::fs::File::open(&file).map_err(|e| LintError::io("read", &file, e))?;
    let mut bytes = Vec::new();
    f.take(MAX_TEMPLATES_FILE as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| LintError::io("read", &file, e))?;
    let v = json::parse(&bytes, MAX_TEMPLATES_FILE, "templates.json")?;
    Ok(Templates::from_json(&v)?)
}

fn list(project: &Project, args: &Args, out: &mut dyn Write) -> CliResult<u8> {
    let Some(reg) = read_json_lenient(&project.store, COMPONENTS_FILE, MAX_SERVICE_FILE) else {
        return Err(CliError::Fail(format!(
            "no {COMPONENTS_FILE}: run \"tux components extract\" first"
        )));
    };
    let field = |c: &Json, k: &str| {
        c.get(k)
            .map_or_else(|| "undefined".to_owned(), js::string_of)
    };
    for c in js::get_arr(&reg, "components").into_iter().flatten() {
        let status = field(c, "status");
        if args.text("status").is_some_and(|s| s != status) {
            continue;
        }
        let instances: Vec<String> = c
            .get("instances")
            .and_then(Json::as_object)
            .map(|m| {
                m.iter()
                    .map(|(s, n)| format!("{s}:{}", js::string_of(n)))
                    .collect()
            })
            .unwrap_or_default();
        say(
            out,
            &format!(
                "{} {} {}{}",
                js::pad_end(&status, 9),
                js::pad_end(&field(c, "id"), 40),
                instances.join(" "),
                if c.get("template").is_some_and(js::truthy) {
                    ""
                } else {
                    "  (no template)"
                }
            ),
        )?;
    }
    Ok(0)
}

/// Runs `components` and gives its exit code as a number.
#[allow(clippy::too_many_lines)] // The steps of the reference command, in its order.
pub fn run_code(raw: &[String], out: &mut dyn Write) -> CliResult<u8> {
    let args = Args::parse(raw);
    let sub = args.positional.first().cloned();
    let Some(dir) = args.path("project") else {
        return Err(usage_fail(out, USAGE, "--project <dir> is required"));
    };
    let project = Project::open(&dir)?;
    if sub.as_deref() == Some("list") {
        return list(&project, &args, out);
    }
    if sub.as_deref() != Some("extract") {
        let msg = sub.map_or_else(
            || "missing subcommand".to_owned(),
            |s| format!("unknown subcommand \"{s}\""),
        );
        return Err(usage_fail(out, USAGE, &msg));
    }
    let gdir = args
        .path("golden")
        .unwrap_or_else(|| project.display_path("golden"));
    let golden = Golden::open(&gdir).map_err(|_| {
        CliError::Fail(format!(
            "no golden set in {}: give --golden <dir>",
            gdir.display()
        ))
    })?;
    golden.preload(
        std::thread::available_parallelism()
            .map_or(4, std::num::NonZeroUsize::get)
            .min(8),
    );
    let maps = load_id_maps(&project.store, project.ids_dir())?;
    let state_screen = state_screen_map(&project.store);
    let min_repeat = match args.flags.get("min-repeat") {
        None => 3.0,
        Some(super::Flag::Text(t)) => js::number(t),
        Some(super::Flag::On) => 1.0,
        Some(super::Flag::Off) => 0.0,
    };
    let mapped = mapped_components(&maps, Some(&golden), &state_screen)?;
    let clusters = anonymous_clusters(&golden, &state_screen, min_repeat)?;
    let jobs = template_jobs(&mapped, &clusters);
    let t0 = Instant::now();
    let no_templates = args.off("templates");
    let templates = match args.path("templates") {
        Some(d) => read_templates(&d)?,
        None if no_templates || jobs.is_empty() => Templates::default(),
        None => return Err(CliError::Fail(TEMPLATE_CAPTURE_NEEDED.to_owned())),
    };
    let prev = read_json_lenient(&project.store, COMPONENTS_FILE, MAX_SERVICE_FILE);
    let styles = StyleFiles::load(&project.store)?;
    let mut components = build_registry(&RegistryInput {
        mapped: &mapped,
        clusters: &clusters,
        templates: &templates,
        styles: &styles,
        prev: prev.as_ref(),
    });
    if args.on("vocabulary") {
        if let Some(vocab) = read_json_lenient(&project.store, VOCABULARY_FILE, MAX_SERVICE_FILE) {
            let owner: HashSet<String> = prev
                .as_ref()
                .and_then(|p| js::get_arr(p, "components"))
                .into_iter()
                .flatten()
                .filter(|c| js::get(c, "title").is_some())
                .filter_map(|c| c.get("id").map(js::string_of))
                .collect();
            apply_vocabulary(&mut components, &vocab, &owner);
        }
    }
    let tdir_rel = "components/templates";
    let tdir = project.store.resolve(&rel(tdir_rel)?)?;
    std::fs::create_dir_all(&tdir).map_err(|e| LintError::io("create folder", &tdir, e))?;
    let mut keep: HashSet<String> = HashSet::new();
    let mut tbytes = 0;
    for c in &components {
        let Some(t) = c.get("template").and_then(Json::as_str) else {
            continue;
        };
        let id = c.get("id").and_then(Json::as_str).unwrap_or("");
        let Some(html) = templates.html(id) else {
            continue;
        };
        let text = format!("{}\n", sanitize_html(html));
        tbytes += js::len(&text);
        write_text(
            &project.store,
            &format!("components/{t}"),
            &js::entities_from_0x80(&text),
        )?;
        keep.insert(t.rsplit('/').next().unwrap_or(t).to_owned());
    }
    if no_templates {
        let prev_list = prev.as_ref().and_then(|p| js::get_arr(p, "components"));
        for c in &mut components {
            if c.get("template").is_some_and(js::truthy) {
                continue;
            }
            let Some(prev_list) = prev_list else { continue };
            let id = c.get("id").and_then(Json::as_str).unwrap_or("").to_owned();
            let Some(o) = prev_list
                .iter()
                .find(|x| x.get("id").and_then(Json::as_str) == Some(id.as_str()))
            else {
                continue;
            };
            let Some(t) = js::get(o, "template") else {
                continue;
            };
            if !exists(&project.store, &format!("components/{}", js::string_of(t))) {
                continue;
            }
            if let Some(map) = c.as_object_mut() {
                map.insert("template".into(), t.clone());
                map.insert(
                    "props".into(),
                    js::get(o, "props")
                        .cloned()
                        .unwrap_or_else(|| Json::Array(Vec::new())),
                );
            }
        }
    } else {
        for (name, is_dir) in list_dir(&project.store, tdir_rel)? {
            if !is_dir && !keep.contains(&name) {
                project.store.remove(&rel(&format!("{tdir_rel}/{name}"))?)?;
            }
        }
    }
    let list = Json::Array(components);
    let changed = prev
        .as_ref()
        .is_none_or(|p| p.get("components").map(js::compact) != Some(js::compact(&list)));
    let prev_rev = prev
        .as_ref()
        .and_then(|p| js::get(p, "revision"))
        .and_then(Json::as_f64)
        .unwrap_or(0.0);
    let revision = prev_rev + if changed { 1.0 } else { 0.0 };
    let doc = Obj::new()
        .with("version", 1u64)
        .with("revision", js::num(revision))
        .with("date", now())
        .with("golden", short_dir(&gdir))
        .with("note", NOTE)
        .with("components", list.clone())
        .build();
    write_text(
        &project.store,
        COMPONENTS_FILE,
        &json::to_string(&doc, JsonStyle::CONTRACT),
    )?;
    let items = list.as_array().map_or(&[][..], Vec::as_slice);
    let status_of = |c: &Json, s: &str| c.get("status").and_then(Json::as_str) == Some(s);
    let with_t = |c: &Json| c.get("template").is_some_and(js::truthy);
    let m: Vec<&Json> = items.iter().filter(|c| status_of(c, "mapped")).collect();
    let cand: Vec<&Json> = items.iter().filter(|c| status_of(c, "candidate")).collect();
    say(
        out,
        &format!(
            "components {}: revision {}",
            project.display_path(COMPONENTS_FILE).display(),
            js::num_text(revision)
        ),
    )?;
    say(
        out,
        &format!(
            "  mapped {} ({} with a template), candidates {} ({} with a template)",
            m.len(),
            m.iter().filter(|c| with_t(c)).count(),
            cand.len(),
            cand.iter().filter(|c| with_t(c)).count()
        ),
    )?;
    say(
        out,
        &format!(
            "  templates {} files, {tbytes} bytes; browser pass 0 states, {} ms",
            keep.len(),
            t0.elapsed().as_millis()
        ),
    )?;
    Ok(0)
}
