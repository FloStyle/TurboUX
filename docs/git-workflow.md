# Git workflow

[Contributing](../CONTRIBUTING.md) | [Public preparation](public-preparation.md)

## Long-lived branches

| Name | Purpose | Update rule |
| --- | --- | --- |
| `main` | Development | Review focused changes and require passing validation. |
| `stable` | Accepted stable releases | Create it at the first approved stable release. Advance it only to later accepted version tags. |

Short-lived `codex/*` or `feat/*` task branches are not release channels. Remove them after integration.

## Tags

- `vX.Y.Z`: accepted stable release. Keep the tag fixed.
- `vX.Y.Z-dev.YYYYMMDD`: manually approved development preview. Keep the tag fixed.

## Source of truth

This repository keeps the development history in sanitized form. The original unsanitized history stays in the private FloStyle/TurboUX_Archive repository. Never merge, cherry-pick with history, or push archive ancestry into this repository. Port changes from it as reviewed patches only.

## Protection

Require pull request validation on `main`. Protect `stable` and version tags before using them. The hosting plan can require public visibility before some controls are available, so verify the actual settings after any visibility change.
