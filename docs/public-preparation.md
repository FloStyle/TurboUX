# Public source preparation

[Git workflow](git-workflow.md) | [Tracked checklist](public-preparation.json)

## Status

This repository is prepared for publication but stays private. The owner decides when to change visibility. A passing check grants no publication authority.

## How this tree was made

The original TurboUX history tracked private project captures and internal reviews. That history stays in the private FloStyle/TurboUX_Archive repository. This repository keeps a sanitized copy of the history, made with git-filter-repo in a disposable mirror:

1. Private project folders, capture tools, private fixture tests and internal planning documents were removed from every commit. Commits that only touched those paths were dropped.
2. The private project name and private tool names were replaced in file text and commit messages.
3. Author and committer addresses were mapped to the GitHub no-reply address. Commit dates and order were kept.
4. A final commit removed private names from the generic checkers (they now load from the ignored `tools/private-markers.local.json`) and added the license, security policy, contribution guide, agent instructions, issue and pull request templates and a validation workflow.

The source commit, filter rules, commit map and review notes stay in private evidence outside this repository.

## Before visibility changes

1. Run `python tools/check-public-tree.py` on a clean checkout and resolve every finding.
2. Review every tracked text file, image, font and vendored bundle. Check third-party licenses and provenance files under `assets/`.
3. Rebuild generated files (`index.html`, `typed/`, `assets/vendor/`) from source and make sure the output matches the tracked bytes.
4. Run the offline gate: `npm ci`, `npm run typecheck`, `npm run check`.
5. Confirm the repository holds only the reviewed sanitized refs, no archive ancestry, no old remotes and no release archives.
6. Verify GitHub controls: branch protection on `main`, private vulnerability reporting, Actions permissions set to read-only and secret scanning.
7. Record the owner's explicit authorization, then change visibility.
