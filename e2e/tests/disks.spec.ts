import { expect, test } from '@playwright/test';

// System > Disks and the sidebar widget, from the mock stack's /diskspace and /rootfolder
// (apps/server/test/msw/fixtures.ts: Sonarr and Radarr share /data, Radarr 4K has /data4k).
// Read-only: nothing here changes the shared database.

test('System > Disks shows the media disks, merged, with other mounts collapsed', async ({
  page,
}) => {
  await page.goto('/system/disks');
  await expect(page.getByRole('heading', { name: 'Disks', exact: true })).toBeVisible();

  const media = page.getByRole('region', { name: 'Media disks' });
  const rows = media.getByTestId('disk-row');
  await expect(rows).toHaveCount(2);
  const data = rows.filter({ hasText: '/data/movies' });
  await expect(data).toContainText('tank');
  await expect(data).toContainText('Root folders: /data/movies, /data/tv');
  await expect(data.getByText('Sonarr', { exact: true })).toBeVisible();
  await expect(data.getByText('Radarr', { exact: true })).toBeVisible();
  await expect(rows.filter({ hasText: '/data4k/movies' })).toContainText('Filling up');

  const other = page.locator('details', { hasText: 'Other mounts' });
  await expect(other.getByTestId('disk-row').first()).toBeHidden();
  await other.getByText('Other mounts').click();
  await expect(other.getByTestId('disk-row')).toHaveCount(3);
  await expect(other).toContainText('/config');

  // No keys or service addresses reach the browser.
  const body = await (await page.request.get('/api/disks')).text();
  for (const key of ['sonarr-key-0001', 'radarr-key-0001', 'radarr4k-key-0001']) {
    expect(body).not.toContain(key);
  }
  expect(body).not.toContain('localhost');
});

test('the sidebar widget shows the media disks and links to System > Disks', async ({ page }) => {
  await page.goto('/library');
  const widget = page.getByRole('link', { name: /media disks/i });
  await expect(widget).toBeVisible();
  await expect(widget.getByTestId('disk-widget-row')).toHaveCount(2);
  await expect(widget).toContainText('free');
  await widget.click();
  await expect(page).toHaveURL(/\/system\/disks$/);
});
