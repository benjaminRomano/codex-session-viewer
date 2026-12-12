import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// The wrapper contains six calls. Five finish at 5 s, one at 6 s.
// A late terminal record establishes the real turn boundary at 5 s.
async function fixture() {
  const lines = (
    await readFile('tests/fixtures/rollouts/archived_sessions/rollout-review.jsonl', 'utf8')
  )
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  delete lines[0].payload.parent_thread_id;
  lines[0].payload.agent_path = '/root';
  lines.at(-1).payload.completed_at = 1788739205;
  const lint = lines.find((row) => row.payload.item?.status === 'failed');
  const copies = Array.from({ length: 4 }, (_, index) => {
    const copy = structuredClone(lint);
    copy.payload.item.id = 'exec-bbbbbbbb-1111-4111-8111-00000000000' + (index + 3);
    copy.payload.item.command = ['verify', 'case-' + index];
    return copy;
  });
  lines.splice(lines.indexOf(lint) + 1, 0, ...copies);
  return lines.map((row) => JSON.stringify(row)).join('\n') + '\n';
}

test('cell action pages stay bounded and turn-scoped selections preserve full timing', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('input[aria-label="Import session files"]').setInputFiles({
    name: 'inspection.jsonl',
    mimeType: 'application/json',
    buffer: Buffer.from(await fixture()),
  });
  const stats = page.getByRole('button', { name: 'Statistics', exact: true });
  await stats.click();
  await page.locator('.stats-table tr').filter({ hasText: 'functions.exec' }).click();
  const actions = page.locator('.cell-actions');
  await actions.getByRole('button', { name: /6 recorded actions/ }).click();
  await expect(actions.locator(':scope > button')).toHaveCount(4);
  await actions.getByRole('button', { name: 'Next cell actions' }).click();
  await expect(actions.locator(':scope > button')).toHaveCount(2);
  await actions.locator(':scope > button').first().click();
  await expect(page.locator('.span-detail-title')).toContainText('CommandExecution');
  await page.getByRole('button', { name: 'Turn', exact: true }).click();
  await stats.click();
  await page.locator('.stats-table tr').filter({ hasText: 'CommandExecution' }).click();
  await expect(page.locator('.selection-summary')).toContainText('1.90 s elapsed');
  await expect(page.locator('.spans-table tr').filter({ hasText: 'cargo test' })).toContainText(
    '1.90 s',
  );
  await expect(page.locator('.inspector')).toContainText('Full duration');
  await expect(page.locator('.inspector')).toContainText('2.90 s');
});
