import { expect, test, type Page } from '@playwright/test';

// System > Disks and the sidebar widget, from the mock stack's /diskspace and /rootfolder
// (apps/server/test/msw/fixtures.ts): two NAS volumes Sonarr's /diskspace never lists (its root
// folders carry their own figures), Radarr 4K's /data4k, and one system disk seen at /, /config
// and /downloads. The pin test unpins again, so the shared database is left as it was.
test.describe.configure({ mode: 'serial' });

const widget = (page: Page) => page.getByRole('link', { name: /^Disks: open System > Disks$/ });
const widgetNames = (page: Page) =>
  widget(page).getByTestId('disk-widget-row').locator('span[title]').allTextContents();

test('System > Disks groups readings into physical disks', async ({ page }) => {
  await page.goto('/system/disks');
  await expect(page.getByRole('heading', { name: 'Disks', exact: true })).toBeVisible();

  const media = page.getByRole('region', { name: 'Media disks' });
  const rows = media.getByTestId('disk-row');
  await expect(rows).toHaveCount(3);
  const qnap = rows.filter({ hasText: 'Root folders: /movies, /tv' });
  await expect(qnap).toContainText('/movies');
  await expect(qnap.getByText('Sonarr', { exact: true })).toBeVisible();
  await expect(qnap.getByText('Radarr', { exact: true })).toBeVisible();
  await expect(rows.filter({ hasText: 'Root folders: /movies-flash, /tv-flash' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Root folders: /data4k/movies' })).toContainText(
    'Filling up',
  );
  await expect(page.getByTestId('unplaced-root-folders')).toHaveCount(0);

  // One system disk, not media, collapsed.
  const other = page.locator('details', { hasText: 'Other disks' });
  await expect(other.getByTestId('disk-row').first()).toBeHidden();
  await other.getByText('Other disks').click();
  await expect(other.getByTestId('disk-row')).toHaveCount(1);
  await expect(other).toContainText('Also at /config, /downloads');

  // No keys or service addresses reach the browser.
  const body = await (await page.request.get('/api/disks')).text();
  for (const key of ['sonarr-key-0001', 'radarr-key-0001', 'radarr4k-key-0001']) {
    expect(body).not.toContain(key);
  }
  expect(body).not.toContain('localhost');
});

test('the widget shows the media disks, or only the pinned ones, and the pin survives a reload', async ({
  page,
}) => {
  await page.goto('/system/disks');
  await expect(widget(page)).toBeVisible();
  expect(await widgetNames(page)).toEqual(['/data4k', '/movies', '/movies-flash']);

  // Pin the system disk: the widget shows only it, and "Other disks" stays open after a reload.
  const other = page.locator('details', { hasText: 'Other disks' });
  await other.getByText('Other disks').click();
  const system = other.getByTestId('disk-row');
  await system.getByRole('button', { name: 'Pin to sidebar' }).click();
  await expect(system.getByRole('button', { name: 'Unpin from sidebar' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(widget(page).getByTestId('disk-widget-row')).toHaveCount(1);
  expect(await widgetNames(page)).toEqual(['/']);

  await page.reload();
  await expect(widget(page).getByTestId('disk-widget-row')).toHaveCount(1);
  expect(await widgetNames(page)).toEqual(['/']);
  await expect(other.getByTestId('disk-row')).toBeVisible();

  // Unpin: back to the media disks.
  await other.getByRole('button', { name: 'Unpin from sidebar' }).click();
  await expect(widget(page).getByTestId('disk-widget-row')).toHaveCount(3);

  await widget(page).click();
  await expect(page).toHaveURL(/\/system\/disks$/);
});
