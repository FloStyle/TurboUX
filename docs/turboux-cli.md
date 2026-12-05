# The `turboux` command line

`turboux` is one binary for the tooling commands of a TurboUX live project. It replaces the
JavaScript tool `node tux/bin/tux.mjs`. The command names, the flags, the messages and the exit
codes are the same. The crate is `crates/turboux-cli`.

```
cargo build --release -p turboux-cli        # target/release/turboux(.exe)
turboux help                                # the command list
turboux help <command>                      # the usage of one command
turboux --version
```

## 1. Commands

| Command | Subcommands | Crate | JavaScript reference |
|---|---|---|---|
| `split` | - | `turboux-build` | `tux/commands/split.mjs`, `lib/legacy-html.mjs`, `lib/chunks.mjs` |
| `build` | `--exact`, dev, `--single` | `turboux-build` | `tux/commands/build.mjs` |
| `tokens` | `extract`, `list` | `turboux-lint` | `tux/commands/tokens.mjs`, `lib/tokens.mjs` |
| `components` | `extract` (data part), `list` | `turboux-lint` | `tux/commands/components.mjs`, `lib/components.mjs` |
| `provenance` | `fill`, `list` | `turboux-lint` | `tux/commands/provenance.mjs` |
| `lint` | - | `turboux-lint` | `tux/commands/lint.mjs`, `lib/lint-engine.mjs`, `tux/lint/*.mjs` |
| `freeze` | (freeze), `diff`, `list`, `compare` | `turboux-contract` and `turboux-lint` | `tux/commands/freeze.mjs`, `lib/contract.mjs` |
| `scene` | - | `turboux-contract` | `tux/commands/scene.mjs`, `lib/scene.mjs` |
| `unreal` | `index`, `resolve`, `search`, `provenance-plan` | `turboux-contract` | `tux/commands/unreal.mjs`, `lib/unreal.mjs` |
| `overrides` | `list` | `turboux-contract` | `tux/commands/overrides.mjs`, `lib/override-source.mjs` |
| `concept` | `diff` | `turboux-contract` | `tux/commands/concept.mjs`, `lib/concept.mjs` |
| `kit` | - (no `--verify`) | `turboux-contract` | `tux/commands/kit.mjs`, `lib/kit.mjs` |
| `flow` | - | `turboux-contract` | `tux/commands/flow.mjs`, `lib/flow-*.mjs` |
| `tracker` | - | `turboux-contract` | `tux/commands/tracker.mjs`, `lib/tracker-*.mjs` |
| `feedback` | `import`, `list` | `turboux-contract` | `tux/commands/feedback.mjs` |
| `help` | `<command>` | `turboux-cli` | `tux/commands/help.mjs` |

Two commands join two crates in the binary:

- `freeze` counts the lint findings of the screen with the lint engine of `turboux-lint`, in the
  same process, as the reference calls `lintProject`. `--lint-json <file>` reads a lint report
  instead (an addition of the port).
- `components extract` writes the data part. The template capture needs a browser:
  `--templates <dir>` reads a capture result, `--no-templates` keeps the templates of the
  previous registry. With neither flag and at least one template to capture, the command fails
  and says that the capture is not in the build.

## 2. Not in the binary yet

| Command | Needs | Answer now |
|---|---|---|
| `golden` | the capture crate (headless browser) | `turboux golden: not available in this build ...`, exit 1 |
| `intake` | the capture crate | same, exit 1 |
| `overrides verify` | the capture crate | same, exit 1 (`overrides list` works) |
| `components extract` template capture | the capture crate | fails with "the template capture is not available in this build", exit 1 |
| `kit --verify` | the capture crate | writes the kit, then fails: "verify needs a browser", exit 1 |
| `serve` | the live crate (server) | `turboux serve: not available in this build ...`, exit 1 |

The help list shows these commands with the reference description and usage.

## 3. Dispatcher rules

- The command is the first positional word, with the flag rules of `tux/lib/args.mjs`:
  `--name value` takes the next word unless it is a flag, `--name=value` and `--no-name` take
  none, `--` makes every later word positional. No command runs `help`.
- A command name must match `^[a-z][a-z0-9-]*$`.
- Results go to the standard output. Messages go to the error stream. Line ends are LF.
- The binary reads each argument as Unicode text. An argument that is not valid Unicode stops
  the binary with exit code 2.
- A path argument can be absolute or relative to the current folder, with `\` or `/`, with
  spaces and `&`, with a Windows drive letter, a verbatim prefix (`\\?\C:\...`) or a UNC share.

| Exit code | Meaning |
|---|---|
| 0 | done |
| 1 | the command failed (`turboux <command>: <message>` on the error stream), or a check failed (`lint` findings, `build --exact --verify`, `split` conflicts, `freeze` with no change) |
| 2 | unknown command or bad command name |

No input makes the binary panic: every failure is a value that reaches the dispatcher. The test
`crates/turboux-cli/tests/cli.rs` gives garbage arguments to every command and subcommand.

## 4. Add a command (capture and live crates)

The registry type is `turboux_core::command::Command { name, describe, usage, run }`. The
function `run` takes the arguments after the command name and the output stream, and gives the
exit code or a `CommandError`.

1. In the new crate, expose `pub mod cli` with `pub fn commands() -> Vec<turboux_core::command::Command>`.
   A command that handles one subcommand of another command has the name
   `"<command> <subcommand>"`, for example `"overrides verify"` or `"components extract"`. The
   dispatcher tries that name first, then the command name.
2. In `crates/turboux-cli/Cargo.toml`, uncomment the dependency line of the crate and set the
   feature: `capture = ["dep:turboux-capture"]` or `live = ["dep:turboux-live"]`.
3. Build with `--features capture` or `--features live`. `crates/turboux-cli/src/registry.rs`
   already calls `turboux_capture::cli::commands()` and `turboux_live::cli::commands()` under
   these features. A registration replaces the stub of the same name.

## 5. End-to-end proof

`crates/turboux-cli/tests/e2e/steps.json` is the pipeline: `split` of the source page then
`build --exact` (byte equal to the page), `build` dev and `--single`, `tokens extract`,
`components extract --no-templates`, `provenance fill`, `lint` with the project baseline, `lint`
with one injected raw value, `freeze` of every screen, a change of the geometry, `freeze` again,
`freeze diff`, `freeze list`, `scene` of every screen, `unreal index` (only when the game tree of
the manifest can be read; it is read only), `unreal resolve`, `overrides list`, `flow`,
`tracker`, `kit`, `feedback list`.

- `node crates/turboux-cli/tests/e2e/run.mjs [--project <dir>]` runs the pipeline with the
  reference and with the release binary, each on its own copy of the project, compares every
  file and the output of every step, and prints a table (exit code, files, result, time).
- `--expected` writes `crates/turboux-cli/tests/expected/e2e/` and `.../help/` from the
  reference run on the demo.
- `cargo test -p turboux-cli --test e2e` replays the pipeline on the demo with the binary and
  compares with the expected files. It needs no Node.

The work folder of a run has a space and `&` in its name. The normalization (the same rules in
`run.mjs` and `tests/e2e.rs`):

| Rule | Replaced | By | Why |
|---|---|---|---|
| 1 | the work folder in every spelling (native, `/`, JSON-escaped, HTML-escaped), and the separators after it | `ROOT`, `/` | each run has its own folder |
| 2 | an ISO date-time, or a `YYYY-MM-DD HH:MM` UTC date of a page, inside the time window of the run | `DATE` | the date of the run; dates read from data stay |
| 3 | `tux X.Y.Z`, `turboux X.Y.Z`; `tux ` or `turboux ` at the start of an error line | `TOOL` | the tool name |
| 4 | `"ms": N`, `N ms`, `(N s)` | `"ms": 0`, `N ms`, `(N s)` | wall time |
| 5 | `size N bytes (...), sha256 H` in a build log | `size SIZE, sha256 SHA` | the page holds rules 2 and 3; the page itself is compared |
| 6 | `.turboux/write.lock` | left out | the storage of `turboux-core` keeps its lock file; the folder is ignored in a project |

A file that is not UTF-8, or that has a NUL byte, is compared byte for byte.

## 6. Shared helpers

The build, lint and contract crates had copies of the same helpers. Each now has one home:

| Helper | Home |
|---|---|
| `Number()`, `parseFloat`, `Math.round`, `toFixed(0)`, `String(n)`, UTF-16 order, `padEnd`, `padStart`, `escHtml`, latin1 and `\s` rules | `turboux-text` (`js`) |
| `String(value)`, truthiness, `JSON.stringify` of a JSON tree | `turboux-text` (`value`) |
| `sanitizeHtml`, `cssRulesFor` | `turboux-text` (`html`) |
| embedded token, media types, `FILE_MIME`, base64, `restoreEmbedded` | `turboux-core` (`embedded`) |
| command registry type | `turboux-core` (`command`) |

The crates keep their public names as re-exports.
