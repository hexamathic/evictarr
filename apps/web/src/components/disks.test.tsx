import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import type { DiskDto, DisksResponse } from '@evictarr/shared';
import { DiskWidget } from './disk-widget';
import { DisksView } from './disks-view';
import { UsageSparkline, usageLevel } from './disk-usage';

afterEach(cleanup);

const TB = 1024 ** 4;
const disk = (path: string, isMedia: boolean, usedTb = 6, totalTb = 8): DiskDto => ({
  key: `${path}|${totalTb * TB}`,
  path,
  label: null,
  totalBytes: totalTb * TB,
  freeBytes: (totalTb - usedTb) * TB,
  usedBytes: usedTb * TB,
  isMedia,
  rootFolders: isMedia ? [`${path}/tv`] : [],
  services: [{ id: 1, name: 'Sonarr', type: 'sonarr' }],
});

let response: DisksResponse;
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(response))),
  );
  return () => vi.unstubAllGlobals();
});

async function renderWidget() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({ component: DiskWidget }),
    history: createMemoryHistory(),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
}

describe('DiskWidget', () => {
  it('shows a row per media disk and links to System > Disks', async () => {
    response = {
      disks: [disk('/data', true), disk('/data4k', true, 7.8), disk('/config', false)],
      errors: [],
      fetchedAt: new Date().toISOString(),
    };
    await renderWidget();
    const link = await screen.findByRole('link', { name: /media disks/i });
    expect(link.getAttribute('href')).toBe('/system/disks');
    const rows = within(link).getAllByTestId('disk-widget-row');
    expect(rows.map((r) => r.textContent)).toEqual(['/data2.0 TB free', '/data4k205 GB free']);
    expect(
      within(link)
        .getAllByRole('meter')
        .map((m) => m.dataset.level),
    ).toEqual(['normal', 'critical']);
  });

  it('renders nothing without media disks', async () => {
    response = { disks: [disk('/config', false)], errors: [], fetchedAt: '' };
    await renderWidget();
    // Give the query time to resolve.
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('renders nothing when the request fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"message":"no"}', { status: 500 })),
    );
    await renderWidget();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('DisksView', () => {
  const data = {
    disks: [disk('/data', true), disk('/', false, 0.1, 0.25), disk('/config', false, 0.1, 0.25)],
    errors: [{ serviceId: 3, serviceName: 'Radarr 4K', message: 'Radarr 4K: HTTP 500' }],
  };

  it('lists media disks, with other mounts collapsed, and the errors', () => {
    render(<DisksView data={data} history={[]} />);
    const media = screen.getByRole('region', { name: 'Media disks' });
    expect(within(media).getAllByTestId('disk-row')).toHaveLength(1);
    expect(within(media).getByText('/data')).toBeTruthy();
    expect(within(media).getByText('Root folders: /data/tv')).toBeTruthy();
    expect(within(media).getByText('Not enough history yet')).toBeTruthy();

    const details = screen.getByText('Other mounts').closest('details')!;
    expect(details.open).toBe(false);
    expect(within(details).getAllByTestId('disk-row')).toHaveLength(2);
    fireEvent.click(within(details).getByText('Other mounts'));
    expect(details.open).toBe(true);

    expect(screen.getByRole('alert').textContent).toContain('Could not read disks from Radarr 4K');
  });

  it('shows the sparkline from the history of each media disk', () => {
    const points = [
      { at: '2027-01-01T00:00:00Z', totalBytes: 8 * TB, freeBytes: 3 * TB },
      { at: '2027-01-02T00:00:00Z', totalBytes: 8 * TB, freeBytes: 2 * TB },
    ];
    render(
      <DisksView data={data} history={[{ key: data.disks[0]!.key, path: '/data', points }]} />,
    );
    const chart = screen.getByRole('img');
    expect(chart.getAttribute('aria-label')).toMatch(/last 30 days: 5.0 TB .* 6.0 TB now/);
  });

  it('has no "Other mounts" section without other mounts', () => {
    render(<DisksView data={{ disks: [disk('/data', true)], errors: [] }} history={[]} />);
    expect(screen.queryByText('Other mounts')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('usage', () => {
  it.each([
    [0, 'normal'],
    [84.9, 'normal'],
    [85, 'warning'],
    [94.9, 'warning'],
    [95, 'critical'],
    [100, 'critical'],
  ])('%s%% used is %s', (pct, level) => expect(usageLevel(pct)).toBe(level));

  it('the sparkline needs two points', () => {
    render(<UsageSparkline points={[]} days={30} />);
    expect(screen.getByText('Not enough history yet')).toBeTruthy();
  });
});
