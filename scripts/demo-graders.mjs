// Opt-in real Apple on-device scoring, with generated synthetic rollouts only.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const fixture = await mkdtemp(join(tmpdir(), 'demo-'));
const output = 'output/playwright';
let browser, server;
try {
  await mkdir(join(fixture, 'sessions'));
  await mkdir(output, { recursive: true });
  const titles = [
    'Verify the Android release build',
    'Recover the emulator after a timeout',
    'Check device orientation',
    'Refresh the screenshot baseline',
    'Trace startup on a physical device',
    'Compare render times',
    'Update the release notes',
  ];
  for (const [index, title] of titles.entries()) {
    const id = 'example-' + index;
    const records = [];
    function add(type, payload) {
      records.push(
        JSON.stringify({
          timestamp: new Date(Date.UTC(2026, 10, 23 - index, 10, 0, records.length)).toISOString(),
          type,
          payload,
        }),
      );
    }
    add('session_meta', { id });
    add('event_msg', { type: 'task_started', turn_id: 'first', model: 'Synthetic run' });
    add('event_msg', { type: 'user_message', message: title });
    for (let i = 0; i < [5, 4, 3, 2, 2, 1, 1][index]; i++) {
      const call_id = 'example-call-' + i;
      add('response_item', {
        type: 'function_call',
        name: 'functions.exec_command',
        call_id,
        arguments: JSON.stringify({
          cmd: index === 6 ? 'git status' : 'adb shell getprop ro.product.model',
        }),
      });
      add('response_item', { type: 'function_call_output', call_id, output: 'Pixel' });
    }
    add('event_msg', { type: 'task_complete', turn_id: 'first' });
    await writeFile(
      join(fixture, 'sessions', 'rollout-' + index + '.jsonl'),
      records.join('\n') + '\n',
    );
  }
  server = spawn(process.execPath, ['scripts/apple-graders.mjs', fixture], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, VIEWER_DATA_DIR: join(fixture, 'db') },
  });
  const lines = createInterface({ input: server.stdout });
  const line = (await lines[Symbol.asyncIterator]().next()).value;
  const url = line.match(/file:\/\/.+?(?= in Chrome)/)[0];
  browser = await chromium.launch({ channel: 'chrome' });
  const size = { width: 1440, height: 900 };
  const context = await browser.newContext({ viewport: size, recordVideo: { dir: fixture, size } });
  const page = await context.newPage();
  const video = page.video();
  let errors = 0;
  page.on('pageerror', () => errors++);
  await page.route('**/*', (route) =>
    ['127.0.0.1', ''].includes(new URL(route.request().url()).hostname)
      ? route.continue()
      : route.abort(),
  );
  await page.goto(url, { waitUntil: 'commit' });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const pause = (ms = 950) => page.waitForTimeout(ms);
  const type = async (locator, value) => {
    await locator.pressSequentially(value, { delay: 26 });
  };
  await button('Graders').click();
  await type(page.getByLabel('Name', { exact: true }), 'Repeated device queries');
  await type(page.locator('.graders textarea'), 'adb shell');
  await pause();
  await button('Save grader').click();
  await pause();
  await button('Grade unscored (7)').click();
  await page.locator('.grade-score').nth(6).waitFor();
  await pause();
  await page.locator('.grade-score').first().click();
  await pause(1600);
  await page.screenshot({ path: output + '/grader-distribution.png' });
  await page.getByLabel('Scores 1–2').check();
  await pause();
  await button('New').click();
  await type(page.getByLabel('Name', { exact: true }), 'Shell reliability');
  await page.getByLabel('Method').selectOption('prompt');
  await type(
    page.locator('.graders textarea'),
    'Rate shell reliability from 1 (all calls failed) to 5 (all calls succeeded).',
  );
  await pause();
  await button('Save grader').click();
  await pause();
  await page
    .locator('.grader-list > div')
    .filter({ hasText: titles[0] })
    .getByText('Grade', { exact: true })
    .click();
  await page.locator('.grade-score').first().click();
  await page.locator('.grade-explanation p').waitFor();
  assert.ok((await page.locator('.grade-explanation p').textContent()).length > 5);
  console.log(
    'Synthetic on-device score',
    await page.locator('.grade-score strong').first().textContent(),
    await page.locator('.grade-explanation p').textContent(),
  );
  await pause(2200);
  await page.screenshot({ path: output + '/grader-apple.png' });
  await page
    .getByLabel('Grader', { exact: true })
    .selectOption({ label: 'Repeated device queries' });
  await pause();
  await page.locator('.grade-distribution button').first().click();
  await pause();
  await page.getByRole('dialog').getByText(titles[0]).click();
  await page.getByTestId('timeline-canvas').waitFor();
  await pause(1500);
  assert.equal(errors, 0);
  await context.close();
  await video.saveAs(output + '/graders.webm');
} finally {
  await browser?.close();
  if (server && server.exitCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
  await rm(fixture, { recursive: true, force: true });
}
