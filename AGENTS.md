# Agent instructions

[Repository home](README.md) | [Contributing](CONTRIBUTING.md) | [Git workflow](docs/git-workflow.md)

## Start a task

1. Read README.md, DESIGN.md and the documents linked from the task.
2. Work on one bounded task per branch, from an approved base commit. Use a separate Git worktree for each simultaneous agent. Never let two agents edit the same checkout.
3. Use English for all repository text.

## Private boundary

This repository holds only generic source. Private projects, captures, reference archives, profiles and reports stay in separate folders outside the repository, for example a sibling `TurboUX-projects` folder. Do not copy them into `local-examples/`, tests, docs or generated bundles. Add private names to the ignored `tools/private-markers.local.json` so that the checkers refuse them.

Legacy `TURBOUI_*` environment variables, storage keys, project formats and authentication headers stay compatible. Renaming them is a separate data migration.

## Verification

- `python tools/check-public-tree.py` scans the tracked tree for credentials, personal paths and private markers.
- `npm run typecheck` and `npm run check` are the offline gate.
- `python tools/package-rust.py` builds `release/TurboUX.zip`. The `release/` folder is ignored and never committed.

Run the narrow relevant test. Report changed files, checks run, results and blockers. Missing build or browser evidence is not a passing result. Never weaken a check to make it pass.

## Credentials and publication

Credentials stay in the OS credential manager. Never store tokens in Git URLs, tracked files, prompts or scripts. Follow the [public source preparation policy](docs/public-preparation.md). The owner controls repository visibility.
