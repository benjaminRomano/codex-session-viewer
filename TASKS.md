# Trace viewer rewrite

- [x] Fetch main into a clean worktree. Preserve the original checkout.
- [x] Benchmark disk discovery, Chrome indexing, graph loads and late details before and after. Validate private multi-agent and partial rollouts with aggregate counters.
- [x] Audit upstream recording, compaction, timing, usage, delegation and local evidence. Keep unattributed time distinct from measured reasoning.
- [x] Rebuild the trace projection, communication graph and timeline workspace. Support Perfetto navigation, critical paths and per-agent Thread mode.
- [x] Group commands and tool calls. Show individual recorded code-cell actions with timing provenance. Support selection-specific operations, messages and aggregate summaries.
- [x] Support active and archived folders, single or grouped file import and drop, and the authenticated native Rust catalog.
- [x] Add experimental local SQLite graders, batch scoring, cached results and tested prompt adapter. See [grader setup](docs/graders.md).
- [ ] The Decisions API contract is documented. Live Luna scoring remains blocked by the depleted credit balance. No session data goes to an external grader.
- [x] Add explicit frontend CI steps, packaged-site Chrome verification and a combined release gate.
- [x] Combine conversation phases into Messages, combine actions and cells on one Code mode track and validate a large synthetic family against native Rust, WASM and Chrome.
- [x] Verified fe2c51b on production. Track the next main verification, production deployment and live smoke check in [Actions](https://github.com/benjaminRomano/codex-session-viewer/actions/workflows/ci.yml).

## Feedback review

- [x] Remove the concurrent turns strip. Move the combined session log out of the dock into Thread, with per-agent filtering, category filters and preview search.
- [x] Improve the selection, critical path and statistics views. Keep underlying messages and measured duration visible.
- [x] Display compaction checkpoints and measured reasoning evidence. Verify native and WASM parsing against a committed family snapshot in CI.
- [x] Demonstrate on-device prompt scoring with explanations, persisted results and corpus summaries. Keep private data local.
- [x] Record synthetic-only Chrome walkthroughs and rerun quality and performance checks.
- [x] Remove the branch marks and subdivisions from Code mode. Let concurrent cells and actions share the same pool of layers.
- [x] Verified [the async track deployment](https://github.com/benjaminRomano/codex-session-viewer/actions/runs/49025275831) at e8f3109 in live Chrome.
- [x] Inspect clipped path contributions and jump from statistics to matching spans. Reveal folded agents on linked navigation.
- [x] Count observed tool failures offline and jump from cached rule scores to matching spans.
- [x] Batch large-directory updates and exercise an oversized metadata cache in CI.
- [x] Keep dense multi-selections legible with the selected operation color and visible failure marks.
- [x] Preserve Thread reading position and filters, expose observed context durations, make narrow layouts usable and align failure hit targets with their markers.
- [x] Page large code-cell action lists and distinguish time in a turn from an operation’s full duration.
- [x] Verified [e1d6a32 on main](https://github.com/benjaminRomano/codex-session-viewer/actions/runs/49032206622) in Chrome, including segment navigation and statistics selection.
- [x] Keep the timeline compact, retain sidebar navigation and make the agent tree independently collapsible.
- [x] Reserve a resizable right column or dock below the timeline. Support a linked Thread beside the trace and keep full-page Thread.
- [x] Highlight, step through, isolate and select matches by action, command, agent and failure status.
- [x] Verified the dock and Find in [main CI and production](https://github.com/benjaminRomano/codex-session-viewer/actions/runs/49155652274) at f067da0. See the [live Chrome measurements](docs/implementation-notes.md#stable-dock-and-action-search).
- [x] Record and inspect synthetic Chrome workflows across catalog, links, navigation, Thread, path, large selections, narrow layouts and local grading. [Interaction review](docs/implementation-notes.md#interaction-review) includes the frame-level regression.
- [x] Consolidate source loading, shortcut help and repeated catalog tests. Remove stale controls, dead styles and repeated work in Thread and critical-path navigation.

The [Verify workflow](https://github.com/benjaminRomano/codex-session-viewer/actions/workflows/ci.yml) tracks the remaining release checks for each change. Require a passing main gate and production verification before handoff.
