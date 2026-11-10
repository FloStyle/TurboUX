# ADR 001 — Rust host and shared domain engine

Decision: retain the existing web frontend. Target Tauri 2 as a thin Windows webview shell and a Rust local backend used by both desktop and browser modes. Ship an NSIS installer with WebView2 offline installer support; do not advertise a dependency-free single executable. Node is a development/reference host only and must not be required by the final release.

The existing JavaScript domain validator/command functions are the shared behavioral authority. Selected: embed the fixed bundled domain code in QuickJS through rquickjs 0.12.2, retaining one validator/command implementation. Inputs remain structured JSON and a fixed command API; remote callers never provide code. Bound memory/execution, reject unknown commands and preserve expected revisions. Rust owns persistence, authentication, origin checks and transport. The bounded spike passed existing project validation, invalid-link refusal and revisioned command fixtures. QuickJS has a 64 MiB limit and a two-second interrupt deadline. JSON parsing uses float_roundtrip to preserve imported double coordinates.

Use official rmcp Rust SDK Streamable HTTP behind loopback authentication/origin middleware. Keep project/skill revision directories readable during migration; snapshot an existing data root before conversion, preserve all old revisions, and never let Node/Rust write one root concurrently. Migration remains explicit. One backend is authoritative at a time.

Delivery proof requires: shared-domain fixture parity; save/conflict/history/recovery behavior; real MCP client calls against Rust; desktop launch and browser use against the same Rust backend; clean machine installer test with no Node; and private optional asset removal. Current ZIPs remain Node-reference packages and do not meet the final delivery target.

Official references checked 2026-11-10: https://v2.tauri.app/distribute/windows-installer/ (NSIS and WebView2 options), https://github.com/modelcontextprotocol/rust-sdk (official SDK, current stable protocol support). Cargo/rustc 1.94.1 are installed under the user's .cargo/bin; PATH does not currently expose them. Tauri 2.12.5 desktop debug compilation and NSIS offline-WebView2 bundling succeeded. Desktop launch, clean-machine installation and visual acceptance remain pending.

## Implemented preview boundary

Rust rmcp 3.9.0 serves five bounded MCP tools plus the web API, using shared JavaScript validators for projects, commands and editable skills. Persistence has exclusive data-root writer locking, atomic revision directories and expected-revision conflicts. Real SDK client checks cover skill and project operations. Proposal application writes the target revision before its proposal-status revision: a crash between those writes can leave a pending record whose stale expected revision prevents reapplication; automatic reconciliation is not implemented.

The current build is an unsigned debug preview. No installer was run and no user data migration occurred. The Node host remains a development reference; do not concurrently share its data root with Rust. External AI clients must answer builder requests: no provider is silently connected.
