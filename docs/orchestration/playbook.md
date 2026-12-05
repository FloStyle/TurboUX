# Orchestration playbook

[Orchestration](README.md) | [Status](status.md) | [Agent brief](agent-brief.md)

This page tells an orchestrator how to run parallel implementation agents on this repository:
start them, merge their branches, verify the result, pause and resume. The orchestrator plans
and integrates. Implementation agents write the code.

## 1. Places

| Placeholder | Meaning |
|---|---|
| `<workspace>` | The folder that holds the clone and the agent worktrees. |
| `<workspace>/TurboUX-public` | The integration checkout. It holds the phase branch (`<phase-branch>`, named on the [status page](status.md) section 6). Only the orchestrator works here. |
| `<workspace>/wt/<name>` | The worktree of one agent, on branch `feat/<topic>`. |
| `<private-project>` | A private project folder, outside the repository. |
| `TURBOUX_PRIVATE_PROJECT` | The environment variable that points a test at a private project. |

Rules of the places:

- Each worktree needs its own copy of the ignored file `tools/private-markers.local.json`.
- Set `core.autocrlf=input`. The repository `.gitattributes` has `* -text`: files keep LF line ends.
- Use the public no-reply address as the commit author and committer.
- Never write in the game tree. Never run the version control of the game tree.

## 2. Standing rules

- NEVER push without an explicit go of the owner. Then push a feature branch and open a draft pull request.
- No attribution line in a commit message or a pull request text.
- The private project stays OUTSIDE the public repository. No private name in a tracked file.
- One git worktree and one branch per agent. Never two agents in one checkout.
- Never kill a process by image name.
- The orchestrator may change the architecture and add tests where they protect a requirement.
- When the owner gives a hold order, finish the current iteration, then stop and wait. Start nothing new.

## 3. Start an agent

1. In the integration checkout, make the worktree and its branch from the phase branch:

   ```
   git worktree add -b feat/<topic> ../wt/<name> <phase-branch>
   ```

2. Copy `tools/private-markers.local.json` into `../wt/<name>/tools/`.
3. Start one agent per worktree. The model and the reasoning effort are a choice of the owner. Give each agent its own port range.
4. Keep the prompt short. Point it to the shared pages: the [phase contract](phase-contract.md) first, then the [agent brief](agent-brief.md) for Rust work.
5. The prompt states: the scope, the files that the agent owns, the files that it must not touch, acceptance lines with numbers, the gates, and the report format ([phase contract](phase-contract.md) section 8).

Every agent gets these rules:

- Work only in its worktree.
- Small commits, plain messages, no attribution line, no push.
- No private name in tracked files.
- Never kill a process by image name.
- LF line ends.
- When the workspace path holds a `&`, `npm run` does not work: call `node node_modules/...` directly.
- Test the private project on a temporary COPY, through `TURBOUX_PRIVATE_PROJECT`.

## 4. When an agent reports

1. Read the report critically: the "not verified" items, the differences from the reference, the changes in shared crates.
2. Merge in the integration checkout: `git merge --no-ff feat/<topic>`.
3. Resolve conflicts with the routines of section 5.
4. Verify YOURSELF on the merged tree (section 6). Do not report the claim of an agent as verified.
5. Update the [status page](status.md): what is merged, how it was verified, what is left.
6. Tell the owner what is proven, what is not, and what the agent flagged.

## 5. Merge routines

### 5.1 Lock file conflict

`Cargo.lock` is a generated file. Do not merge its lines by hand.

1. `git checkout --ours Cargo.lock`
2. `cargo metadata --format-version 1` (cargo adds the new packages of the merged branch)
3. `git add Cargo.lock`

`rust-host` and `desktop-host` have their own lock files. Use the same routine with
`--manifest-path`.

### 5.2 Generated files

Regenerate a generated file. Never merge it by hand.

| Generated file | Source |
|---|---|
| `typed/generated/turboux-core.ts` | `cargo run -p turboux-core --bin gen-types` |
| `tux/runtime/*.js`, `tux/lib/records.generated.mjs` | `node tools/package-runtime.mjs` |
| `src/assets.js`, `src/commands.js` (and `src/live-layout.js` after the `feat/host-ts` merge) | `node tools/package-typed.mjs` |
| `assets/vendor/react-assets.js` | `node tools/package-react.mjs` |
| `index.html` | `python tools/package.py` |

The build order is in [frontend migration](../frontend-migration.md): type check, emit,
runtime bundle, React bundle, `tools/package-domain.py`, then `tools/package.py`.

## 6. Verify the merged tree

Run each gate on the merged tree. Use `cargo test -j 4` while other agents compile.

1. The three type checks: the root configuration, `typed/runtime`, `typed/live`.
2. The runtime bundle is fresh: `node tools/package-runtime.mjs --check`.
3. `python tools/check-public-tree.py` after `git add -A`.
4. `python tools/check-generic-source.py` (it needs the ignored folder `.runtime/ux-review`).
5. `node --test tests/*.test.js`
6. `node --test tests/live-panels/*.test.mjs`
7. `node --test --test-timeout=600000 tests/tux/*.test.mjs`
8. `cargo fmt --check`
9. `cargo clippy --workspace --all-targets -- -D warnings`
10. `cargo test -j 4 --workspace`
11. For a change in `rust-host`: its build and its tests, with `--manifest-path rust-host/Cargo.toml`.

A browser capture of the private project needs a quiet machine. Under load, a state can fail on
a random timeout: run it again with no other build.

## 7. Pause and resume

An agent belongs to the session that started it. A new session cannot resume the agents of an
older session. It starts new agents from the pages of this folder. Everything that an agent
needs is on disk.

| Situation | Action |
|---|---|
| Pause | Stop the agents. Their commits and uncommitted files stay in their worktrees. |
| Resume in the same session | Send the agent: "resume, check git status first". |
| Resume in a new session | Read each worktree (see below). Per branch: merge it if you can check its report criteria, or start a new agent in the same worktree with the brief plus "continue from the commits on this branch". |

Read a worktree:

```
git -C wt/<name> log --oneline <phase-branch>..HEAD
git -C wt/<name> status --short
```

## 8. Pre-push checks

Run these checks in the integration checkout on the final commit, before any push:

1. The branch shares one root commit with `origin/main`.
2. Every author and committer email is the public no-reply address.
3. No commit message holds an attribution line or a private marker.
4. The WHOLE history is clean, not only the head. Search `git log -p origin/main..<phase-branch>` for each private marker, a user folder name, an absolute user path, and key or token patterns. The tree gate reads only the head.
5. `python tools/check-public-tree.py` is clean after `git add -A`.
6. No file is above about 5 MB.
7. The license is MPL-2.0 and matches `LICENSE`.

Push only the phase branch, and only from the integration checkout. Never push from an
older clone. `main` is protected: a merge into `main` needs a pull request, a passing validation,
and the go of the owner. After the push, read the CI
results. The validation workflow runs on Windows runners: watch the line-end rule `* -text`.

## 9. Never

- Push without the go of the owner.
- Write in the game tree.
- Run two agents in the same checkout.
- Trust a green claim without running the gates yourself.
- Merge a generated file by hand.
- Create a remote repository without the explicit yes of the owner.
