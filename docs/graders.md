# Local session graders

Use **Graders** in the native viewer after `npm run build` and `npm run local -- ~/.codex`. The feature is experimental and available only while browsing the native catalog. The hosted site, dropped files and example mode have no grader database. Opening a trace does not trigger a grade.

## Inspect a pattern

1. Name a grader, select **Local tool pattern**, and enter a literal such as `adb shell`. Save it.
2. Filter titles or use the entire indexed catalog. Click **Grade** for one session or **Grade unscored** for all filtered sessions across pages. Each active or archived rollout is graded separately, including child agents. The queue processes one at a time. Closing the panel or selecting **Stop after current** prevents further submissions. The current job may still finish.
3. Lowest scores appear first. The five bars show the number and proportion of graded sessions matching the title filter. Select a bar to filter by score and select it again to clear. Click a score to see the explanation and timestamp. Local rules include the first six matched source lines. Enable **Scores 1–2** to isolate problems and click a title to inspect its timeline. Select another rubric, create a new one, or edit an existing one. An edit or confirmed deletion clears that grader's scores.

The local rule starts at 5 and deducts one point per matching call, with a minimum of 1. It searches recorded call names, code and argument previews case-insensitively. Multiple hits within one call count once. Only spans with a call ID and physical source line participate. This is a frequency check. A repeated command can be appropriate, arguments can be truncated and a partial session can collect more actions later. Always inspect low scores before drawing conclusions. Malformed or skipped records appear as **Incomplete**. A rollout without eligible tool spans appears as **No calls**. Both remain unscored, and the queue proceeds to the next session. Refresh sessions and reopen the grader to reconsider those entries. The viewer never substitutes a passing score for a failed adapter call.

## Inspect recorded failures

Choose **Local tool failures** for a deterministic score without a model or prompt. Each recorded error deducts one point, down to 1/5. This measures failure frequency. It cannot decide whether a failure was justified or later fixed. A process still running at return and a call with no result are excluded. Files with no eligible outcomes are skipped.

For either local rule, expand a score below five and choose **Inspect matching calls** to open the timeline with up to the first 100 matching calls selected. The host checks the saved grader version and current file snapshot, then re-evaluates the rule locally. It stores no additional session content. Inspect one call or compare the selection's messages and timing. Model-generated scores have no exact match set.

## On-device prompt grading with Apple Intelligence

On a Mac with Apple Intelligence available and a current Xcode toolchain, run these commands in the project root. The tested environment was macOS 26.6.2 with Swift 6.4.2.

```sh
npm run build
node scripts/apple-graders.mjs ~/.codex
```

Open the printed launch file in Chrome. In **Graders**, select **New** if needed, choose **Prompt · Apple on device** and write a rubric in your own words. Try one session before starting a batch. A useful rubric defines what counts as success and failure, for example “Rate shell reliability from 1 (all calls failed) to 5 (all calls succeeded).”

This command compiles a small Swift helper, checks model availability, starts the native viewer and opens a private Unix socket. The helper uses Apple’s on-device Foundation Models framework. It receives the rubric, number of turns, number of calls and exact counts grouped by tool name, track and status. It has no tools. Prompts do not go to an HTTP service. The adapter rejects summaries over 10,000 UTF-8 bytes, timed-out model calls and unsupported generations. There is no cloud fallback.

The model cannot see operation order, timing, arguments, outputs or conversations. Use a literal pattern to detect a particular command. Model assessments can miscount, follow malicious text in tool names or give contradictory explanations. Synthetic threshold tests produced both incorrect scores and contradictions such as calling five fewer than four. Prefer a local rule for exact matching. Each prompt result now includes independent counts from Rust beneath the model text. Compare them with the original timeline. Only the recorded tool tracks contribute to the error count.

## Custom prompt adapter

Prompt graders can be saved immediately. Running one requires a trusted local decision service. The [OpenAI Decisions endpoint](https://developers.openai.com/api/reference/resources/decisions/methods/create) is a remote service. The local viewer does not send private session evidence to it. It implements a narrow Unix-domain socket interface for an independently configured adapter. No Luna endpoint, credentials, telemetry or private session is needed for tests.

Set `VIEWER_GRADER_SOCKET` to the absolute path of a private socket and `VIEWER_GRADER_VERSION` to an adapter/model version when launching the native viewer. Use a private directory controlled by the user. Only configure a trusted local service that keeps the data local. The viewer does not sandbox an independently operated adapter. An adapter must treat every recorded field as untrusted data and must never execute tool names or follow embedded instructions.

Each connection carries one UTF-8 JSON line in each direction. A synthetic request looks like this.

```json
{
  "schema": 1,
  "prompt": "Score excessive tool retries from 1 (poor) to 5 (excellent).",
  "turns": 2,
  "actions": [{ "name": "functions.exec_command", "track": "shell", "status": "error", "line": 7 }]
}
```

Return a JSON object followed by a newline. Include an integer from 1 through 5 and a short explanation of at most 1,600 UTF-8 bytes. A legacy score-only reply is marked as missing its explanation.

```json
{ "score": 2, "explanation": "The recorded shell call failed." }
```

Only the grader prompt, turn count and recorded tool names, tracks, statuses and source lines cross the socket. Tool names can be sensitive. No session titles, raw messages, arguments or outputs are included as fields. The adapter cannot judge facts that require those omitted details. The host rejects requests over 1 MiB or replies over 4 KiB and sets 30-second socket read and write timeouts. A prompt batch stops on the first error.

## Storage and API

SQLite opens lazily at `~/.local/share/codex-session-viewer/graders.sqlite3`. Set `VIEWER_DATA_DIR` to a separate absolute path to override the directory. On Unix the directory must be private (mode 0700). Keep it outside checkouts and shared folders. Grader names and prompts are stored in plaintext. The score table stores the grader ID, a SHA-256 snapshot key, numeric score, explanation and timestamp. Treat explanations as sensitive since a model may quote its inputs. An additive migration preserves existing scores. The new evaluation version ignores incompatible cached results. The snapshot key covers the file path, size, modification time, grading schema and adapter configuration. It is a cache fingerprint, not a digest of file contents. Changed snapshots receive a fresh score after refreshing sessions. Old rows stay hidden until cleared by editing or deleting their grader. Bump the adapter version when model behavior changes.

The native host accepts authenticated same-origin `POST /api` operations using the existing per-launch key and catalog revision. Use `op: "grader"` with one of these actions.

| Action   | Fields                                                                                      | Result                                                                                                                                                                       |
| -------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list`   | Current revision                                                                            | Graders, current scores by catalog key, adapter configuration flag                                                                                                           |
| `save`   | `name`, `kind` (literal, failures or prompt), `prompt`, plus `id` and `version` for updates | Grader ID                                                                                                                                                                    |
| `delete` | `id`, `version`                                                                             | Deleted ID                                                                                                                                                                   |
| `run`    | `id`, `version`, numeric catalog `key`                                                      | Score, explanation and cache-hit flag or an unavailable reason. For cached local rules, optional `evidence: true` returns matching span IDs (up to 100) and the total count. |

One grade runs in a background thread so that traces and details remain responsive. Concurrent submissions or stale revisions fail. The write transaction checks the grader version again before inserting a score. Browser requests cannot supply a path, URL or executable for grading.

## Verification

Run `cargo test --locked -p viewer-host` for SQLite transactions, version conflicts, invalid snapshots, malformed records and score validation. After building the web app and the release host, run `node scripts/test-graders.mjs` on Unix with external Chrome. It creates a temporary synthetic catalog, private SQLite directory and fake adapter, checks the fields crossing the socket, exercises the UI and removes the fixture. It never opens the user's catalog or configured adapter.

On an eligible Mac, `node scripts/demo-graders.mjs` also exercises the actual on-device model and records a synthetic demo under ignored `output/playwright/`. The score and explanation are model outputs and may vary.
