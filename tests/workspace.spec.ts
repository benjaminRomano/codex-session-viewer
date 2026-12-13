import { expect, test, type Page } from '@playwright/test';
import { family } from '../scripts/trace-family';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const windowBounds = (page: Page) =>
  page.locator('.timeline-ruler').evaluate((el) => [el.dataset.viewStart, el.dataset.viewEnd]);

async function example(page: Page) {
  await page.goto('/');
  await page.getByRole('dialog').getByText('Explore example').click();
  const canvas = page.getByTestId('timeline-canvas');
  await expect(canvas).toHaveAttribute('data-agent-count', '4', { timeout: 30000 });
  return canvas;
}

test('the right dock reserves space across tab and selection changes without covering or resetting the trace', async ({
  page,
}) => {
  const canvas = await example(page);
  const panel = page.locator('.details-panel');
  const separator = page.getByRole('separator', { name: 'Resize details panel' });
  const width = async () => (await canvas.boundingBox())!.width;
  const wide = await width();
  await button(page, 'Dock right of trace').click();
  await expect(separator).toHaveAttribute('aria-orientation', 'vertical');
  const fixed = await width();
  expect(fixed).toBeLessThan(wide);
  const box = (await canvas.boundingBox())!;
  expect(box.x + fixed).toBe((await panel.boundingBox())!.x);
  const left = Number(await canvas.getAttribute('data-label-width'));
  const lane = Number(await canvas.getAttribute('data-lane-height'));
  const group = Number(await canvas.getAttribute('data-group-height'));
  await canvas.click({
    position: { x: left + ((fixed - left) * 21) / 108, y: group + 4.5 * lane },
  });
  await expect(panel.locator('.code-block')).toContainText('npm run typecheck');
  await page.keyboard.press('f');
  const bounds = await windowBounds(page);
  expect(Number(bounds[1]) - Number(bounds[0])).toBe(5000);
  await page.keyboard.press('Escape');
  await expect(panel.locator('.selection-empty')).toBeVisible();
  expect(await width()).toBe(fixed);
  for (const name of ['Thread in panel', 'Statistics', 'Critical path', 'Selection']) {
    await panel.getByRole('button', { name, exact: true }).click();
    expect(await width()).toBe(fixed);
    expect(await windowBounds(page)).toEqual(bounds);
  }
  await separator.press('ArrowLeft');
  expect(await width()).toBe(fixed - 20);
  await button(page, 'Dock below trace').click();
  await expect(separator).toHaveAttribute('aria-orientation', 'horizontal');
  expect(await width()).toBe(wide);
  expect(await windowBounds(page)).toEqual(bounds);
  await button(page, 'Dock right of trace').click();
  expect(await width()).toBe(fixed - 20);
  await button(page, 'Collapse details panel').click();
  expect(await width()).toBe(wide);
  const rect = (await separator.boundingBox())!;
  await page.mouse.move(rect.x + 120, rect.y + 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + 120, rect.y - 130);
  await page.mouse.up();
  expect((await panel.boundingBox())!.height).toBe(169);
  await button(page, 'Statistics').click();
  expect(await width()).toBe(wide);
  expect(await windowBounds(page)).toEqual(bounds);
});

test('Split links Thread and trace in both directions and keeps navigation usable on narrow screens', async ({
  page,
}) => {
  const canvas = await example(page);
  await button(page, 'Collapse agent tree').press('Space');
  await expect(page.locator('.agent-tree')).toBeHidden();
  await expect(page.locator('.turn-row').first()).toBeVisible();
  await button(page, 'Collapse sidebar').click();
  await button(page, 'Expand sidebar').click();
  await expect(button(page, 'Expand agent tree')).toHaveAttribute('aria-expanded', 'false');
  await button(page, 'Split view').click();
  const panel = page.locator('.details-panel');
  const target = panel.locator('.session-log-entry[data-log-phase=call]').first();
  const id = await target.getAttribute('data-span-id');
  await target.locator('.session-log-focus').click();
  await expect(target).toHaveAttribute('aria-current', 'true');
  await expect(panel.locator('.details-tabs .active')).toHaveText('Thread');
  await canvas.focus();
  await page.keyboard.press('f');
  const bounds = await windowBounds(page);
  expect(Number(bounds[1]) - Number(bounds[0])).toBeLessThan(2000);
  await page.locator('.timeline-ruler').dblclick();
  await page.keyboard.press('/');
  await page.getByLabel('Action name').selectOption('CommandExecution');
  await button(page, 'Previous match').click();
  await expect(panel.locator('[aria-current=true]').first()).toBeInViewport();
  const selected = panel.locator('[aria-current=true]').first();
  expect(await selected.getAttribute('data-span-id')).not.toBe(id);
  await expect(selected).toContainText('cargo test');
  await panel.getByLabel('Thread agent').selectOption({ label: 'Review' });
  await button(page, 'Clear filters to show selection').click();
  await expect(selected).toBeInViewport();
  await button(page, 'Close action search').click();
  await button(page, 'Thread').click();
  await expect(page.locator('.thread-view')).toBeVisible();
  await button(page, 'Split view').click();
  await expect(selected).toHaveAttribute('aria-current', 'true');
  await page.setViewportSize({ width: 390, height: 820 });
  await expect(panel.getByRole('separator')).toHaveAttribute('aria-orientation', 'horizontal');
  await expect(panel.getByLabel('Thread agent')).toBeVisible();
  expect((await canvas.boundingBox())!.width).toBe(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(panel.getByRole('separator')).toHaveAttribute('aria-orientation', 'vertical');
  await button(page, 'Expand agent tree').press('Enter');
  await expect(page.locator('.agent-tree')).toBeVisible();
  await button(page, 'Turn').click();
  await expect(panel.locator('.session-log')).toBeVisible();
  await expect(panel.getByRole('separator')).toHaveAttribute('aria-orientation', 'vertical');
  await button(page, 'Dock below trace').click();
  await button(page, 'Thread').click();
  await button(page, 'Split view').click();
  await expect(panel.getByRole('separator')).toHaveAttribute('aria-orientation', 'horizontal');
});

test('a search jump keeps narrow Split rows contiguous on every frame', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await example(page);
  await button(page, 'Split view').click();
  await page.keyboard.press('/');
  await page.getByLabel('Action name').selectOption('CommandExecution');
  // A check at the destination misses transient gaps and overlaps during the jump.
  const discontinuity = await button(page, 'Next match').evaluate(async (next) => {
    (next as HTMLButtonElement).click();
    const list = document.querySelector('.session-log-scroll')!;
    const viewport = list.getBoundingClientRect();
    let worst = 0;
    for (let frame = 0; frame < 12; frame++) {
      await new Promise(requestAnimationFrame);
      let bottom = viewport.top;
      for (const row of list.querySelectorAll('.session-log-virtual-row')) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
        worst = Math.max(worst, Math.abs(bottom - Math.max(rect.top, viewport.top)));
        bottom = rect.bottom;
      }
      worst = Math.max(worst, viewport.bottom - bottom);
    }
    return worst;
  });
  expect(discontinuity).toBeLessThanOrEqual(1);
  await expect(page.locator('.session-log-entry[aria-current=true]').first()).toBeInViewport();
});

test('find highlights exact calls, steps in time order, isolates results, and restores context', async ({
  page,
}) => {
  const canvas = await example(page);
  const count = await canvas.getAttribute('data-span-count');
  const range = await windowBounds(page);
  await page.keyboard.press('/');
  const input = page.getByRole('searchbox', { name: 'Find actions' });
  await expect(input).toBeFocused();
  await input.pressSequentially('WASD');
  await expect(canvas).toHaveAttribute('data-match-count', '0');
  expect(await windowBounds(page)).toEqual(range);
  await input.fill('typecheck');
  await expect(canvas).toHaveAttribute('data-match-count', '1');
  await input.press('Enter');
  await expect(page.locator('.inspector')).toContainText('npm run typecheck');
  await input.fill('');
  const action = page.getByLabel('Action name');
  await action.selectOption('CommandExecution');
  await expect(canvas).toHaveAttribute('data-match-count', '2');
  await expect(canvas).toHaveAttribute('data-span-count', count!);
  await input.press('Enter');
  await expect(page.locator('.inspector')).toContainText('cargo test');
  await input.press('Shift+Enter');
  await expect(page.locator('.inspector')).toContainText('npm run typecheck');
  await button(page, 'Only matches').click();
  await expect(canvas).toHaveAttribute('data-span-count', '2');
  await expect(canvas).toHaveAttribute('data-logical-track-count', '1');
  await expect(canvas).toHaveAttribute('data-flow-count', '0');
  await button(page, 'Select matches').click();
  await expect(page.locator('.spans-table tbody tr')).toHaveCount(2);
  await button(page, 'Summary').click();
  await expect(page.locator('.stats-table')).toContainText('CommandExecution');
  await action.selectOption('functions.exec_command');
  await page.getByLabel('Action agent').selectOption({ label: 'Parser' });
  await page.getByRole('search').getByText('Failures').click();
  await expect(canvas).toHaveAttribute('data-span-count', '1');
  await button(page, 'Next match').click();
  await expect(page.locator('.inspector')).toContainText('cargo test --test missing');
  await input.fill('no matching command');
  await expect(page.locator('.action-results')).toContainText('No matches');
  await expect(button(page, 'Next match')).toBeDisabled();
  await input.press('Escape');
  await expect(input).toHaveCount(0);
  await expect(canvas).toHaveAttribute('data-span-count', count!);
  await expect(canvas).not.toHaveAttribute('data-match-count');
  expect(await windowBounds(page)).toEqual(range);
});

test('a large selection keeps both the docked feed and the comparison table virtualized', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Import session files').setInputFiles(
    family().map((body, i) => ({
      name: 'test-' + i + '.jsonl',
      mimeType: 'application/json',
      buffer: Buffer.from(body),
    })),
  );
  const c = page.getByTestId('timeline-canvas');
  await expect(c).toHaveAttribute('data-agent-count', '6', { timeout: 30000 });
  await button(page, 'Split view').click();
  await page.keyboard.press('/');
  await page.getByLabel('Action name').selectOption('CommandExecution');
  await expect(c).toHaveAttribute('data-match-count', '4802');
  await button(page, 'Previous match').click();
  await expect(page.locator('.session-log-entry[aria-current=true]').first()).toBeInViewport();
  expect(await page.locator('.session-log-entry').count()).toBeLessThan(100);
  await button(page, 'Only matches').click();
  await expect(c).toHaveAttribute('data-span-count', '4802');
  const width = (await c.boundingBox())!.width;
  await button(page, 'Select matches').click();
  await expect(page.locator('.details-tabs .active')).toHaveText('Selection (4802)');
  expect(await page.locator('.spans-table tbody tr').count()).toBeLessThan(60);
  expect((await c.boundingBox())!.width).toBe(width);
});
