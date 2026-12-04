//! `kit`: one offline HTML file for a person who prototypes a screen with a language model.
//! `--verify` opens the file in a headless browser: that check is a command of the capture
//! crate.

use std::io::Write;

use super::{fail, log, write_out, Args, CliResult, Context, ExitCode};
use crate::kit::{build_kit, check_kit};
use crate::project::Project;

/// Usage text of the command.
pub const USAGE: &str = "tux kit --project <dir> --out <file.html> [--all-fonts] [--no-candidates] [--verify [--cdp-port N]]
  --verify opens the file from file:// in a headless browser: no network request, no page error, grid visible.
  The stage at the design size with its fit code, the grid overlay (rules/grid.json, key G), the tokens as
  CSS variables (tokens/tokens.json), the fonts of the @font-face rules (italic faces only with --all-fonts),
  the component templates with their CSS (components/), an empty example screen and a RULES FOR THE MODEL
  comment (grid, navigation rules, token and component lists). Asset files over 64 KB become a placeholder.";

/// Runs `kit` with the process context.
pub fn run(args: &[String], out: &mut dyn Write) -> CliResult {
    run_in(&Context::process(), args, out)
}

#[allow(clippy::cast_precision_loss)]
fn fmt(n: usize) -> String {
    let n = n as f64;
    if n >= 1_048_576.0 {
        format!("{:.2} MB", n / 1_048_576.0)
    } else {
        format!("{:.1} KB", n / 1024.0)
    }
}

/// Runs `kit` in a context.
pub fn run_in(ctx: &Context<'_>, args: &[String], out: &mut dyn Write) -> CliResult {
    let a = Args::parse(args);
    let Some(p) = a.text("project") else {
        log(out, USAGE)?;
        return fail("--project <dir> is required");
    };
    let Some(o) = a.text("out") else {
        log(out, USAGE)?;
        return fail("--out <file.html> is required");
    };
    let project = Project::open(&ctx.path(p))?;
    let candidates = !matches!(a.flags.get("candidates"), Some(super::Flag::Off));
    let kit = build_kit(&project, a.truthy("all-fonts"), candidates, &ctx.now())?;
    let mut problems = check_kit(&kit.html);
    let path = ctx.path(o);
    write_out(&path, kit.html.as_bytes())?;
    log(
        out,
        &format!("kit {}: {}", path.display(), fmt(kit.html.len())),
    )?;
    let fam = if kit.fonts.families.is_empty() {
        "-".to_owned()
    } else {
        kit.fonts.families.join(", ")
    };
    log(
        out,
        &format!(
            "  fonts: {} faces ({fam}), {}{}",
            kit.fonts.faces,
            fmt(kit.fonts.bytes),
            if kit.fonts.skipped > 0 {
                format!(
                    ", {} italic faces left out (--all-fonts)",
                    kit.fonts.skipped
                )
            } else {
                String::new()
            }
        ),
    )?;
    log(
        out,
        &format!(
            "  tokens: {}; components: {} ({} mapped, {} candidates); grid: {}",
            kit.tokens,
            kit.components.0,
            kit.components.1,
            kit.components.2,
            kit.grid.map_or_else(
                || "none".to_owned(),
                |(v, h)| format!("{v} vertical, {h} horizontal lines")
            )
        ),
    )?;
    let s = &kit.assets;
    log(
        out,
        &format!(
            "  assets: {} inlined ({}), {} too large (placeholder), {} missing, {} external refs removed",
            s.inlined,
            fmt(s.inlined_bytes),
            s.placeholders,
            s.missing,
            s.external
        ),
    )?;
    for pr in &problems {
        log(out, &format!("  PROBLEM: {pr}"))?;
    }
    if a.truthy("verify") {
        log(
            out,
            "  verify needs a browser: run it with the capture tools",
        )?;
        problems.push("verify failed".to_owned());
    }
    Ok(ExitCode(u8::from(!problems.is_empty())))
}
