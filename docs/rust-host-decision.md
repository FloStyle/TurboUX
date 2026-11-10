# ADR 001 — Rust host and shared domain engine

Decision: retain the existing web frontend. Target Tauri 2 as a thin Windows webview shell and a Rust local backend used by both desktop and browser modes. Ship an NSIS installer with WebView2 offline installer support; do not advertise a dependency-free single executable. Node is a development/reference host only and must not be required by the final release.

The existing JavaScript domain validator/command functions are the shared behavioral authority. Evaluate embedding the fixed bundled domain code in QuickJS through Rust rather than rewriting it into an independent Rust validator. Inputs remain structured JSON and a fixed command API; remote callers never provide code. Bound memory/execution, reject unknown commands and preserve expected revisions. Rust owns persistence, authentication, origin checks and transport. A spike must prove compatibility before selecting the engine dependency. If embedding fails, a typed Rust port requires parity fixtures before cutover.

Use official rmcp Rust SDK Streamable HTTP behind loopback authentication/origin middleware. Keep project/skill revision directories readable during migration; snapshot an existing data root before conversion, preserve all old revisions, and never let Node/Rust write one root concurrently. Migration remains explicit. One backend is authoritative at a time.

Delivery proof requires: shared-domain fixture parity; save/conflict/history/recovery behavior; real MCP client calls against Rust; desktop launch and browser use against the same Rust backend; clean machine installer test with no Node; and private optional asset removal. Current ZIPs remain Node-reference packages and do not meet the final delivery target.

Official references checked 2026-11-10: https://v2.tauri.app/distribute/windows-installer/ (NSIS and WebView2 options), https://github.com/modelcontextprotocol/rust-sdk (official SDK, current stable protocol support). Cargo/rustc 1.94.1 are installed under the user's .cargo/bin; PATH does not currently expose them. Framework dependency/build availability still requires a bounded build check.
