import { expect, test, type Page } from '@playwright/test';
import { mockUrl } from '../ports';

// Actions on the Library, outside any list. Runs first after the setup (files run in name order),
// on the shared database: it leaves no whitelist behind and only dry-run deletes The Matrix and
// The Wire, which the later specs do not use.
test.describe.configure({ mode: 'serial' });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  // Never rely on the default: these tests must only ever dry-run.
  const res = await page.request.put('/api/settings', { data: { 'deletion.dryRun': true } });
  expect(res.ok()).toBe(true);
});
test.afterAll(async () => {
  await page.request.put('/api/settings', { data: { 'deletion.dryRun': true } });
  await page.close();
});

const row = (name: RegExp) => page.getByRole('row', { name });
const matrix = /The Matrix \(1999\)/;
const wire = /The Wire/;

test('whitelist a row from the Library, see the badge, then remove it', async () => {
  await page.goto('/library');
  await row(matrix).getByLabel('Select row').check();
  await expect(page.getByText(/^1 selected/)).toBeVisible();
  await page.getByRole('button', { name: 'Whitelist…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Applies to every list.');
  await expect(dialog.getByRole('radio')).toHaveCount(0);
  await dialog.getByLabel('Reason (optional)').fill('Classic');
  await dialog.getByRole('button', { name: 'Whitelist' }).click();
  await expect(dialog).toBeHidden();

  const badge = row(matrix).getByText('Whitelisted', { exact: true });
  await expect(badge).toBeVisible();
  await expect(row(matrix).getByTitle(/Whitelisted on every list · Classic/)).toBeVisible();
  // The selection is cleared after the action.
  await expect(page.getByText('Select items to delete or whitelist them.')).toBeVisible();

  // The whitelist filter shows only it.
  await page.getByRole('combobox', { name: 'Whitelist' }).selectOption('global');
  await expect(row(matrix)).toBeVisible();
  await expect(row(/Inception/)).toHaveCount(0);

  // Remove it from the row's actions menu.
  await row(matrix)
    .getByRole('button', { name: /Actions for The Matrix/ })
    .click();
  await page.getByRole('menuitem', { name: 'Remove from whitelist' }).click();
  await expect(row(matrix)).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Whitelist' }).selectOption('none');
  await expect(row(matrix)).toBeVisible();
  await page.getByRole('combobox', { name: 'Whitelist' }).selectOption('');
  await expect(row(matrix).getByText('Whitelisted', { exact: true })).toHaveCount(0);

  await page.goto('/activity');
  await expect(row(/The Matrix/).first()).toContainText('Whitelist removed');
});

test('the Library shows ratings with their source', async () => {
  await page.goto('/library');
  // The 4K copy of Inception has no rating in Radarr; the HD one has IMDb's.
  await expect(row(/Inception/).getByTitle('IMDb rating')).toHaveText('8.8');
  await expect(row(/Breaking Bad/).getByTitle('TVDb rating')).toHaveText('9.5');
});

test('a filter change clears the selection', async () => {
  await page.goto('/library');
  await row(matrix).getByLabel('Select row').check();
  await expect(page.getByText(/^1 selected/)).toBeVisible();
  await page.getByRole('combobox', { name: 'Type' }).selectOption('series');
  await expect(page.getByText('Select items to delete or whitelist them.')).toBeVisible();
  await page.getByRole('combobox', { name: 'Type' }).selectOption('');
  await expect(row(matrix).getByLabel('Select row')).not.toBeChecked();
});

test('a dry run delete of two items from the Library deletes nothing and is logged', async () => {
  await page.goto('/library');
  await row(matrix).getByLabel('Select row').check();
  await row(wire).getByLabel('Select row').check();
  await expect(page.getByText(/^2 selected/)).toBeVisible();
  await page.getByRole('button', { name: 'Delete…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading')).toContainText('Dry run: Delete 2 items');
  await expect(dialog.getByRole('checkbox')).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Run dry run' }).click();
  await expect(dialog).toContainText('Dry run finished: 2 succeeded, 0 failed.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();

  // Still in Radarr and in the Library.
  const movie = await page.request.get(`${mockUrl.radarr}/api/v3/movie/2`, {
    headers: { 'X-Api-Key': 'radarr-key-0001' },
  });
  expect(movie.status()).toBe(200);
  await expect(row(matrix)).toBeVisible();

  await page.goto('/activity');
  await expect(row(/The Matrix/).first()).toContainText('Would delete (dry run)');
  await expect(row(/The Wire/).first()).toContainText('Would delete (dry run)');
});
