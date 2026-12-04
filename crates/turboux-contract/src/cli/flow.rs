//! `flow`: draw the screen flow of a project as one self-contained HTML page.

use std::io::Write;
use std::time::Instant;

use super::{fail, log, write_out, Args, CliResult, Context, ExitCode};
use crate::flow::{check, draw_edges, flow_page, golden_images, load_flow, page_inputs, PageData};
use crate::project::Project;

/// Usage text of the command.
pub const USAGE: &str =
    "tux flow --project <dir> [--golden <golden dir>] --out <file.html> [--check]";

/// Runs `flow` with the process context.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult {
    run_in(&Context::process(), args, out)
}

/// The folder name of a path.
pub fn base_name(p: &std::path::Path) -> String {
    p.file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned())
}

/// `YYYY-MM-DD HH:MM` of an ISO date.
pub fn short_date(iso: &str) -> String {
    crate::js::head16(iso, 16).replace('T', " ")
}

/// Runs `flow` in a context.
pub fn run_in(ctx: &Context<'_>, args: &[String], out: &mut dyn Write) -> CliResult {
    let a = Args::parse(args);
    let Some(p) = a.text("project") else {
        return fail(format!("--project <dir> is required. {USAGE}"));
    };
    let project = Project::open(&ctx.path(p))?;
    let f = load_flow(&project)?;
    let c = check(&f);
    for w in &c.warnings {
        log(out, &format!("warning: {w}"))?;
    }
    for e in &c.errors {
        log(out, &format!("error: {e}"))?;
    }
    let n_states: usize = c.screen_states.values().map(Vec::len).sum();
    log(
        out,
        &format!(
            "flow: {} screens, {} edges, {} groups, {n_states} of {} states mapped, {} warning(s)",
            f.doc.value.screens.len(),
            f.doc.value.edges.as_ref().map_or(0, Vec::len),
            f.doc.value.groups.as_ref().map_or(0, Vec::len),
            f.states.states.len(),
            c.warnings.len()
        ),
    )?;
    if !c.errors.is_empty() {
        return Ok(ExitCode(1));
    }
    if a.truthy("check") {
        return Ok(ExitCode(0));
    }
    let Some(o) = a.text("out") else {
        return fail(format!("--out <file.html> is required. {USAGE}"));
    };
    let path = ctx.path(o);
    let golden_dir = a.text("golden").map(|g| ctx.path(g));
    if let Some(g) = &golden_dir {
        if !g.exists() {
            return fail(format!("golden folder not found: {}", g.display()));
        }
    }
    let golden = match &golden_dir {
        Some(g) => Some(turboux_core::storage::FolderStore::open(g)?),
        None => None,
    };
    let t0 = Instant::now();
    let (pics, screen_states, states, mapped) = page_inputs(&f, &c);
    let cache = path.parent().map(|d| d.join(".thumbs"));
    let mut lines = Vec::new();
    let images = golden_images(golden.as_ref(), &mapped, cache.as_deref(), &mut |l| {
        lines.push(l.to_owned());
    })?;
    for l in &lines {
        log(out, l)?;
    }
    let date = short_date(&ctx.now());
    let golden_name = golden_dir.as_deref().map(base_name);
    let html = flow_page(&PageData {
        title: project.title(),
        flow: &f.doc.source,
        edges: draw_edges(&f.doc.source),
        images: images.clone(),
        pics,
        screen_states,
        states,
        warnings: &c.warnings,
        date: &date,
        golden: golden_name.as_deref(),
    });
    write_out(&path, html.as_bytes())?;
    #[allow(clippy::cast_precision_loss)]
    let mb = html.len() as f64 / 1_048_576.0;
    log(
        out,
        &format!(
            "written {} ({mb:.2} MB, {} pictures, {:.1} s)",
            path.display(),
            images.len(),
            t0.elapsed().as_secs_f64()
        ),
    )?;
    Ok(ExitCode(0))
}
