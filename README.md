# Codex Session Viewer

See where your Codex sessions spend time. Follow model activity, tool calls, waits,
and sub-agent communication on a Perfetto-style timeline, then jump into the
corresponding conversation or code.

Open existing JSONL files in the browser with Rust/WASM, or run a native Rust
catalog on your own machine. The hosted viewer has no session upload endpoint.
Treat shared rollouts as sensitive. A file can include prompts, paths, code and command output.

## What you can explore

- **Sessions and archives.** Search top-level threads by title, inspect their
  model, turn count and descendants, then focus on a whole session, one turn or
  a particular agent.
- **Parallel work.** Each agent has tracks for recorded reasoning, response usage,
  commands, tool calls, code mode, delegation, messages and waits. The Messages
  row combines user, assistant, commentary and final-answer events. Code mode
  packs cells and matching actions into one async track. Overlaps use separate
  layers and later spans reuse the first available space. Failed spans carry a red × and retain recorded error output.
- **Communication.** Orange links connect dispatches and messages to their receiving
  agents. Show all links or just those connected to your selection.
- **Split** keeps Thread beside the timeline, or below it in a narrow window.
  Select a span to follow its entry. Choose an entry to focus its span at the
  current zoom. **Thread** opens the full-page chronological feed. Filter by
  agent or activity, search previews, expand full contents, or select an entry
  to center it on the timeline without changing zoom.
- **Find** highlights matching actions. Search by operation, track or command,
  choose an exact action name, or narrow the results by agent and failures.
  **Only matches** hides unrelated spans while preserving the time scale.
  **Select matches** sends the result set to Selection for inspection, messages
  or a summary. The Thread filters remain independent for context.
- **Latency.** Select multiple spans, measure an interval, compare operation
  statistics, or follow the critical path through child-agent completion joins.
  Review observed and unattributed time beside the path. Click a segment to
  inspect its source, or a breakdown bar to jump to the longest contributing segment.
  F and M focus and measure the selected segment. Select a Statistics row to
  inspect all matching spans. Sort statistics by count, total, average or longest
  duration. Bars compare summed duration with the largest operation.
- **Large histories.** Streaming WASM parsing, bounded worker concurrency, cached
  metadata and eager descendant loading keep indexing separate from interaction.

## Open the viewer

Use [codex-session-viewer.vercel.app](https://codex-session-viewer.vercel.app) in
Chrome or Edge. No installation is needed. Choose **Explore example** to try a
synthetic trace, or **Open folder** to read your local Codex sessions. Files stay
in your browser. You can also drop one or several .jsonl files anywhere or use
**Open files**. Include the parent and its agents together. The viewer opens a
single connected root or lists independent sessions. A renamed file is fine.

Drag across tracks or Shift-click slices. **Spans** lists the operations in time
order, **Messages** shows matching log entries and **Summary** aggregates those
operations. Elapsed time includes gaps. Summed durations may overlap. Select a
code cell for individual actions recorded within it. Double-click the time ruler to reset zoom.

## Run locally

The web toolchain uses native TypeScript 7, Vite 8/Oxc, Vitest 5, type-aware Oxlint,
and oxfmt. `npm run lint` checks the existing TypeScript safety and React hook rules;
`npm run format` applies the shared formatting defaults.

You need **Node.js 24.20.0** (`nvm use`), **npm 12.0.2**, **Rust 1.98.1**, and **wasm-bindgen-cli 0.2.128**.

```sh
git clone https://github.com/benjaminRomano/codex-session-viewer.git
cd codex-session-viewer
nvm install && nvm use
npm install --global npm@12.0.2
rustup toolchain install 1.98.1 --component rustfmt,clippy --target wasm32-unknown-unknown
cargo +1.98.1 install wasm-bindgen-cli --version 0.2.128 --locked
npm ci
npm run build:wasm
npm run dev
```

Open **http://127.0.0.1:5173** in Chrome or Edge. Choose **Explore example** for a
synthetic four-agent trace, or **Open folder** to select `~/.codex`.

On macOS, press **⌘ ⇧ G** in the folder picker and enter `~/.codex`.
**⌘ ⇧ .** reveals hidden folders. The opening dialog also walks you through these
steps. Firefox and Safari can use the folder-import fallback.

The viewer reads only `sessions/`, `archived_sessions/`, and the title index
`session_index.jsonl`. Your files are never modified. Native directory handles
are saved in IndexedDB and their metadata is cached in localStorage. Reloads
reconnect when permission remains granted; the browser may require another click
after a restart. Folder imports cache only the current selection because browsers
do not expose their directory identity.

For native disk access, run the following after setup.

```sh
npm run build
npm run local -- ~/.codex
```

Open the printed file URL in Chrome. Keep that launch file private. It authorizes
the tab to access a read-only session catalog on a random loopback port. Ctrl+C
stops the server. Remove any remaining launch file after shutdown. Links require
the same running server and an authorized browser tab. **Local server** returns
to the catalog after importing files. [Experimental local graders](docs/graders.md)
save prompts, explanations and scores in a separate SQLite database. Local rules can count tool errors or literal matches and select the matching calls directly on the timeline. Run
`npm run local:apple -- ~/.codex` after building for opt-in Apple Intelligence grading
on supported Macs. Use `npm run demo:graders` to try it with synthetic sessions.

Use **Session info** in the sidebar to copy a session ID and inspect parser warnings. Include that ID when reporting a timing or content
problem; see the [regression workflow](docs/contributing.md#session-bug-reports-and-regressions).

Select a thread to replace the session list with its agent tree and turn controls.
Click the agent count to fold the tree while keeping the turns available.
The menu in the top left hides the whole sidebar. **All sessions** returns to
the list. Descendants load automatically, including files in the archive.

Use the layout button at the end of the panel tabs to dock on the right or
below the timeline. Drag the divider or focus it and use the arrow keys.
The right column stays reserved across selections and tab changes. Closing
it restores the full-width trace and a collapsed bottom panel. The browser
remembers the dock position, side width, and tree visibility. Narrow windows
temporarily stack the panel below the timeline.

See [synthetic snapshots](docs/trace-snapshots.md) for the small, committed
three-agent parser regression and how to review an intentional diff.

## Large synthetic example

Run `node scripts/trace-family.ts --write-example` with the pinned Node version.
Open the printed directory as a Codex folder. The six files include an archived
agent, an interrupted agent and 600 parallel command batches on each of four
workers. The generator writes synthetic records only and runs no sample commands.

Select the first Code mode cell around 7 seconds and press F to inspect a failed
nested command. The launch and later poll have the same process ID. Only their
observed intervals are timed. Press C to follow the blocking path through Review
and back to the coordinator at 190 seconds. The first wait times out and has no
completion link. The automated contract uses the same generator.

## Timeline controls

| Input         | Action                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------ |
| /             | Find actions. Enter advances and Shift + Enter goes back. Escape in Find clears the search |
| W / S         | Zoom in / out                                                                              |
| A / D         | Pan left / right                                                                           |
| Ctrl + wheel  | Zoom at the pointer                                                                        |
| Shift + drag  | Pan                                                                                        |
| Drag          | Select spans across tracks                                                                 |
| Shift + click | Add or remove a span                                                                       |
| F             | Center selected spans at 80% width; fit the current scope if nothing is selected           |
| C             | Toggle the critical path                                                                   |
| M             | Measure the selection or drag a measurement                                                |
| >             | Toggle all communication links                                                             |
| <             | Toggle links connected to selected spans                                                   |
| [ / ]         | Follow incoming / outgoing links                                                           |

Selected-span links are enabled initially. All links take precedence when enabled;
turn them off to return to selected-only mode if selected-span links remain enabled,
or to hide links if both options are off. Click the keyboard icon for help.

## Verify and benchmark

```sh
npm run build                 # Rust → WASM and production assets
npm run check                 # lint, format, types, unused code, frontend and Rust tests
bash scripts/test-wasm.sh      # native/WASM parsing, streaming, analysis and detail parity
npx playwright install chrome
npm run test:e2e              # isolated external Google Chrome
cargo bench --locked -p session-parser --bench loading
npm run bench:browser
npm run bench:catalog         # 2,000 synthetic Chrome directory handles, cold and refresh
npm run bench:host
node scripts/test-graders.mjs
```

Oxlint includes type-aware TypeScript and React hook rules. oxfmt, Knip,
rustfmt and strict Clippy are required locally and in CI. Use `npm run format`
and `npm run format:rust` before submitting changes. CI verifies the Rust engine
on Linux/macOS, exercises the browser against WASM, and publishes a static build
artifact. Successful main pushes automatically deploy that exact artifact to
Vercel; pull requests only verify. See [deployment setup](docs/deployment.md) for
credentials, manual publication and rollback. The hosted app has a dedicated
origin. Its folder permissions and cache are separate from localhost.

Real-data benchmarks are opt-in and report aggregate timings/counts:

```sh
npm run bench:corpus -- ~/.codex/sessions ~/.codex/archived_sessions
npm run bench:corpus -- ~/.codex/sessions ~/.codex/archived_sessions --trace
npm run bench:browser -- --directory ~/.codex
npm run bench:host -- --directory ~/.codex
```

See [current measurements](docs/implementation-notes.md) and [earlier measurements](docs/implementation-notes-loading.md) for methodology,
cache scope and completed measurements. Reports, browser profiles, screenshots and
generated WASM stay ignored. Fixtures are synthetic.

## Architecture and format notes

Rust owns record normalization, failures, agent relationships, log projections,
statistics and critical-path reconstruction. TypeScript owns filesystem access,
caching, loading coordination and presentation. The [architecture](docs/architecture.md)
includes the repository map and engine contracts; [session formats](docs/session-format.md)
describe thread metadata, the title index, JSONL events and archive compatibility.

**Unattributed** marks uncovered turn time. **Response usage** marks accounting
events. Neither measures inference requests. Turn latency and first-token time
are shown only when recorded. Critical paths reconstruct possible blocking chains. Some older payloads are encrypted, and compressed,
reverted or segmented `history_base` layouts need additional version-resolution
support. Full details retain the recorded contents; giant payloads use separate
content pages. Cached/exported metadata may contain prompt-derived titles and
agent descriptions, so treat an exported index as personal data.

Development references: [quality gates](docs/contributing.md),
[current tasks](TASKS.md), [implementation history](docs/implementation-notes.md),
[loader design](docs/loading.md), and [Perfetto ports](docs/perfetto-reference.md).

## License

This project is licensed under the [Apache License, Version 2.0](LICENSE).

Perfetto-derived colors and navigation retain Apache 2.0 attribution and the
[upstream license](docs/licenses/Perfetto-LICENSE.txt). This is an independent
viewer; it does not embed the complete Perfetto application.

### Session and turn links

Open `/session/<session-id>` or `/session/<session-id>/turn/<turn-id>` on the hosted
viewer. **Copy session link** / **Copy turn link** shares the current scope. The
recipient needs the matching local rollout and browser folder permission; a link
does not transfer session data or grant access to files.

The linked-session flow locates the rollout by filename inside `sessions/` or
`archived_sessions/` and parses only that file. It skips the library index and
descendants. Choose the individual rollout file when folder access is unavailable.
A missing turn produces a notice and displays the whole session; an absent session
or mismatched file produces an error. **Refresh** scans the library for normal browsing.
