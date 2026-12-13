import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

test.setTimeout(90000);

async function openExample(page: Page) {
  await page.goto('/');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Explore example', exact: true })
    .click();
  await expect(page.getByTestId('timeline-canvas')).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('timeline-canvas')).toHaveAttribute('data-agent-count', '4');
}

async function geometry(page: Page) {
  const element = page.getByTestId('timeline-canvas');
  await expect.poll(() => element.evaluate((c) => c.style.height)).not.toBe('');
  const canvas = await element.boundingBox();
  if (!canvas) throw new Error('Timeline canvas is not visible');
  const label = Number(await element.getAttribute('data-label-width'));
  const group = Number(await element.getAttribute('data-group-height'));
  const lane = Number(await element.getAttribute('data-lane-height'));
  return {
    ...canvas,
    label,
    group,
    lane,
    plot: canvas.width - label,
    at: (seconds: number, row: number) => ({
      x: canvas.x + label + (seconds / 108) * (canvas.width - label),
      y: canvas.y + group + row * lane + lane / 2,
    }),
  };
}

async function windowDuration(page: Page) {
  const ruler = page.locator('.timeline-ruler');
  return (
    Number(await ruler.getAttribute('data-view-end')) -
    Number(await ruler.getAttribute('data-view-start'))
  );
}

test('canvas multiselection, highlighted code, area selection, and measurement', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openExample(page);
  const box = await geometry(page);
  const code = box.at(22, 3);
  await page.mouse.click(code.x, code.y);
  await expect(page.locator('.details-tabs')).toContainText('Selection (1)');
  await expect(page.locator('.span-detail-title')).toContainText('functions.exec');
  await expect(page.locator('.code-block')).toContainText('Promise.all');
  await expect(page.locator('.code-block .hljs-keyword').first()).toBeVisible();
  await expect(page.locator('.cell-actions button')).toHaveCount(2);
  const shell = box.at(2, 6);
  await page.keyboard.down('Shift');
  await page.mouse.click(shell.x, shell.y);
  await page.keyboard.up('Shift');
  await expect(page.locator('.details-tabs')).toContainText('Selection (2)');
  await page.locator('.selection-summary').getByText('Messages').click();
  await expect(page.locator('.selection-group .session-log')).toHaveAttribute(
    'data-entry-count',
    '4',
  );
  await page.locator('.selection-summary').getByText('Summary').click();
  await expect(page.locator('.selection-group tbody')).toContainText('exec_command');
  await page.locator('.selection-summary').getByText('Spans').click();
  await page.keyboard.press('m');
  await expect(page.getByTestId('timeline-canvas')).toHaveAttribute('data-measure-start');
  await expect(page.locator('.measurement')).toContainText('24.50 s');
  await page.locator('.measurement').getByRole('button', { name: 'Clear measurement' }).click();
  await expect(page.getByTestId('timeline-canvas')).not.toHaveAttribute('data-measure-start');
  await page.keyboard.press('Escape');
  await expect(page.locator('.details-tabs')).not.toContainText('Selection (');
  await page.mouse.move(box.x + box.label + 1, box.y + box.group + box.lane + 1);
  await page.mouse.down();
  await page.mouse.move(box.at(30, 5).x, box.y + box.group + box.lane * 7 - 1, { steps: 8 });
  await page.mouse.up();
  const selectionCount = await page.locator('.details-tabs').innerText();
  expect(Number(selectionCount.match(/Selection \((\d+)\)/)?.[1])).toBeGreaterThan(3);
  await page.screenshot({ path: 'output/playwright/timeline-selection.png' });
  await page.mouse.move(code.x, code.y);
  await page.mouse.down();
  await page.mouse.move(shell.x, shell.y);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.details-tabs')).not.toContainText('Selection (');
  expect(errors).toEqual([]);
});

test('Code mode draws a continuous async track with independently selectable layers', async ({
  page,
}) => {
  await openExample(page);
  const box = await geometry(page);
  const canvas = page.getByTestId('timeline-canvas');
  const pixels = await canvas.evaluate(
    (el, { lane, group }) => {
      const c = el as HTMLCanvasElement;
      const ctx = c.getContext('2d')!;
      const pixel = (row: number) =>
        Array.from(
          ctx.getImageData(
            Math.floor(18 * devicePixelRatio),
            Math.floor((group + row * lane - 1) * devicePixelRatio),
            1,
            1,
          ).data,
        );
      return [pixel(3.5), pixel(4), pixel(5), pixel(6)];
    },
    { lane: box.lane, group: box.group },
  );
  expect(pixels[1]).toEqual(pixels[0]);
  expect(pixels[2]).toEqual(pixels[0]);
  expect(pixels[3]).not.toEqual(pixels[0]);
  for (const [row, expected] of [
    [3, 'Promise.all'],
    [4, 'npm run typecheck'],
    [5, 'cargo test'],
  ] as const) {
    const point = box.at(21, row);
    await page.mouse.click(point.x, point.y);
    await expect(page.locator('.inspector .code-block')).toContainText(expected);
  }
  await page.keyboard.press('f');
  await expect.poll(() => windowDuration(page)).toBeLessThan(6000);
  await page.screenshot({ path: 'output/playwright/code-mode.png' });
});

test('Perfetto keyboard and pointer zoom, pan, fit, ruler, and shortcuts', async ({ page }) => {
  await openExample(page);
  await expect(page.locator('.timeline-toolbar')).toHaveCount(0);
  await expect(page.locator('.timeline-status')).toHaveCount(0);
  const box = await geometry(page);
  await page.mouse.move(box.x + box.label + box.plot * 0.6, box.y + 70);
  const full = await windowDuration(page);
  await page.keyboard.down('w');
  await page.waitForTimeout(100);
  await page.keyboard.up('w');
  await expect.poll(() => windowDuration(page)).toBeLessThan(full * 0.95);
  await page.waitForTimeout(700);
  const zoomed = await windowDuration(page);
  const start = Number(await page.locator('.timeline-ruler').getAttribute('data-view-start'));
  await page.keyboard.down('d');
  await page.waitForTimeout(90);
  await page.keyboard.up('d');
  await expect
    .poll(async () => Number(await page.locator('.timeline-ruler').getAttribute('data-view-start')))
    .toBeGreaterThan(start);
  await page.waitForTimeout(700);
  expect(await windowDuration(page)).toBeCloseTo(zoomed, 1);
  await page.keyboard.press('f');
  await expect.poll(() => windowDuration(page)).toBe(full);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -127);
  await page.keyboard.up('Control');
  await expect.poll(() => windowDuration(page)).toBeCloseTo(full * 0.86, 1);
  await page.keyboard.press('f');
  await expect.poll(() => windowDuration(page)).toBe(full);
  await page.keyboard.press('?');
  await expect(page.locator('.shortcut-popover')).toContainText('Select spans across tracks');
  await expect(page.getByLabel('Keyboard shortcuts')).toHaveAttribute('aria-expanded', 'true');
});

test('F centers the selection at 80% width and hover shows only duration and name', async ({
  page,
}) => {
  await openExample(page);
  const box = await geometry(page);
  const code = box.at(22, 3);
  await page.mouse.move(code.x, code.y);
  await expect(page.getByRole('tooltip')).toHaveText('8.00 s functions.exec');
  await page.mouse.click(code.x, code.y);
  await page.keyboard.press('f');
  await expect.poll(() => windowDuration(page)).toBe(10000);
  await expect(page.locator('.timeline-ruler')).toHaveAttribute(
    'data-view-start',
    String(Date.parse('2026-09-07T20:00:17Z')),
  );
  await expect(page.locator('.timeline-ruler')).toHaveAttribute(
    'data-view-end',
    String(Date.parse('2026-09-07T20:00:27Z')),
  );
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.mouse.click(code.x, code.y + box.lane, { button: 'middle' });
  await expect(page.locator('.details-tabs')).toContainText('Selection (1)');
  await page.keyboard.press('f');
  expect(await windowDuration(page)).toBe(10000);
  await page.screenshot({ path: 'output/playwright/timeline-focus-selection.png' });
  await page.keyboard.press('Escape');
  await page.keyboard.press('f');
  await expect.poll(() => windowDuration(page)).toBe(108000);
  await page.mouse.dblclick(code.x, code.y);
  await expect.poll(() => windowDuration(page)).toBe(10000);
});

test('flow visibility, linked navigation, agent scope, and turn filtering', async ({ page }) => {
  await page.addInitScript(() => {
    const originalClear = CanvasRenderingContext2D.prototype.clearRect;
    const originalCurve = CanvasRenderingContext2D.prototype.bezierCurveTo;
    const state = window as unknown as { timelineFlows: { color: string; width: number }[] };
    state.timelineFlows = [];
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.dataset.testid === 'timeline-canvas') state.timelineFlows = [];
      return originalClear.apply(this, args);
    };
    CanvasRenderingContext2D.prototype.bezierCurveTo = function (...args) {
      if (this.canvas.dataset.testid === 'timeline-canvas')
        state.timelineFlows.push({ color: String(this.strokeStyle), width: this.lineWidth });
      return originalCurve.apply(this, args);
    };
  });
  await openExample(page);
  const flows = page.getByTestId('timeline-canvas');
  const drawnFlows = () =>
    page.evaluate(
      () =>
        (window as unknown as { timelineFlows: { color: string; width: number }[] }).timelineFlows,
    );
  await expect(flows).toHaveAttribute('data-flow-mode', 'selected');
  await expect(flows).toHaveAttribute('data-show-all-flows', 'false');
  await expect(flows).toHaveAttribute('data-show-selected-flows', 'true');
  await expect(flows).toHaveAttribute('data-enabled-flow-count', '0');
  await expect.poll(drawnFlows).toEqual([]);
  await page.keyboard.press('>');
  await expect(flows).toHaveAttribute('data-flow-mode', 'all');
  await expect
    .poll(async () =>
      (await drawnFlows()).some((flow) => flow.color === '#e88718' && flow.width === 2),
    )
    .toBe(true);
  const allCount = Number(await flows.getAttribute('data-enabled-flow-count'));
  expect(allCount).toBeGreaterThan(0);
  await page.keyboard.press('<');
  await expect(flows).toHaveAttribute('data-show-selected-flows', 'false');
  await expect(flows).toHaveAttribute('data-flow-mode', 'all');
  await expect(flows).toHaveAttribute('data-enabled-flow-count', String(allCount));
  const box = await geometry(page);
  const dispatch = box.at(8, 7);
  await page.mouse.click(dispatch.x, dispatch.y);
  await expect(page.locator('.span-detail-title')).toContainText('spawn_agent');
  await expect
    .poll(async () =>
      (await drawnFlows()).some((flow) => flow.color === '#d66a00' && flow.width === 3),
    )
    .toBe(true);
  await page.keyboard.press('<');
  await expect(flows).toHaveAttribute('data-show-selected-flows', 'true');
  await expect(flows).toHaveAttribute('data-flow-mode', 'all');
  await page.keyboard.press('>');
  await expect(flows).toHaveAttribute('data-flow-mode', 'selected');
  const connectedCount = Number(await flows.getAttribute('data-enabled-flow-count'));
  expect(connectedCount).toBeGreaterThan(0);
  expect(connectedCount).toBeLessThan(allCount);
  await expect
    .poll(async () => {
      const drawn = await drawnFlows();
      return (
        drawn.length > 0 && drawn.every((flow) => flow.color === '#d66a00' && flow.width === 3)
      );
    })
    .toBe(true);
  await page.keyboard.press('<');
  await expect(flows).toHaveAttribute('data-flow-mode', 'hidden');
  await expect.poll(drawnFlows).toEqual([]);
  await page.keyboard.press('>');
  await expect(flows).toHaveAttribute('data-flow-mode', 'all');
  await expect(flows).toHaveAttribute('data-show-selected-flows', 'false');
  await page.keyboard.press('>');
  await expect(flows).toHaveAttribute('data-flow-mode', 'hidden');
  const beforeFold = await flows.getAttribute('data-span-count');
  await page.mouse.click(box.x + 16, box.y + box.group * 1.5 + 10 * box.lane);
  await expect(flows).not.toHaveAttribute('data-span-count', beforeFold!);
  await page.keyboard.press(']');
  await expect(flows).toHaveAttribute('data-span-count', beforeFold!);
  await expect(page.locator('.span-detail')).toContainText('Parser');
  await expect(flows).toHaveAttribute('data-flow-mode', 'selected');
  await expect(flows).toHaveAttribute('data-show-all-flows', 'false');
  await page.keyboard.press('[');
  await expect(page.locator('.span-detail-title')).toContainText('spawn_agent');
  await flows.focus();
  await page.keyboard.press(']');
  await expect(page.locator('.span-detail')).toContainText('Parser');
  await flows.press('Enter');
  await expect(flows).toHaveAttribute('data-agent-count', '1');
  await expect(page.getByRole('button', { name: 'Back to main session' })).toBeVisible();
  await page.getByRole('button', { name: 'Back to main session' }).click();
  await expect(page.getByTestId('timeline-canvas')).toHaveAttribute('data-agent-count', '4');
  await page.locator('.turn-row').filter({ hasText: 'Run a final smoke test' }).click();
  await expect(page.getByTestId('timeline-canvas')).toHaveAttribute('data-agent-count', '1');
  await expect.poll(() => windowDuration(page)).toBe(8000);
  await page.getByRole('button', { name: 'Whole session', exact: false }).click();
  await page
    .locator('.details-tabs')
    .getByRole('button', { name: 'Critical path', exact: true })
    .click();
  await expect(page.locator('.critical-content')).toBeVisible();
  await expect(page.locator('.critical-content tbody tr').first()).toBeVisible();
  await page.screenshot({ path: 'output/playwright/timeline-critical-path.png' });
});

test('selected instant operations have a visible outline and retain their failure glyph', async ({
  page,
}) => {
  const original = await readFile(path.join(process.cwd(), 'public/demo/demo-root.jsonl'), 'utf8');
  const records = original
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const firstOutput = records.find(
    (record) => record.type === 'response_item' && record.payload.type === 'function_call_output',
  );
  const firstCall = records.find(
    (record) =>
      record.payload.call_id === firstOutput.payload.call_id &&
      record.payload.type === 'function_call',
  );
  firstOutput.timestamp = firstCall.timestamp;
  // The next command starts under the right half of the instant failure glyph.
  records[records.indexOf(firstOutput) + 1].timestamp = '2026-09-07T20:00:01.700Z';
  firstOutput.payload.output = JSON.stringify({ exit_code: 1, output: 'Fixture command failed' });
  await page.route('**/demo/demo-root.jsonl', (route) =>
    route.fulfill({
      contentType: 'application/jsonl',
      body: records.map((record) => JSON.stringify(record)).join('\n'),
    }),
  );
  await openExample(page);
  const box = await geometry(page);
  const shell = box.at(1.5, 6);
  await page.mouse.click(shell.x + 4, shell.y);
  await expect(page.locator('.span-detail-title')).toContainText('error');
  const colors = await page.getByTestId('timeline-canvas').evaluate(
    (canvas, args) => {
      const element = canvas as HTMLCanvasElement;
      const scale = element.width / element.getBoundingClientRect().width;
      const ctx = element.getContext('2d')!;
      const data = ctx.getImageData(
        Math.floor((args.right - 10) * scale),
        Math.floor((args.y - 10) * scale),
        Math.ceil(20 * scale),
        Math.ceil(20 * scale),
      ).data;
      let red = 0;
      let white = 0;
      let selectionLeft = Infinity;
      let selectionRight = -Infinity;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 175 && data[i + 1] < 65 && data[i + 2] < 65) red++;
        if (data[i] > 240 && data[i + 1] > 240 && data[i + 2] > 240) white++;
        if (data[i] < 40 && data[i + 1] < 45 && data[i + 2] < 55) {
          const x = (i / 4) % Math.ceil(20 * scale);
          selectionLeft = Math.min(selectionLeft, x);
          selectionRight = Math.max(selectionRight, x);
        }
      }
      return { red, white, selectionWidth: (selectionRight - selectionLeft + 1) / scale };
    },
    { right: box.label + (1.5 / 108) * box.plot + 1, y: box.group + 6 * box.lane + box.lane / 2 },
  );
  expect(colors.red).toBeGreaterThan(10);
  expect(colors.white).toBeGreaterThan(2);
  expect(colors.selectionWidth).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: 'output/playwright/timeline-failed-span.png' });
  await page.mouse.click(shell.x + 10, shell.y);
  await expect(page.locator('.span-detail-title')).toContainText('complete');
});

test('thousands of overlapping slices use a viewport-sized canvas and survive resize/scroll', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const originalClear = CanvasRenderingContext2D.prototype.clearRect;
    const originalText = CanvasRenderingContext2D.prototype.fillText;
    const state = window as unknown as { timelineLabels: string[]; rulerLabels: string[] };
    state.timelineLabels = [];
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.dataset.testid === 'timeline-canvas') state.timelineLabels = [];
      if (this.canvas.classList.contains('timeline-ruler')) state.rulerLabels = [];
      return originalClear.apply(this, args);
    };
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (
        this.canvas.dataset.testid === 'timeline-canvas' &&
        x < Number(this.canvas.dataset.labelWidth)
      )
        state.timelineLabels.push(text);
      if (this.canvas.classList.contains('timeline-ruler')) state.rulerLabels.push(text);
      return maxWidth === undefined
        ? originalText.call(this, text, x, y)
        : originalText.call(this, text, x, y, maxWidth);
    };
  });
  const original = await readFile(path.join(process.cwd(), 'public/demo/demo-root.jsonl'), 'utf8');
  const records = original
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const time = (ms: number) => new Date(Date.parse('2026-09-07T20:00:00Z') + ms).toISOString();
  for (let i = 0; i < 3000; i++) {
    records.push({
      timestamp: time(1000 + i),
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'functions.exec_command',
        call_id: `overlap-${i}`,
        arguments: JSON.stringify({ cmd: `echo operation-${i}` }),
      },
    });
    records.push({
      timestamp: time(90000),
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: `overlap-${i}`, output: 'done' },
    });
  }
  records.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  await page.route('**/demo/demo-root.jsonl', (route) =>
    route.fulfill({
      contentType: 'application/jsonl',
      body: records.map((record) => JSON.stringify(record)).join('\n'),
    }),
  );
  await openExample(page);
  const canvas = page.getByTestId('timeline-canvas');
  expect(Number(await canvas.getAttribute('data-span-count'))).toBeGreaterThan(3000);
  expect(Number(await canvas.getAttribute('data-logical-track-count'))).toBeLessThan(50);
  const maxVisible =
    Math.ceil(
      (await canvas.boundingBox())!.height / Number(await canvas.getAttribute('data-lane-height')),
    ) + 2;
  expect(Number(await canvas.getAttribute('data-visible-rows'))).toBeLessThanOrEqual(maxVisible);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { timelineLabels: string[] }).timelineLabels.filter((label) =>
          label.startsWith('Commands'),
        ),
      ),
    )
    .toEqual(['Commands']);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const labels = (window as unknown as { timelineLabels: string[] }).timelineLabels;
        const turns = labels.indexOf('Agent turns');
        return labels.slice(turns, turns + 3);
      }),
    )
    .toEqual(['Agent turns', 'Messages', 'Unattributed']);
  const before = await canvas.boundingBox();
  await page.locator('.timeline-viewport').evaluate((element) => {
    element.scrollTop = 20000;
  });
  await expect
    .poll(() => page.locator('.timeline-viewport').evaluate((element) => element.scrollTop))
    .toBe(20000);
  expect(Number(await canvas.getAttribute('data-visible-rows'))).toBeLessThanOrEqual(maxVisible);
  await page.setViewportSize({ width: 1080, height: 760 });
  await expect
    .poll(async () => (await canvas.boundingBox())?.width ?? 0)
    .toBeLessThan(before!.width);
  // CSS width follows layout before ResizeObserver resizes the bitmap.
  await expect.poll(async () => (await canvas.boundingBox())?.height ?? Infinity).toBeLessThan(760);
  const dimensions = await canvas.evaluate((element) => ({
    cssHeight: element.getBoundingClientRect().height,
    bitmapHeight: (element as HTMLCanvasElement).height,
    dpr: devicePixelRatio,
  }));
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { timelineLabels: string[] }).timelineLabels),
    )
    .toEqual(['Commands']);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { rulerLabels: string[] }).rulerLabels.slice(0, 2)),
    )
    .toEqual(['Main agent', '1m 48s visible']);
  expect(dimensions.cssHeight).toBeLessThan(760);
  expect(dimensions.bitmapHeight).toBeLessThanOrEqual(
    Math.ceil(dimensions.cssHeight * dimensions.dpr),
  );
  expect(await page.locator('button').count()).toBeLessThan(500);
  await page.screenshot({ path: 'output/playwright/timeline-dense-scrolled.png' });
  await page.locator('.timeline-viewport').evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { rulerLabels: string[] }).rulerLabels[0]),
    )
    .toBe('1m 48s visible');
});

test('focused canvas supports keyboard selection without a duplicate span list', async ({
  page,
}) => {
  await openExample(page);
  await expect(page.getByText('Browse visible spans as a list')).toHaveCount(0);
  const canvas = page.getByTestId('timeline-canvas');
  await canvas.focus();
  await page.keyboard.press('Home');
  await expect(page.locator('.details-tabs')).toContainText('Selection (1)');
  const first = await page.locator('.timeline-sr-status').textContent();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.timeline-sr-status')).not.toHaveText(first ?? '');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.locator('.details-tabs')).toContainText('Selection (2)');
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.locator('.details-tabs')).toContainText('Selection (1)');
  await page.keyboard.press('Escape');
  await expect(page.locator('.details-tabs')).not.toContainText('Selection (');
  await expect(page.locator('.details-panel')).toHaveClass(/collapsed/);
  expect((await page.locator('.details-panel').boundingBox())!.height).toBeLessThan(42);
  await page.keyboard.press('Home');
  await expect(page.locator('.details-panel')).not.toHaveClass(/collapsed/);
  await expect(page.locator('.details-tabs')).toContainText('Selection (1)');
});

test('drop a related collection then read one agent and reopen a single renamed rollout', async ({
  page,
}) => {
  await page.goto('/');
  const data = await Promise.all(
    ['review', 'timeline', 'parser', 'root'].map((name) =>
      readFile(path.join('public/demo', 'demo-' + name + '.jsonl'), 'utf8'),
    ),
  );
  const transfer = await page.evaluateHandle((rows) => {
    const drag = new DataTransfer();
    rows.forEach((row, i) => drag.items.add(new File([row], 'shared-' + i + '.jsonl')));
    return drag;
  }, data);
  await page.getByRole('dialog').dispatchEvent('drop', { dataTransfer: transfer });
  await expect(page.getByTestId('timeline-canvas')).toHaveAttribute('data-agent-count', '4');
  await page.getByRole('button', { name: 'Thread', exact: true }).click();
  await expect(page.locator('.thread-view')).toContainText('Build a session trace viewer');
  await page.locator('.agent-scope-row').filter({ hasText: 'Review' }).click();
  await expect(page.locator('.thread-view')).toContainText('Verify the implementation');
  await expect(page.locator('.thread-view')).toContainText('Plan the synthetic review.');
  await expect(page.locator('.thread-view')).not.toContainText('summary_text');
  await expect(page.locator('.thread-view')).not.toContainText('Build a session trace viewer');
  await page.screenshot({ path: 'output/playwright/agent-thread.png' });
  await page.locator('.thread-view .session-log-focus').first().click();
  await expect(page.locator('.span-detail-title')).toBeVisible();
  await page.locator('input[aria-label="Import session files"]').setInputFiles({
    name: 'shared.jsonl',
    mimeType: 'application/json',
    buffer: Buffer.from(data[0]),
  });
  await expect(page.locator('.agent-scope-row')).toHaveCount(0);
  await expect(page.getByTestId('timeline-canvas')).toHaveAttribute('data-agent-count', '1');
});

test('turn timing and response usage remain independent evidence', async ({ page }) => {
  await openExample(page);
  await page.locator('.agent-scope-row').filter({ hasText: 'Review' }).click();
  await page.getByRole('button', { name: 'Turn', exact: true }).click();
  await expect(page.locator('.span-detail')).toContainText('329 ms from turn start');
  const box = await geometry(page);
  await page.mouse.click(
    box.x + box.label + (box.plot * 1.42) / 16,
    box.y + box.group + box.lane * 4.5,
  );
  await expect(page.locator('.span-detail')).toContainText('example-review');
  await expect(page.locator('.span-detail')).toContainText('request timing unavailable');
  await page.mouse.click(
    box.x + box.label + (box.plot * 13.7) / 16,
    box.y + box.group + box.lane * 4.5,
  );
  const info = page.locator('.span-detail');
  await expect(info).toContainText('Compaction usage');
  await expect(info.locator('.usage-row').filter({ hasText: 'reasoning' })).toContainText('36');
  await page.getByRole('button', { name: 'Thread', exact: true }).click();
  await page.getByRole('button', { name: 'Context', exact: true }).click();
  await expect(page.locator('.session-log')).toContainText('Review checkpoint.');
  await page
    .locator('[data-track="context"] .session-log-focus')
    .filter({ hasText: 'Context compacted' })
    .click();
  await expect(info).toContainText('example-compaction');
  await expect(info.locator('.output-block')).toContainText('Report the results.');
});

test('six-agent release workload links the recorded children, layered actions and blocking join', async ({
  page,
}) => {
  const { family } = await import('../scripts/trace-family.ts');
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto('/');
  await page.locator('input[aria-label="Import session files"]').setInputFiles(
    family().map((body, i) => ({
      name: 'agent-' + i + '.jsonl',
      mimeType: 'application/json',
      buffer: Buffer.from(body),
    })),
  );
  const canvas = page.getByTestId('timeline-canvas');
  await expect(canvas).toHaveAttribute('data-agent-count', '6', { timeout: 30000 });
  await expect(canvas).toHaveAttribute('data-flow-count', '7', { timeout: 30000 });
  expect(Number(await canvas.getAttribute('data-span-count'))).toBeGreaterThan(9600);
  await page.locator('#flow-controls button').click();
  await expect(canvas).toHaveAttribute('data-enabled-flow-count', '7');
  const box = await geometry(page);
  const click = (ms: number, row: number) =>
    page.mouse.click(
      box.x + box.label + (box.plot * ms) / 200000,
      box.y + box.group + box.lane * (row + 0.5),
    );
  await click(7600, 3);
  await expect(page.locator('.cell-actions button')).toHaveCount(2);
  await page.locator('.cell-actions button').filter({ hasText: 'npm run lint' }).click();
  await expect(page.locator('.span-detail-title')).toContainText('error');
  await expect(page.locator('.span-detail')).toContainText('Synthetic assertion failed');
  await page.keyboard.press('f');
  await expect.poll(() => windowDuration(page)).toBeLessThan(2000);
  await page.screenshot({ path: 'output/playwright/six-agent-cell.png' });
  await page.locator('.timeline-ruler').dblclick();
  await expect.poll(() => windowDuration(page)).toBe(200000);
  await page.keyboard.press('c');
  await expect(page.locator('.analysis-note')).toContainText('3m 20s');
  await expect(page.locator('.analysis-note')).toContainText('3630 segments');
  await expect(page.locator('.analysis-note')).toContainText('2m 10.5s observed');
  await expect(page.locator('.analysis-note')).toContainText('1m 9.5s unattributed');
  expect(await page.locator('.critical-content tbody tr').count()).toBeLessThan(60);
  await page
    .locator('.critical-content .table-scroll')
    .evaluate((el) => (el.scrollTop = el.scrollHeight));
  const last = page
    .locator('.critical-content tr')
    .filter({ hasText: 'Review' })
    .filter({ hasText: 'exec_command' })
    .last();
  await last.click();
  await expect(page.locator('.critical-content .span-detail')).toContainText('npm run verify');
  await page.screenshot({ path: 'output/playwright/six-agent-path.png' });
  await page.getByRole('button', { name: 'Statistics', exact: true }).click();
  await page.locator('.stats-table tr').filter({ hasText: 'CommandExecution' }).click();
  await expect(page.locator('.details-tabs .active')).toHaveText('Selection (4802)');
  await expect(page.locator('.spans-table')).toBeVisible();
  // A dense selection used to paint over every short slice with the navy outline.
  // On the first worker's command lanes the interior must retain the slice hue.
  const { sliceColor } = await import('../src/lib/perfetto');
  const rgb = sliceColor('CommandExecution').variant.match(/\d+/g)!.map(Number);
  const colored = await canvas.evaluate((el, [r, g, b]) => {
    const canvas = el as HTMLCanvasElement;
    const c = canvas.getContext('2d')!;
    const data = c.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (
        Math.abs(data[i] - r) <= 2 &&
        Math.abs(data[i + 1] - g) <= 2 &&
        Math.abs(data[i + 2] - b) <= 2
      )
        count++;
    }
    return count;
  }, rgb);
  expect(colored).toBeGreaterThan(5000);
  await page.screenshot({ path: 'output/playwright/dense-selection.png' });
  await page.getByRole('button', { name: 'Thread', exact: true }).click();
  await page.locator('.agent-scope-row').filter({ hasText: 'Review' }).click();
  await expect(page.locator('.thread-view')).toContainText('Check lint failure');
  expect(
    Number(await page.locator('.session-log').getAttribute('data-entry-count')),
  ).toBeGreaterThan(3600);
  expect(await page.locator('.session-log-entry').count()).toBeLessThan(100);
  expect(errors).toEqual([]);
});

test('compare operation totals and inspect observed path contributions', async ({ page }) => {
  await openExample(page);
  const dock = page.locator('.details-panel');
  await dock.getByRole('button', { name: 'Statistics' }).click();
  const table = dock.locator('.stats-table');
  await expect(table.locator('tbody .duration-bar i').first()).toHaveCSS('width', /^[1-9]/);
  await page.screenshot({ path: 'output/playwright/statistics.png' });
  const count = table.getByRole('button', { name: 'Count' });
  await count.click();
  const first = table.locator('tbody tr:not([aria-hidden]) td:nth-child(3)').first();
  await expect.poll(async () => Number(await first.textContent())).toBeGreaterThan(1);
  await count.click();
  await expect(first).toHaveText('1');
  await dock.getByRole('button', { name: 'Critical path' }).click();
  await expect(dock.locator('.analysis-note')).toContainText('observed');
  await expect(dock.locator('.breakdown .duration-bar').first()).toBeVisible();
  await page.screenshot({ path: 'output/playwright/breakdown.png' });
  await dock.locator('.path-table tbody tr').first().click();
  await expect(dock.locator('.evidence')).toBeVisible();
  await dock.getByRole('button', { name: 'Path breakdown' }).click();
  await expect(dock.locator('.breakdown')).toBeVisible();
});

test('drill into a split critical contribution and select the operations behind a total', async ({
  page,
}) => {
  await page.goto('/');
  const fixture = path.join(process.cwd(), 'tests/fixtures/rollouts');
  await page
    .locator('input[aria-label="Import session files"]')
    .setInputFiles([
      path.join(fixture, 'sessions', 'rollout-coordinator.jsonl'),
      path.join(fixture, 'sessions', 'rollout-audit.jsonl'),
      path.join(fixture, 'archived_sessions', 'rollout-review.jsonl'),
    ]);
  const canvas = page.getByTestId('timeline-canvas');
  await expect(canvas).toHaveAttribute('data-agent-count', '3');
  await page.keyboard.press('c');
  const panel = page.locator('.details-panel');
  const jump = panel
    .locator('.breakdown button')
    .filter({ hasText: 'functions.exec' })
    .filter({ hasNotText: 'exec_command' });
  await jump.click();
  await expect(panel.locator('.path-table .selected')).toContainText('6.00 s');
  await expect(panel.locator('.segment-nav')).toContainText('500 ms on path');
  await expect(panel.locator('.span-detail')).toContainText('4.00 s');
  await page.keyboard.press('f');
  await expect.poll(() => windowDuration(page)).toBe(625);
  await page.keyboard.press('m');
  await expect(panel.locator('.measurement')).toContainText('500 ms');
  await panel.getByLabel('Previous segment').click();
  await expect(panel.locator('.span-detail')).toContainText('cargo test');
  await expect(panel.locator('.segment-nav')).toContainText('1.00 s on path');
  await panel.getByLabel('Previous segment').click();
  await expect(panel.locator('.span-detail')).toContainText('Unexpected space');
  await panel.getByLabel('Next segment').click();
  await expect(panel.locator('.span-detail')).toContainText('cargo test');
  await page.screenshot({ path: 'output/playwright/segment-navigation.png' });
  await panel.getByRole('button', { name: 'Statistics' }).click();
  await panel.locator('.stats-table tr').filter({ hasText: 'CommandExecution' }).press('Enter');
  await expect(panel.locator('.details-tabs .active')).toHaveText('Selection (2)');
  await expect(panel.locator('.spans-table')).toContainText('npm run lint');
  await panel.locator('.spans-table tr').filter({ hasText: 'npm run lint' }).click();
  await expect(panel.locator('.span-detail')).toContainText('Unexpected space');
  await page.keyboard.press('f');
  await expect.poll(() => windowDuration(page)).toBe(3625);
});
