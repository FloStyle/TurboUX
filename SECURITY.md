# Security

TurboUX is a local preview, not a stable release. Fixes target `main`.

## Report privately

Use [Report a vulnerability](https://github.com/FloStyle/TurboUX/security/advisories/new) to send a private report. Do not post sensitive details in a public issue.

Include the affected version or commit, host mode (native or browser), impact, minimal reproduction and any workaround. Remove credentials and private project data. The maintainer will coordinate a fix and disclosure.

## Use safely

TurboUX runs a local service on a loopback port with your user permissions. Its MCP endpoint can change projects in the local library. Use trusted clients, keep the service bound to loopback and keep the access key private. It is not a sandbox.

Keep private projects, captures and reference material in separate project folders, outside this repository. Never commit credentials. If a credential leaks, revoke or rotate it first, because removing Git history does not revoke it.
