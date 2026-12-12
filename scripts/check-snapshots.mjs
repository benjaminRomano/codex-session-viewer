// Fixed synthetic inputs only. Never accept session paths or enumerate the user's catalog.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  initSync,
  MetadataScanner,
  SessionParser,
  DetailParser,
  analyze_sessions,
} from '../src/wasm/session_parser.js';

const update = process.argv[2] === '--update';
if (process.argv.length !== (update ? 3 : 2) || (update && process.env.CI)) {
  throw new Error(
    'Run without arguments to check, or use --update outside CI to replace the snapshot.',
  );
}
const directory = new URL('../tests/fixtures/rollouts/', import.meta.url);
const expected = new URL('expected.snap', directory);
const native = fileURLToPath(new URL('../target/release/session-parser', import.meta.url));
initSync({ module: readFileSync(new URL('../src/wasm/session_parser_bg.wasm', import.meta.url)) });

function compare(input, args, actual) {
  const reference = JSON.parse(execFileSync(native, args, { input, encoding: 'utf8' }));
  assert.deepEqual(actual, reference);
  return actual;
}

// Split UTF-8 scalars and escaped fields exactly the same way on every run.
function scan(Parser, bytes) {
  const parser = new Parser();
  try {
    for (let i = 0; i < bytes.length; i++) parser.push_bytes(bytes.subarray(i, i + 1));
    return JSON.parse(parser.finish());
  } finally {
    parser.free();
  }
}

function details(bytes, span) {
  const { sourceLine, outputLine, callId } = span;
  const selector = JSON.stringify({ sourceLine, outputLine, callId });
  const reader = new DetailParser(selector);
  try {
    reader.push(bytes.toString('utf8'));
    return compare(bytes, ['--details', selector], JSON.parse(reader.finish()));
  } finally {
    reader.free();
  }
}

const files = [
  'sessions/rollout-coordinator.jsonl',
  'archived_sessions/rollout-review.jsonl',
  'sessions/rollout-audit.jsonl',
];
const traces = files.map((file) => {
  const input = readFileSync(new URL(file, directory));
  const metadata = compare(input, ['--metadata'], scan(MetadataScanner, input));
  const trace = compare(input, [], scan(SessionParser, input));
  assert.deepEqual(metadata, trace.metadata);
  return trace;
});
const { id, startTime, endTime } = traces[0].metadata;
const payload = JSON.stringify(traces);
const graph = compare(
  payload,
  ['--analyze', id, String(startTime), String(endTime)],
  JSON.parse(analyze_sessions(payload, id, startTime, endTime)),
);

// Use agent names and physical source lines so aggregate diffs stay local
// even if the parser allocates a new internal ID midway through a session.
const aliases = new Map(traces.map((t) => [t.metadata.id, t.metadata.agentName]));
const refs = new Map();
for (const { metadata, spans } of traces) {
  for (const span of spans) {
    assert.ok(!refs.has(span.id), 'Duplicate span ID');
    refs.set(span.id, metadata.agentName + '/' + (span.sourceLine ?? '-') + '/' + span.track);
  }
}
const ref = (key) => {
  assert.ok(refs.has(key), 'Dangling span reference');
  return refs.get(key);
};
const lines = [
  '# Times in milliseconds from coordinator start. References use Agent/physical line/track.',
];
function row(...columns) {
  lines.push(
    columns.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' | '),
  );
}
function time(start, end = start) {
  return start === end
    ? String(start - startTime)
    : [start - startTime, end - startTime].join('..');
}
for (const [i, trace] of traces.entries()) {
  const { metadata: m, turns, spans, logEntries, warnings } = trace;
  const input = readFileSync(new URL(files[i], directory));
  lines.push('', '# ' + files[i]);
  row(
    'session',
    m.agentName,
    m.agentPath,
    m.title,
    m.model,
    m.recordCount,
    m.parentId ? aliases.get(m.parentId) : '-',
    m.childIds.map((id) => aliases.get(id)),
    warnings,
  );
  for (const t of turns)
    row(
      'turn',
      t.id,
      time(t.startTime, t.endTime),
      t.status,
      t.sourceLine,
      t.terminalLine ?? '-',
      t.durationMs ?? '-',
      t.firstTokenMs ?? '-',
    );
  for (const span of spans) {
    const {
      startTime: start,
      endTime: end,
      name,
      status,
      outputLine,
      timingLine,
      cellWindow,
      usage,
      processId,
      processState,
      compactionResponseId,
      windowNumber,
    } = span;
    row('span', time(start, end), ref(span.id), name, status, {
      outputLine,
      timingLine,
      parent: cellWindow ? ref(cellWindow) : undefined,
      usage,
      processId,
      processState,
      compactionResponseId,
      windowNumber,
    });
    if (span.sourceLine && !usage && span.track !== 'turns') {
      const { code, args, output, prompt, warnings } = details(input, span);
      row('detail', {
        code,
        args: args === code ? undefined : args,
        output,
        prompt,
        warnings: warnings?.length ? warnings : undefined,
      });
    }
  }
  for (const e of logEntries)
    row('entry', time(e.timestamp), ref(e.spanId), e.role, e.phase ?? '-', e.title);
}
lines.push('', '# Graph');
row('concurrency', graph.parallelism.peak, graph.parallelism.overlapMs);
for (const f of graph.flows)
  row(
    'link',
    f.kind,
    ref(f.sourceSpanId),
    ref(f.targetSpanId),
    time(f.sourceTime, f.targetTime),
    f.inferred ? 'timing' : 'shared ID',
  );
row('path', graph.path.total, graph.path.observed, graph.path.inferred);
for (const s of graph.path.segments)
  row('segment', time(s.start, s.end), ref(s.span.id), s.span.name);
for (const s of graph.statistics) row('stat', s.track, s.name, s.count, s.total, s.max);

if (update) {
  writeFileSync(expected, lines.join('\n') + '\n');
  console.log('Updated synthetic snapshot. Review tests/fixtures/rollouts/expected.snap.');
} else {
  const previous = readFileSync(expected, 'utf8').split(/\r?\n/);
  lines.push('');
  for (let i = 0; i < Math.max(previous.length, lines.length); i++) {
    assert.equal(lines[i], previous[i], 'Synthetic trace changed at expected.snap line ' + (i + 1));
  }
  console.log(
    'Synthetic snapshots passed: native and byte-stream WASM metadata, traces, details and graph.',
  );
}
