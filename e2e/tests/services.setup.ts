import { expect, test as setup } from '@playwright/test';
import { mockUrl } from '../ports';

// Keys of the mock stack (apps/server/test/msw/fixtures.ts).
const services = [
  { add: 'Add Plex', name: 'Plex', url: mockUrl.plex, key: 'plex-token-abc123', ok: /Plex/i },
  {
    add: 'Add Tautulli',
    name: 'Tautulli',
    url: mockUrl.tautulli,
    key: 'tautulli-key-0001',
    ok: /Tautulli/,
  },
  { add: 'Add Sonarr', name: 'Sonarr', url: mockUrl.sonarr, key: 'sonarr-key-0001', ok: /Sonarr/ },
  { add: 'Add Radarr', name: 'Radarr', url: mockUrl.radarr, key: 'radarr-key-0001', ok: /Radarr/ },
  {
    add: 'Add Radarr',
    name: 'Radarr 4K',
    url: mockUrl.radarr4k,
    key: 'radarr4k-key-0001',
    ok: /Radarr/,
  },
  { add: 'Add Seerr', name: 'Seerr', url: mockUrl.seerr, key: 'seerr-key-0001', ok: /Seerr/ },
];

setup('connect the mock services and sync the library', async ({ page }) => {
  await page.goto('/settings/services');
  await expect(page.getByRole('heading', { name: 'Services' })).toBeVisible();

  // A wrong key is reported in the dialog and nothing is saved.
  await page.getByRole('button', { name: 'Add Sonarr' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('URL', { exact: true }).fill(mockUrl.sonarr);
  await dialog.getByLabel('API key').fill('wrong-key');
  await dialog.getByRole('button', { name: 'Test' }).click();
  await expect(dialog.getByRole('status')).toContainText(/401|unauthori[sz]ed|API key/i);
  await dialog.press('Escape');
  await expect(dialog).toBeHidden();

  for (const s of services) {
    await page.getByRole('button', { name: s.add }).click();
    const d = page.getByRole('dialog');
    await d.getByLabel('Name').fill(s.name);
    await d.getByLabel('URL', { exact: true }).fill(s.url);
    await d.getByLabel(s.add === 'Add Plex' ? 'Plex token' : 'API key').fill(s.key);
    await d.getByRole('button', { name: 'Test' }).click();
    await expect(d.getByRole('status')).toContainText(s.ok);
    await d.getByRole('button', { name: 'Save' }).click();
    await expect(d).toBeHidden();
  }
  // Single-instance services can't be added twice.
  await expect(page.getByRole('button', { name: 'Add Plex' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add Tautulli' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add Seerr' })).toHaveCount(0);

  // Keys are masked once saved and never sent back to the browser.
  const res = await page.request.get('/api/services');
  const body = await res.text();
  for (const s of services) expect(body).not.toContain(s.key);

  await page.getByRole('link', { name: 'Library' }).click();
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(
    // Library rows start with their selection checkbox.
    page.getByRole('row', { name: /^Select row Inception \(2010\) Movie · Movies · Radarr / }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('row', { name: /Breaking Bad/ })).toBeVisible();

  // Seerr requests: the requester column and the filter.
  await expect(page.getByRole('row', { name: /Breaking Bad.* carol \+1/ })).toBeVisible();
  await page
    .getByRole('combobox', { name: 'Requested by' })
    .selectOption({ label: 'Requested by Dave' });
  await expect(page.getByRole('row', { name: /Tenet/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Breaking Bad/ })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Requested by' }).selectOption('');
});
