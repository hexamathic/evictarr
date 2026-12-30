import { expect, test, type Page } from '@playwright/test';
import { mockUrl } from '../ports';

// One list, then whitelist and delete flows on it. Tests depend on each other, so run in order.
test.describe.configure({ mode: 'serial' });

let page: Page;
let listUrl: string;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
});
test.afterAll(async () => {
  // Leave the safe default behind even if a test failed half-way.
  await page.request.put('/api/settings', { data: { 'deletion.dryRun': true } });
  await page.close();
});

const row = (name: RegExp) => page.getByRole('row', { name });
const inception = /Inception \(2010\) Movie · Movies · Radarr /;

test('build a list with the rule builder and a live preview', async () => {
  await page.goto('/lists');
  await page.getByRole('link', { name: 'New list' }).first().click();
  await page.getByLabel('Name').fill('Big movies');
  await page.getByRole('radio', { name: 'Movies' }).click();
  await page.getByLabel('Start from a template').selectOption('Empty');
  await page.getByLabel('Field').selectOption({ label: 'Size on disk' });
  await page.getByLabel('Operator').selectOption({ label: '>' });
  await page.getByLabel('Value').fill('10');

  await expect(page.getByText(/\d+ of \d+ items match/)).toBeVisible();
  await expect(row(inception)).toBeVisible();
  // The Matrix is 7.5 GB.
  await expect(row(/The Matrix/)).toHaveCount(0);

  await page.getByRole('button', { name: 'Create list' }).click();
  await expect(page.getByRole('heading', { name: 'Big movies' })).toBeVisible();
  listUrl = new URL(page.url()).pathname;
  await expect(row(inception)).toBeVisible();
  // Same media columns as the preview, including when the item was added (not when it joined the list).
  await expect(page.getByRole('columnheader', { name: 'Added' })).toBeVisible();
  await expect(row(/The Matrix/)).toHaveCount(0);

  // Explain why an item matched.
  await row(inception).getByRole('button', { name: 'Why is this on the list?' }).click();
  const explain = page.getByRole('dialog');
  await expect(explain).toContainText('Size on disk');
  await explain.press('Escape');

  // Links out to the item in its services, opened in a new tab.
  await row(inception).getByRole('button', { name: 'Open Inception in…' }).first().click();
  const radarr = page.getByRole('menuitem', { name: 'Radarr', exact: true });
  await expect(radarr).toHaveAttribute('href', `${mockUrl.radarr}/movie/27205`);
  await expect(radarr).toHaveAttribute('target', '_blank');
  await expect(page.getByRole('menuitem', { name: 'Plex' })).toHaveAttribute(
    'href',
    /^https:\/\/app\.plex\.tv\/desktop#!\/server\/abc123machine\/details\?key=%2Flibrary%2Fmetadata%2F\d+$/,
  );
  await page.keyboard.press('Escape');
});

test('whitelist an item on every list, then remove it from the whitelist', async () => {
  await page.goto(listUrl);
  await row(/Dune \(2021\)/)
    .first()
    .getByLabel('Select row')
    .check();
  await page.getByRole('button', { name: 'Whitelist…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Every list').check();
  await dialog.getByLabel('Reason (optional)').fill('Rewatching');
  await dialog.getByRole('button', { name: 'Whitelist' }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole('button', { name: /^Whitelisted/ }).click();
  await expect(row(/Dune \(2021\)/).first()).toBeVisible();
  await expect(
    row(/Dune \(2021\)/)
      .first()
      .getByTitle('Rewatching'),
  ).toHaveText('all lists');

  await page.goto('/activity');
  await expect(row(/Dune/).first()).toContainText(/Whitelist/i);

  await page.goto(`${listUrl}?status=whitelisted`);
  await page.getByLabel('Select all').check();
  await page.getByRole('button', { name: 'Remove from whitelist' }).click();
  await expect(page.getByText('0 item(s)')).toBeVisible();
  await page.getByRole('button', { name: /^On the list/ }).click();
  await expect(row(/Dune \(2021\)/).first()).toBeVisible();
});

test('a dry run deletes nothing and is logged', async () => {
  await page.goto(listUrl);
  await row(inception).getByLabel('Select row').check();
  await page.getByRole('button', { name: 'Delete…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading')).toContainText('Dry run: Delete 1 item');
  await dialog.getByRole('button', { name: 'Run dry run' }).click();
  await expect(dialog).toContainText('Dry run finished: 1 succeeded, 0 failed.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();

  // Still in Radarr and still on the list.
  const movie = await page.request.get(`${mockUrl.radarr}/api/v3/movie/1`, {
    headers: { 'X-Api-Key': 'radarr-key-0001' },
  });
  expect(movie.status()).toBe(200);
  await expect(row(inception)).toBeVisible();

  await page.goto('/activity');
  await expect(row(/Inception/).first()).toContainText('Would delete (dry run)');
});

test('turning off dry run needs a typed confirmation, then deletes through Radarr', async () => {
  await page.goto('/settings/general');
  await page.getByLabel('Dry run').click();
  const confirm = page.getByRole('dialog');
  const turnOff = confirm.getByRole('button', { name: 'Turn off dry run' });
  await expect(turnOff).toBeDisabled();
  await confirm.getByLabel('Confirmation').fill('delete');
  await expect(turnOff).toBeDisabled();
  await confirm.getByLabel('Confirmation').fill('delete for real');
  await turnOff.click();
  await expect(confirm).toBeHidden();
  await expect(page.getByLabel('Dry run')).not.toBeChecked();

  await page.goto(listUrl);
  await row(inception).getByLabel('Select row').check();
  await page.getByRole('button', { name: 'Delete…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Dry run is off. These files will be permanently deleted.');
  await dialog.getByRole('button', { name: 'Delete 1 item' }).click();
  await expect(dialog).toContainText('Finished: 1 succeeded, 0 failed.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();

  const movie = await page.request.get(`${mockUrl.radarr}/api/v3/movie/1`, {
    headers: { 'X-Api-Key': 'radarr-key-0001' },
  });
  expect(movie.status()).toBe(404);

  await page.getByRole('button', { name: /^Deleted/ }).click();
  await expect(row(inception)).toBeVisible();
  await page.goto('/activity');
  // Newest first: Seerr was left alone, since the Radarr 4K copy is still in the library.
  await expect(row(/Inception/).first()).toContainText('Seerr: skipped');
  await expect(row(/Inception/).nth(1)).toContainText('Deleted');
  const seerrMedia = await page.request.get(`${mockUrl.seerr}/api/v1/movie/27205`, {
    headers: { 'X-Api-Key': 'seerr-key-0001' },
  });
  expect((await seerrMedia.json()).mediaInfo?.id).toBe(10);

  // Back to the safe default.
  await page.goto('/settings/general');
  await page.getByLabel('Dry run').click();
  await expect(page.getByLabel('Dry run')).toBeChecked();
});
