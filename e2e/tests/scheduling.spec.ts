import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { mockUrl } from '../ports';

// Notifications and automatic deletion in dry run (the default). Runs after lists.spec.ts, in
// order, on the same throwaway database and mock stack. Nothing here can reach a real service.
test.describe.configure({ mode: 'serial' });

const SECRET = 'e2e-secret-token-1234';
const LIST = 'Leaving soon';

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
});
test.afterAll(async () => {
  // Leave nothing behind that could auto-delete in a later test.
  const lists = (await (await page.request.get('/api/lists')).json()) as {
    id: number;
    name: string;
  }[];
  for (const l of lists.filter((x) => x.name === LIST)) {
    await page.request.delete(`/api/lists/${l.id}`);
  }
  await page.request.put('/api/settings', { data: { 'deletion.dryRun': true } });
  await page.close();
});

const received = async () =>
  (await (await page.request.get(`${mockUrl.webhook}/received`)).json()) as {
    path: string;
    body: { event: string; title: string; dryRun: boolean };
  }[];

/**
 * Deletion dates are days away by design, so make the list's items due in the e2e database
 * itself (e2e/.tmp-config, created fresh for this run by scripts/start-app.mjs).
 */
function makeDue(listName: string, joinedDaysAgo = 10) {
  const require = createRequire(resolve(import.meta.dirname, '../../apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(resolve(import.meta.dirname, '../.tmp-config/evictarr.db'));
  try {
    db.prepare(
      `UPDATE list_item SET added_at = ?, delete_at = ?
       WHERE status = 'active' AND list_id = (SELECT id FROM list WHERE name = ?)`,
    ).run(
      new Date(Date.now() - joinedDaysAgo * 86_400_000).toISOString(),
      new Date(Date.now() - 3_600_000).toISOString(),
      listName,
    );
  } finally {
    db.close();
  }
}

test('add a webhook notification, send a test, and never see the URL again', async () => {
  await page.goto('/settings/notifications');
  await page.getByRole('button', { name: 'Add webhook' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Mock hook');
  await dialog.getByLabel('Webhook URL').fill(`${mockUrl.webhook}/hook/${SECRET}`);
  await dialog.getByRole('button', { name: 'Send test' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Test message sent');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByText('Mock hook', { exact: true })).toBeVisible();
  await expect(page.getByText(/^http:\/\/localhost:\d+\/••••1234$/)).toBeVisible();
  expect(await page.content()).not.toContain(SECRET);
  const api = await page.request.get('/api/notifications');
  expect(await api.text()).not.toContain(SECRET);
  expect((await received()).map((r) => r.body.event)).toContain('test');
});

test('auto-delete in dry run logs what it would delete and deletes nothing', async () => {
  await page.goto('/lists/new');
  await page.getByLabel('Name').fill(LIST);
  await page.getByRole('radio', { name: 'Movies' }).click();
  await page.getByLabel('Start from a template').selectOption('Empty');
  await page.getByLabel('Field').selectOption({ label: 'Size on disk' });
  await page.getByLabel('Operator').selectOption({ label: '>' });
  await page.getByLabel('Value').fill('10');

  // The days only show with auto-delete on (raising a stored value below the 7-day minimum is
  // covered in list-editor.test.tsx; a new list starts at 30).
  await expect(page.getByLabel('Days until deletion')).toBeHidden();
  await page.getByLabel('Delete automatically when the date passes').click();
  const days = page.getByLabel('Days until deletion');
  await expect(days).toHaveValue('30');
  // Fewer days than the minimum is refused.
  await days.fill('2');
  await expect(page.getByText('Automatic deletion needs at least 7 days')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create list' })).toBeDisabled();
  await days.fill('7');
  await expect(
    page.getByText('Dry run is on: it only records what it would delete.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Create list' }).click();

  await expect(page.getByRole('heading', { name: LIST })).toBeVisible();
  const banner = page.getByRole('status').filter({ hasText: 'Auto-delete is on' });
  await expect(banner).toContainText('dry run');
  await expect(page.getByRole('columnheader', { name: 'Deletion date' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'On list since' })).toHaveCount(0);
  const tenet = page.getByRole('row', { name: /Tenet \(2020\)/ });
  await expect(tenet).toContainText(/in 7 days/);
  // Not due and nothing in the way: just the date, no note (the banner has the list's state).
  await expect(tenet.getByLabel('Automatic')).toBeVisible();
  await expect(tenet.getByTitle(/ · deleted automatically$/)).toHaveText(/^in 7 days$/);
  await tenet.getByLabel('Select row').check();
  await expect(page.getByRole('button', { name: 'Reset timer' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear' }).click();

  // Due, but joined the list less than 7 days ago: held, as the auto-delete job does.
  makeDue(LIST, 2);
  await page.reload();
  await expect(tenet).toContainText('due now');
  await expect(tenet).toContainText('held until');

  makeDue(LIST);
  await page.reload();
  await expect(tenet).toContainText('due now');
  await expect(tenet).toContainText('dry run: logged only');

  await page.goto('/system/tasks');
  await page.getByRole('button', { name: 'Run Automatic deletion now' }).click();
  const history = page.getByRole('row', { name: /Automatic deletion/ }).first();
  await expect(history).toContainText(/would delete: 2/, { timeout: 15_000 });
  await expect(history).toContainText('(dry run)');

  // Still in Radarr: nothing was deleted.
  const movie = await page.request.get(`${mockUrl.radarr}/api/v3/movie/3`, {
    headers: { 'X-Api-Key': 'radarr-key-0001' },
  });
  expect(movie.status()).toBe(200);

  await page.goto('/activity');
  const row = page.getByRole('row', { name: /Tenet/ }).first();
  await expect(row).toContainText('Would delete (dry run)');
  await expect(row).toContainText('auto-delete');

  await expect
    .poll(async () => (await received()).find((r) => r.body.event === 'media.deleted')?.body)
    .toMatchObject({
      dryRun: true,
      title: 'Dry run: 2 items would have been deleted automatically',
    });
});
