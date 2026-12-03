# Feedback and contributions

[Report feedback](https://github.com/FloStyle/TurboUX/issues/new?template=feedback.md) | [Open issues](https://github.com/FloStyle/TurboUX/issues)

Each actionable finding belongs to one of these types:

| Type | What to describe |
| --- | --- |
| Bug | Existing behavior is wrong, fails or reports a misleading result. |
| Improvement | An existing workspace or command needs better coverage, output, speed or usability. |
| New feature | A capability or workflow is missing. |

## From observation to issue

1. Search existing issues. Add evidence to a matching issue instead of opening a duplicate.
2. Describe the task, versions, observed behavior, desired result and impact. Keep unknown causes and untested proposals explicit.
3. Remove credentials, private project data, game captures, identifiers and raw logs. Use English and generic or synthetic examples. Report vulnerabilities privately through [SECURITY.md](SECURITY.md).
4. Submit the [feedback form](https://github.com/FloStyle/TurboUX/issues/new?template=feedback.md), one issue per distinct finding.

## From issue to change

The maintainer reviews evidence, duplicates, scope and priority. An issue is not implementation approval. For code changes, follow [AGENTS.md](AGENTS.md) and the [Git workflow](docs/git-workflow.md). Before you open a pull request, run:

```powershell
python tools/check-public-tree.py
npm run typecheck
npm run check
```

Include the checks you ran, their results and the missing evidence in the pull request. You are responsible for submitted content, including AI-assisted work.
