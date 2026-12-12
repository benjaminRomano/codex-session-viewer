// Offline Chrome smoke test with a synthetic one-reply prompt adapter.
// No real catalog or configured adapter can be selected by this script.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const fixture = await mkdtemp(join(tmpdir(), 'grade-'));
const socket = join(fixture, 'a');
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
    assert.equal(body.prompt, 'Synthetic policy');
    assert.ok(body.actions.length > 0);
    for (const action of body.actions)
      assert.deepEqual(Object.keys(action).sort(), ['line', 'name', 'status', 'track']);
    calls++;
    client.end('{"score":2,"explanation":"Synthetic failures repeated."}\n');
  });
});
try {
  await new Promise((resolve, reject) => adapter.once('error', reject).listen(socket, resolve));
  for (const [name, folder] of [
    ['root', 'sessions'],
    ['parser', 'archived_sessions'],
  ]) {
    await mkdir(join(fixture, folder));
    await copyFile(
      'public/demo/demo-' + name + '.jsonl',
      join(fixture, folder, 'rollout-' + name + '.jsonl'),
    );
  }
  server = spawn(join(process.cwd(), 'target', 'release', 'viewer-host'), [fixture], {
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...process.env,
      TMPDIR: fixture,
      VIEWER_GRADER_SOCKET: socket,
      VIEWER_DATA_DIR: join(fixture, 'db'),
    },
  });
  const lines = createInterface({ input: server.stdout });
  const line = (await lines[Symbol.asyncIterator]().next()).value;
  const url = line.match(/file:\/\/.+?(?= in Chrome)/)[0];
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  let errors = 0;
  page.on('pageerror', () => errors++);
  await page.route('**/*', (route) => {
    if (['127.0.0.1', ''].includes(new URL(route.request().url()).hostname))
      return route.continue();
    errors++;
    return route.abort();
  });
  await page.goto(url, { waitUntil: 'commit' });
  await page.waitForURL((url) => url.hostname === '127.0.0.1');
  const button = (name) => page.getByRole('button', { name, exact: true });
  const save = async (name, prompt) => {
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.locator('.graders textarea').fill(prompt);
    await button('Save grader').click();
  };
  await button('Graders').click();
  await save('Repeated calls', 'functions.');
  await button('Grade unscored (2)').click();
  await page.locator('.grader-list strong').nth(1).waitFor();
  await page.getByText('1 / 5', { exact: true }).first().waitFor();
  assert.equal(calls, 0);
  await page.locator('.grade-score').first().click();
  await page.getByText(/of .* tool calls matched/).waitFor();
  await page.locator('.grade-distribution button').first().click();
  assert.equal(
    await page.locator('.grade-distribution button').first().getAttribute('aria-pressed'),
    'true',
  );
  await button('Inspect matching calls').click();
  await page.locator('.spans-table tbody tr').first().waitFor();
  await button('Graders').click();
  await button('Edit').click();
  await page.getByLabel('Method').selectOption('prompt');
  await save('Prompt checks', 'Synthetic policy');
  await button('Grade unscored (2)').click();
  await page.locator('.grader-list strong').nth(1).waitFor();
  assert.equal(calls, 2);
  await page.getByLabel('Scores 1–2').check();
  assert.equal(await page.locator('.grader-list strong').count(), 2);
  await mkdir('output/playwright', { recursive: true });
  await page.screenshot({ path: 'output/playwright/graders.png' });
  await button('Close graders').click();
  await button('Graders').click();
  await page.locator('.grader-list strong').nth(1).waitFor();
  assert.equal(calls, 2);
  await page.locator('.grade-score').first().click();
  await page.getByText(/Synthetic failures repeated/).waitFor();
  assert.equal(await button('Inspect matching calls').count(), 0);
  await button('Delete').click();
  await button('Delete grader and scores').click();
  await page.getByLabel('Name', { exact: true }).waitFor();
  await page.getByLabel('Method').selectOption('failures');
  await page.getByLabel('Name', { exact: true }).fill('Tool reliability');
  await button('Save grader').click();
  await button('Grade unscored (2)').click();
  await page.locator('.grader-list strong').nth(1).waitFor();
  await button('Close graders').click();
  await button('Thread').click();
  await button('Graders').click();
  await page.locator('.grade-score').filter({ hasText: '4 / 5' }).click();
  await page.getByText(/with recorded outcomes failed/).waitFor();
  await page.screenshot({ path: 'output/playwright/grader-matches.png' });
  await button('Inspect matching calls').click();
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
  assert.equal(calls, 2);
  assert.equal(errors, 0);
  console.log('Local graders passed · Chrome, SQLite, literal and synthetic prompt checks');
} finally {
  await browser?.close();
  server?.kill();
  adapter.close();
  await rm(fixture, { recursive: true, force: true });
}
