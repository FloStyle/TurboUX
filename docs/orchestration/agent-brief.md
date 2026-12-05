# Agent brief: Rust work

[Orchestration](README.md) | [Phase contract](phase-contract.md) | [Playbook](playbook.md)

Every implementation agent that writes Rust gets this page. The prompt of the agent gives its
crate, its scope, its worktree, its ports and its acceptance table. Read the
[phase contract](phase-contract.md) fully first. This page adds the rules that the Rust agents
share.

## 1. What you port, and from where

The JavaScript implementation of the live features is the BEHAVIOR REFERENCE. It is in your
worktree, with generic names:

| Reference | Content |
|---|---|
| `tux/` (`tux/bin/tux.mjs`, `tux/commands/*.mjs`, `tux/lib/*.mjs`, `tux/lint/*.mjs`, `tux/README.md`) | The project tooling (command line). `node tux/bin/tux.mjs help` lists the commands. |
| `tux/runtime/*.js`, `tux/runtime/OVERLAY.md` | The page runtime. The scripts are generated from `typed/runtime/`. A Rust crate only embeds or reads them. |
| `server/live*.js`, `server/app.js` | The live service of the Node server. |
| `tests/tux/`, `tests/live-*.test.js`, `tests/fixtures-live/` | The reference tests. |
| `docs/live-projects.md` | The user documentation. |

Write Rust that gives the SAME results. Do not translate line by line: write idiomatic, typed,
safe Rust with the same observable behavior. Where the reference is loose or unsafe, you may be
stricter. Say so in your report.

## 2. What exists in Rust already

Read `crates/turboux-core/src/lib.rs` and the module docs first.

| Module | Content |
|---|---|
| `model` | One type per project file and API payload. `model::Document::<T>::load(&bytes)` gives the lossless tree plus the typed value; `doc.render(T::STYLE)` writes it back in the reference layout. `model::load_fast::<T>` reads big tool files. |
| `ids` | Checked newtypes: `ProjectId`, `ScreenId`, `StateId`, `ElementId`, `ComponentId`, `RecordId`, `ItemName`, `JobId`, `Revision`. |
| `validate` | Bounds and rules: `validate::overrides`, `validate::css`, `validate::bodies`, `validate::jobs`, `validate::project`. |
| `storage` | `ProjectStore` trait, `FolderStore`, `ProjectPath` (the ONE audited path function), `storage::files::*` (fixed names), `read_document`, `update_document` (lock, revision conflict, atomic write, journal). |
| `error` | `CoreError` with `code()` and `http_status()`. |
| `json` | Lossless `Json`, `OrderedMap`, `JsonStyle` writers. |
| `tsgen`, binary `gen-types` | TypeScript types generated to `typed/generated/turboux-core.ts`. |
| `command` | `Command { name, describe, usage, run }`: the registry type of the `turboux` binary. See [the command line](../turboux-cli.md). |

Use these types. Do not define a second type for a project file. If a core type is wrong or
lacks a field:

1. Fix it in `turboux-core` in your branch, with a test.
2. Keep the change small.
3. Regenerate the TypeScript file: `cargo run -p turboux-core --bin gen-types`.
4. List the change in your report. The orchestrator merges several branches that can touch the core.

## 3. Layout and naming

- Your crate is `crates/<name>/` with `Cargo.toml` (`edition.workspace = true`, `rust-version.workspace = true`, `license.workspace = true`, `[lints] workspace = true`).
- The workspace lists `crates/*`: do not edit the members of the root `Cargo.toml`.
- `rust-host` and `desktop-host` are outside the workspace, with their own lock files. Touch them only when your prompt says so.
- New identifiers use `turboux` / `TurboUX` / `TURBOUX_*`. Read an environment variable `TURBOUI_*` of the reference as a fallback only where the reference reads it.
- A library crate exposes functions with typed inputs and outputs. It also exposes `pub mod cli` with its commands, so that the `turboux` binary can mount them (see [add a command](../turboux-cli.md)).
- Keep the command names, flags and exit codes of the reference. Use a small args parser of your own, not a command-line framework, unless you justify it.

## 4. Rules

These rules add to the [phase contract](phase-contract.md) sections 3 and 6.3.

### 4.1 Workspace lints

The root `Cargo.toml` sets the lints of every crate:

| Lint | Level |
|---|---|
| `unsafe_code` | forbid |
| `missing_docs` | warn |
| `clippy::pedantic` | warn |
| `clippy::unwrap_used`, `expect_used`, `panic`, `indexing_slicing`, `dbg_macro`, `todo` | deny |

Tests may use `unwrap`, `expect` and `panic`. The gates run clippy with `-D warnings`, so a
warning fails the gate.

### 4.2 Input and files

- Every input is untrusted: project files, the page, HTTP bodies, browser messages, file names.
- Bound every size, count, depth and time. No recursion on input depth without a limit.
- File access goes through `turboux-core::storage` and `ProjectPath`. Never build a path from input with `join`.
- A tool that reads OUTSIDE a project (a source page to split, a game tree to index, an output file) takes that path from the command line or the project manifest, never from a network client. It treats that path as read-only unless it is the declared output.
- Compile regular expressions from a project file with size limits, in the `regex` crate (linear-time matching).
- Report each project pattern that needs a feature of JavaScript `RegExp` that `regex` lacks (lookbehind, backreferences). Do not switch to a backtracking engine.

### 4.3 Dependencies

- As few as you can. Pin exact versions (`=x.y.z`) like the existing manifests.
- Each new dependency needs: why, license, maintenance state, and what part of std or of an existing dependency could not do the work.
- Allowed without discussion when needed: `serde`, `serde_json`, `thiserror`, `regex`, `sha2`, `base64`, `time`, `tokio`, `axum`, `tower-http`, `uuid`, `png`, `miniz_oxide` or `flate2`.

### 4.4 Performance and errors

- The tools run on projects with megabytes of geometry and hundreds of files.
- No quadratic pass over elements or findings. Reserve capacity. Read each file once.
- Hash and compare bytes without a copy when you can.
- Errors are typed and carry enough context to act on: which file, which key, which rule.
- Messages are plain English, with no private path.

## 5. How you prove equality with the reference

Tests are part of the work, not an extra.

1. **Expected files.** For each command that you port, run the REFERENCE on `examples/live-demo` and on small synthetic inputs that you write. Commit its output under `crates/<name>/tests/expected/`, with a script `crates/<name>/tests/make-expected.mjs` that regenerates the files (plain Node, run by hand, not by cargo). Normalize only what cannot be equal: dates, absolute paths, the tool name and version. The cargo tests compare the Rust output with these files and run with no Node.
2. **Private project.** When the environment variable `TURBOUX_PRIVATE_PROJECT` points to a project, an extra test runs the reference and your code on it and compares. Point it at a temporary COPY of `<private-project>` for local runs. NEVER write that path, or any name, text or value of that project, in a tracked file, a test name, an expected file or a commit message. `python tools/check-public-tree.py` must pass after `git add -A`.
3. **Hostile inputs.** A table test per parser and per command: malformed, huge, deeply nested, wrong encoding, path tricks. No panic.
4. **Property tests** where a law exists: split then exact build gives the input bytes; freeze then diff with itself is empty; a round trip keeps a file. A small hand-made generator is enough. Add `proptest` only if you justify it.

A difference from the reference is one of three things:

| Class | Action |
|---|---|
| Your bug | Fix it. |
| A reference bug | Keep the correct behavior, write a test that documents it, report it. |
| A wanted change | Report it. |

Never hide a difference by normalizing it away.

## 6. Environment notes

- The first build downloads the locked crates. Other agents build at the same time: a build can be slow. Run long builds in the background and keep working.
- With many agents compiling, `cargo test` can fail for lack of memory: use `cargo test -j 4`.
- When the workspace path holds a `&`, `npm run <script>` fails. Call the tools directly: `node node_modules/typescript/bin/tsc --noEmit`, `node tux/bin/tux.mjs ...`. Run `npm ci` once in your worktree if you need `node_modules`.
- Never kill a process by image name. Use only the ports of your prompt. Stop what you start.
- Work ONLY in your worktree. Commit in small steps with plain messages (what and why). No attribution line. Never push.
- LF line ends in every file that you write.

## 7. Gates before you report

1. `cargo fmt --check`
2. `cargo clippy --all-targets -- -D warnings`
3. `cargo test` (whole workspace)
4. `RUSTDOCFLAGS="-D warnings" cargo doc --no-deps`
5. `python tools/check-public-tree.py` after `git add -A`
6. If you changed `turboux-core` types: the generated TypeScript file is fresh, and `node node_modules/typescript/bin/tsc --noEmit` passes.

## 8. Report

Use the [phase contract](phase-contract.md) section 8. Add:

- the list of public functions and command-line commands of your crate (the `turboux` binary and the server call them);
- every change that you made in `turboux-core`;
- every difference from the reference, with its class (section 5);
- the timing on the demo and on the private project, against the reference.
