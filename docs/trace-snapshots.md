# Synthetic trace snapshots

Open [the fixture directory](../tests/fixtures/rollouts/) in the viewer, or drop all three JSONL files together. These hand-written parser inputs combine several recording formats. They are deliberately small and contain no exported sessions. Keep them synthetic because failures can print the compared data in CI.

| Thread            | Regression covered                                                                                                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Coordinator       | A mirrored commentary message, recorded reasoning and first-token clocks, two spawns, a relative message target, a timeout and a successful wait. Compaction has separate lifecycle, durable marker and usage records. Replacement history must never become a new call. |
| Review (archived) | A received message and two concurrent commands in one code cell. The later command fails and gets recorded first.                                                                                                                                                        |
| Audit (active)    | Legacy parent metadata, a reasoning summary without a duration, paired command events, a running process at return and a poll without a result.                                                                                                                          |

The 12-second trace reaches three simultaneous turns. Only Review joins the blocking chain. In the selected 3–8 second wait, Review contributes 3,500 ms of observed work and a 500 ms gap. The final 1,000 ms stays on the coordinator. Overlapping commands count once. The graph reconstructs links from the records and their timing. Unattributed intervals and token usage provide no inference request boundaries.

## Check a parser change

From the repo root with the project toolchain installed, run

```sh
cargo test --locked -p session-parser --test rollout_snapshots
bash scripts/test-wasm.sh
```

The Rust tests check timing, overlap, failure, partial sessions and reversed input order independently of the saved snapshot. The runner checks full native and WASM JSON parity for metadata, traces, selected details and graph analysis. It feeds the WASM scanners one byte at a time to split UTF-8 and JSON tokens. The detail reader uses physical line selectors.

[The snapshot](../tests/fixtures/rollouts/expected.snap) keeps a readable subset of those results. Times are milliseconds from the coordinator start. References use agent, physical line and track. A dash means no line exists. Path totals show elapsed, observed and unattributed milliseconds in that order.

## Accept an intentional change

Rebuild both targets with `bash scripts/test-wasm.sh`. Investigate mismatches before updating. Once the changed behavior is expected, run

```sh
node scripts/check-snapshots.mjs --update
git diff -- tests/fixtures/rollouts/
node scripts/check-snapshots.mjs
```

The update still checks parity and refuses to run under CI. Review every changed row alongside the Rust assertions and source records. Never supply private sessions or replace the fixture directory with a local catalog.
