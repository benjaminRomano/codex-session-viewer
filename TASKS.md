# Trace viewer rewrite

- [x] Fetch main into a clean worktree. Preserve the original checkout.
- [x] Benchmark disk discovery, Chrome indexing, graph loads and late details before and after. Validate private multi-agent and partial rollouts with aggregate counters.
- [x] Audit upstream recording, compaction, timing, usage, delegation and local evidence. Keep unattributed time distinct from measured reasoning.
- [x] Rebuild the trace projection, communication graph, concurrency overview and timeline workspace. Support Perfetto navigation, critical paths and per-agent Thread mode.
- [x] Group commands and tool calls. Show individual recorded code-cell actions with timing provenance. Support selection-specific operations, messages and aggregate summaries.
- [x] Support active and archived folders, single or grouped file import and drop, and the authenticated native Rust catalog.
- [x] Add experimental local SQLite graders, batch scoring, cached results and tested prompt adapter. See [grader setup](docs/graders.md).
- [ ] Direct Luna integration requires a verified local adapter and API contract. No session data goes to an external grader.
- [x] Add explicit frontend CI steps, packaged-site Chrome verification and a combined release gate.
- [x] Combine conversation phases into Messages, nest actions under Code mode and validate a large synthetic family against native Rust, WASM and Chrome.
- [ ] Track the final main verification, production deployment and live smoke check in [Actions](https://github.com/benjaminRomano/codex-session-viewer/actions/workflows/ci.yml).
