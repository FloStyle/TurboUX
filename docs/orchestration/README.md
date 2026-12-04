# Orchestration

[Repository home](../../README.md) | [Agent instructions](../../AGENTS.md) | [Live projects](../live-projects.md)

This folder holds the contracts, the shared rules and the state of the live projects work.
Parallel agents built that work, and an orchestrator merged it. With these pages, another
engineer or orchestrator can resume the work from the repository alone.

The pages use placeholders for the places outside the repository: `<workspace>` for the folder
that holds the clone and the agent worktrees, `<private-project>` for a private project folder.
The environment variable `TURBOUX_PRIVATE_PROJECT` points a test at a private project.

## Reading order

1. [Status](status.md)
2. [Playbook](playbook.md)
3. [Phase contract](phase-contract.md)
4. [Agent brief](agent-brief.md)
5. [Live contract](live-contract.md)

## Pages

**[Status](status.md).** The state of the integration branch `feat/live-projects`: what is
merged and how the orchestrator verified it, what is left, the known gaps, and the decisions
that wait on the owner. The orchestrator updates this page after each merge. Read it first.

**[Playbook](playbook.md).** How an orchestrator runs the agents: one worktree and one branch
per agent, the prompt of an agent, the merge routines for lock files and generated files, the
gate list on the merged tree, pause and resume, the pre-push checks, and the never-list.

**[Phase contract](phase-contract.md).** The contract of the port phase: port the live
features to the public tree, rewrite the server and the tooling in Rust, and the browser code
in strict TypeScript. It gives the target layout, the steps with their acceptance lines, the
rules for Rust code, the defects that the port must fix, and the report format. Source files
cite it as "phase-contract.md section <n>".

**[Agent brief](agent-brief.md).** The shared rules that every implementation agent gets for
Rust work: what to port and from where, what exists in `turboux-core`, the workspace lints, the
rules for input, dependencies and performance, how to prove equality with the reference, the
gates and the report.

**[Live contract](live-contract.md).** The behavior contract of live projects: start flags,
routes, write rules, MCP tools, frontend panels, page runtime messages, override records, the
gap-closing features, and the Rust architecture. Source files cite it as "live-contract.md
<section>". Its section numbers match those citations.

## Related pages

| Page | Content |
|---|---|
| [Live projects](../live-projects.md) | The user documentation of live projects. |
| [Live service in the Rust host](../rust-live-service.md) | How `rust-host` mounts the live service, the job kinds, the seams. |
| [The `turboux` command line](../turboux-cli.md) | The commands of the binary, and what is not in it yet. |
| [Hosted sign-in](../hosted-sign-in.md) | OpenID Connect in hosted mode, and the threat model. |
| [Frontend migration](../frontend-migration.md) | The TypeScript layout and the build order. |
| [Git workflow](../git-workflow.md) | Branches, tags and the source of truth. |
