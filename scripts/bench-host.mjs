// Runs the production build in an isolated browser. Real inputs are opt-in.
// Do not enable traces, HAR capture, screenshots, request dumps or page logging.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const fixture = await mkdtemp(join(tmpdir(), 'trace-host-'));
let browser, server;
const real = process.argv[2] === '--directory' && process.argv[3];
let phase = 'startup';
try {
  if (!real) {
    for (const dir of ['sessions', 'archived_sessions']) await mkdir(join(fixture, dir));
    for (const name of ['root', 'parser', 'review', 'timeline'])
      await copyFile(
        'public/demo/demo-' + name + '.jsonl',
        join(
          fixture,
          name === 'parser' ? 'archived_sessions' : 'sessions',
          'rollout-' + name + '.jsonl',
        ),
      );
    await writeFile(join(fixture, 'sessions', 'other.jsonl'), '{}');
  }
  server = spawn(join(process.cwd(), 'target', 'release', 'viewer-host'), [real || fixture], {
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, TMPDIR: fixture },
  });
  const lines = createInterface({ input: server.stdout });
  const line = (await lines[Symbol.asyncIterator]().next()).value;
  const link = fileURLToPath(line.match(/file:\/\/.+?(?= in Chrome)/)[0]);
  const [, origin, key] = (await readFile(link, 'utf8')).match(
    /(http:\/\/127\.0\.0\.1:\d+)\/#local=([a-f0-9]+)/,
  );
  async function query(body, token = key, site = origin) {
    return fetch(origin + '/api', {
      method: 'POST',
      headers: { origin: site, 'x-viewer-key': token },
      body: JSON.stringify(body),
    });
  }
  phase = 'origin isolation';
  assert.equal((await query({ op: 'list' }, 'wrong')).status, 403);
  assert.equal((await query({ op: 'list' }, key, 'https://example.org')).status, 403);
  assert.equal((await fetch(origin + '/session_index.jsonl')).status, 404);
  async function timed(body) {
    const begin = performance.now();
    const response = await query(body);
    if (!response.ok) throw new Error();
    const value = await response.json();
    return [value, performance.now() - begin];
  }
  phase = 'disk inventory';
  const [cold, coldMs] = await timed({ op: 'list' });
  const [warm, warmMs] = await timed({ op: 'list' });
  if (!real) {
    assert.equal(cold.sessions.length, 4);
    assert.equal(warm.cacheHits, 4);
  }
  const roots = warm.sessions
    .filter((s) => !s.parentId && s.turnCount)
    .sort((a, b) => a.size - b.size);
  const samples = [];
  phase = 'trace and detail';
  for (const entry of new Set([roots.find((r) => r.size > 200000) ?? roots[0], roots.at(-1)])) {
    const snapshot = { revision: warm.revision, key: entry.key };
    assert.equal((await query({ ...snapshot, revision: cold.revision, op: 'trace' })).status, 409);
    const [trace, loadMs] = await timed({ ...snapshot, op: 'trace' });
    if (trace.metadata.id !== entry.id) throw new Error();
    const last = trace.spans.findLast((s) => s.sourceLine && s.callId);
    let detailMs = null;
    if (last) {
      const [detail, elapsed] = await timed({
        ...snapshot,
        op: 'detail',
        selector: { sourceLine: last.sourceLine, outputLine: last.outputLine },
      });
      detailMs = elapsed;
      if (!real) assert.ok(detail.code || detail.output || detail.args);
    }
    samples.push({ bytes: entry.size, loadMs, detailMs });
  }
  phase = 'external Chrome startup';
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-precise-memory-info'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(15000);
  let errors = 0;
  page.on('pageerror', () => errors++);
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(origin + '/') || url.startsWith('file://')) return route.continue();
    errors++;
    return route.abort();
  });
  await page.goto('file://' + link, { waitUntil: 'commit' });
  phase = 'library';
  await page.locator('.session-row').first().waitFor();
  const root = roots.at(-1);
  await page.getByRole('searchbox').or(page.locator('.search input')).first().fill(root.id);
  const initial = performance.now();
  await page.locator('.session-row').first().click();
  const canvas = page.getByTestId('timeline-canvas');
  await canvas.waitFor();
  const firstPaintMs = performance.now() - initial;
  await page.locator('.trace-info .spin').waitFor({ state: 'detached' });
  await page.locator('#flow-controls button').waitFor();
  phase = 'graph';
  if (!real) assert.equal(await canvas.getAttribute('data-agent-count'), '4');
  await page.locator('#flow-controls button').click();
  await page.waitForFunction(
    () => Number(document.querySelector('.timeline-canvas')?.dataset.enabledFlowCount) > 0,
  );
  const graphMs = performance.now() - initial;
  phase = 'interaction';
  const frame = await page.evaluate(async () => {
    const times = [];
    const next = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const el = document.querySelector('.timeline-canvas');
    const r = el.getBoundingClientRect();
    await next();
    for (let i = 0; i < 36; i++) {
      const start = performance.now();
      el.dispatchEvent(
        new WheelEvent('wheel', {
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
          clientX: r.x + r.width * 0.6,
          deltaY: i % 2 ? 110 : -120,
        }),
      );
      await next();
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    return {
      medianMs: times[18],
      p95Ms: times[34],
      heapMB: performance.memory.usedJSHeapSize / 1e6,
    };
  });
  if (!real) {
    assert.ok(coldMs < 2000 && warmMs < 1000, 'Synthetic native catalog exceeded latency budget');
    assert.ok(
      graphMs < 5000 && frame.p95Ms < 150,
      'Synthetic graph or zoom exceeded latency budget',
    );
  }
  await page.keyboard.press('c');
  await page.locator('.critical-content tbody tr').first().click();
  await page.locator('.critical-content .span-detail-title').waitFor();
  if (!real) await page.screenshot({ path: 'output/playwright/host.png' });
  assert.equal(errors, 0);
  console.log(
    JSON.stringify({
      files: warm.sessions.length,
      errors: warm.errors,
      cacheHits: warm.cacheHits,
      coldMs,
      warmMs,
      samples,
      firstPaintMs,
      graphMs,
      agents: Number(await canvas.getAttribute('data-agent-count')),
      flows: Number(await canvas.getAttribute('data-flow-count')),
      frame,
    }),
  );
  if (warm.errors) process.exitCode = 1;
} catch {
  console.error('Host validation failed during ' + phase);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server?.kill();
  await rm(fixture, { force: true, recursive: true });
}
