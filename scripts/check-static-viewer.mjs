// Exercise the packaged static site in Chrome without a dev server, API or
// local session permission. Only an explicit --production uses the network.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { prepareVercel } from './prepare-vercel.mjs';

const production = process.argv[2] === '--production';
const origin = production ? 'https://codex-session-viewer.vercel.app' : 'https://viewer.test';
const directory = await mkdtemp(join(tmpdir(), 'viewer-static-'));
const uuid = '00000000-0000-4000-8000-000000000001';
const link = '/session/' + uuid + '/turn/' + uuid + '-turn-1';
let browser;
try {
  const stage = join(directory, 'site');
  let packageRoot, config;
  if (!production) {
    await prepareVercel('dist', stage);
    packageRoot = join(stage, '.vercel', 'output');
    config = JSON.parse(await readFile(join(packageRoot, 'config.json'), 'utf8'));
  }
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({
    serviceWorkers: 'block',
    viewport: { width: 1440, height: 960 },
  });
  const problems = [];
  const assets = new Set();
  page.on('pageerror', () => problems.push('uncaught exception'));
  page.on('console', (event) => {
    if (event.type() === 'error') problems.push('console error');
  });
  page.on('response', (response) => {
    if (!response.ok()) problems.push('HTTP ' + response.status());
    if (response.headers()['content-type']?.startsWith('application/wasm')) assets.add('wasm');
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const allowed =
      path === '/' || path === link || /^\/(assets|demo)\/[\w.-]+\.(js|css|wasm|jsonl)$/.test(path);
    if (url.origin !== origin || request.method() !== 'GET' || !allowed) {
      problems.push('unexpected request');
      return route.abort();
    }
    if (production) return route.continue();
    const rewrite = config.routes.find((r) => r.dest && new RegExp(r.src).test(path));
    const file = (rewrite?.dest ?? path).slice(1);
    const contentType =
      config.overrides[file]?.contentType ??
      (file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html');
    await route.fulfill({
      path: join(packageRoot, 'static', file),
      contentType,
      headers: config.routes[0].headers,
    });
  });
  await page.goto(origin + link);
  await expect(page.getByRole('dialog')).toContainText('Open linked session');
  await page.goto(origin);
  await page.getByRole('dialog').getByText('Explore example').click();
  const canvas = page.getByTestId('timeline-canvas');
  await expect(canvas).toHaveAttribute('data-agent-count', '4');
  await expect(canvas).toHaveAttribute('data-flow-count', /^[1-9]/);
  await page.locator('#flow-controls button').click();
  await expect(canvas).toHaveAttribute('data-enabled-flow-count', /^[1-9]/);
  await page.keyboard.press('c');
  await expect(page.locator('.breakdown .duration-bar').first()).toBeVisible();
  await page.locator('.critical-content tbody tr').first().click();
  await expect(page.locator('.critical-content .span-detail-title')).toBeVisible();
  await page.getByRole('button', { name: 'Thread', exact: true }).click();
  await expect(page.locator('.thread-view')).toContainText('Build a session trace viewer');
  await page.getByLabel('Thread agent').selectOption({ label: 'Review' });
  await page.getByRole('button', { name: 'Context', exact: true }).click();
  await expect(page.locator('.session-log')).toContainText('Review checkpoint.');
  await page
    .locator('[data-track="context"] .session-log-focus')
    .filter({ hasText: 'Context compacted' })
    .click();
  await expect(page.locator('.span-detail')).toContainText('example-compaction');
  await page.getByRole('button', { name: 'Statistics', exact: true }).click();
  await expect(page.locator('.stats-table .duration-bar').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Graders' })).toHaveCount(0);
  assert.ok(assets.has('wasm'));
  assert.deepEqual(problems, []);
  console.log(
    'Chrome verified ' +
      origin +
      ' · linked turn, WASM, four agents, links, blocking path, thread, compaction, statistics, static requests only',
  );
} finally {
  await browser?.close();
  await rm(directory, { force: true, recursive: true });
}
