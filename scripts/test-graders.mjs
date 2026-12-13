// Synthetic native-catalog walkthrough. To record the same flow, pass
// --record /absolute/path/to/video.webm (Chrome required).
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import assert from 'node:assert/strict';

const video = process.argv[2] === '--record' && process.argv[3];
if (process.argv.length > 2 && (!video || !isAbsolute(video) || !video.endsWith('.webm')))
  throw Error('Expected --record with an absolute .webm output path');
const fixture = await mkdtemp(join(tmpdir(), 'grade-'));
const socket = join(fixture, 'a');
const prompt = 'Give 2 for a recorded tool failure and 5 for a clean run.';
let server, browser;
let calls = 0;
const adapter = createServer((client) => {
  let line = '';
  client.setEncoding('utf8');
  client.on('data', (chunk) => {
    line += chunk;
    if (!line.endsWith('\n')) return;
    const body = JSON.parse(line);
    assert.deepEqual(Object.keys(body).sort(), ['actions', 'prompt', 'schema', 'turns']);
    assert.equal(body.schema, 1);
    assert.equal(body.prompt, prompt);
    assert.ok(body.actions.length > 0);
    for (const action of body.actions)
      assert.deepEqual(Object.keys(action).sort(), ['line', 'name', 'status', 'track']);
    calls++;
    const failed = body.actions.some((action) => ['error', 'failed'].includes(action.status));
    client.end(
      JSON.stringify({
        score: failed ? 2 : 5,
        explanation: failed
          ? 'Mock adapter found a tool error.'
          : 'Mock adapter found no tool errors.',
      }) + '\n',
    );
  });
});
try {
  await new Promise((resolve, reject) => adapter.once('error', reject).listen(socket, resolve));
  const active = join(fixture, 'sessions');
  const archived = join(fixture, 'archived_sessions');
  await mkdir(active);
  await mkdir(archived);
  for (const name of ['root', 'parser', 'review', 'timeline']) {
    await copyFile(
      'public/demo/demo-' + name + '.jsonl',
      join(active, 'rollout-' + name + '.jsonl'),
    );
  }
  for (const file of [
    'sessions/rollout-coordinator.jsonl',
    'sessions/rollout-audit.jsonl',
    'archived_sessions/rollout-review.jsonl',
  ]) {
    await copyFile(join('tests/fixtures/rollouts', file), join(archived, file.split('/').at(-1)));
  }
  server = spawn(join(process.cwd(), 'target', 'release', 'viewer-host'), [fixture], {
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      TMPDIR: fixture,
      VIEWER_GRADER_SOCKET: socket,
      VIEWER_DATA_DIR: join(fixture, 'db'),
    },
  });
  const lines = createInterface({ input: server.stdout });
  const line = (await lines[Symbol.asyncIterator]().next()).value;
  const url = line.match(/file:\/\/.+?(?= in Chrome)/)[0];
  browser = await chromium.launch({ channel: 'chrome' });
  const size = { width: 1440, height: 900 };
  const context = await browser.newContext({
    viewport: size,
    recordVideo: video ? { dir: fixture, size } : undefined,
  });
  const page = await context.newPage();
  const recording = page.video();
  page.setDefaultTimeout(15000);
  let errors = 0;
  page.on('pageerror', () => errors++);
  let origin;
  await page.route('**/*', (route) => {
    const target = new URL(route.request().url());
    if (target.href === url) return route.continue();
    if (!origin && target.hostname === '127.0.0.1' && target.protocol === 'http:')
      origin = target.origin;
    if (origin && target.origin === origin) return route.continue();
    errors++;
    return route.abort();
  });
  await page.goto(url, { waitUntil: 'commit' });
  await page.waitForURL((url) => url.hostname === '127.0.0.1' && !url.hash);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const pause = async (ms = 750) => {
    if (video) await page.waitForTimeout(ms);
  };
  async function click(locator) {
    if (video) {
      await locator.hover();
      await pause(230);
    }
    await locator.click();
  }
  async function type(locator, value) {
    await locator.fill('');
    if (video) await locator.pressSequentially(value, { delay: 26 });
    else await locator.fill(value);
  }
  const save = async (name, text) => {
    await type(page.getByLabel('Name', { exact: true }), name);
    if (text) await type(page.locator('.graders textarea'), text);
    await pause();
    await click(button('Save grader'));
  };
  const batch = async () => {
    await pause();
    await click(button('Grade unscored (7)'));
    await page.locator('.grade-score').nth(6).waitFor();
    await pause();
  };
  const parser = page.locator('.grader-list > div').filter({ hasText: 'Parse session records' });
  const grader = page.getByLabel('Grader', { exact: true });
  const method = page.getByLabel('Method');
  const archive = page.getByLabel('Archive filter');
  await page.locator('.session-row').nth(1).waitFor();
  assert.equal(page.workers().length, 0, 'Native listing should not start browser workers');
  await pause();
  await archive.selectOption('archived');
  await page.locator('.session-row').filter({ hasText: 'Check the release' }).waitFor();
  assert.equal(await page.locator('.session-row').count(), 1);
  await pause();
  await archive.selectOption('all');
  await page.locator('.session-row').nth(1).waitFor();
  await click(button('Graders'));
  await save('Repeated shell calls', 'functions.exec_command');
  await batch();
  assert.equal(calls, 0);
  await click(page.locator('.grade-distribution button').first());
  assert.equal(await page.locator('.grade-score').count(), 2);
  await click(parser.locator('.grade-score'));
  await page.getByText(/4 of 6 tool calls matched/).waitFor();
  await pause(1450);
  await click(button('Inspect matching calls'));
  await page.locator('.spans-table tbody tr').nth(3).waitFor();
  await pause(1600);
  await click(button('Graders'));
  await click(button('New'));
  await method.selectOption('prompt');
  await save('Reliability · mock adapter', prompt);
  await batch();
  assert.equal(calls, 7);
  await page.getByLabel('Scores 1–2').check();
  await page.locator('.grade-score').nth(1).waitFor();
  assert.equal(await page.locator('.grade-score').count(), 2);
  await click(parser.locator('.grade-score'));
  await page.getByText(/Mock adapter found a tool error/).waitFor();
  await page
    .locator('.grade-explanation')
    .filter({ hasText: 'Calls by track · code 1, files 1, shell 4 · Errors 1' })
    .waitFor();
  assert.equal(await button('Inspect matching calls').count(), 0);
  await mkdir('output/playwright', { recursive: true });
  await page.screenshot({ path: 'output/playwright/graders.png' });
  await pause(1550);
  await click(button('Close graders'));
  await click(button('Graders'));
  await page.locator('.grade-score').nth(6).waitFor();
  assert.equal(await grader.locator('option:checked').textContent(), 'Reliability · mock adapter');
  assert.equal(calls, 7);
  await click(button('Delete'));
  await click(button('Delete grader and scores'));
  await grader.locator('option', { hasText: 'Reliability' }).waitFor({ state: 'detached' });
  await click(button('Edit'));
  await method.selectOption('failures');
  await save('Tool reliability');
  await batch();
  await click(button('Close graders'));
  await click(button('Thread'));
  await button('Failures').click();
  await pause();
  await click(button('Graders'));
  await click(parser.locator('.grade-score').filter({ hasText: '4 / 5' }));
  await page.getByText(/with recorded outcomes failed/).waitFor();
  await page.screenshot({ path: 'output/playwright/grader-matches.png' });
  await pause(1350);
  await click(button('Inspect matching calls'));
  await page
    .locator('.span-detail .code-block')
    .filter({ hasText: 'cargo test --test missing' })
    .waitFor();
  await page
    .locator('.span-detail .output-block')
    .filter({ hasText: 'no test target named missing' })
    .waitFor();
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.timeline-canvas');
    return canvas?.width > 300 && canvas.getContext('2d').getImageData(3, 3, 1, 1).data[3] === 255;
  });
  await page.screenshot({ path: 'output/playwright/grader-evidence.png' });
  await pause(2100);
  assert.equal(calls, 7);
  assert.equal(errors, 0);
  await context.close();
  if (video) await recording.saveAs(video);
  console.log(
    'Native Chrome passed · archive filter, SQLite, prompt cache, pattern and failure evidence',
  );
} finally {
  await browser?.close();
  if (server && server.exitCode === null) {
    const ended = once(server, 'exit');
    server.kill();
    await ended;
  }
  adapter.close();
  await rm(fixture, { recursive: true, force: true });
}
