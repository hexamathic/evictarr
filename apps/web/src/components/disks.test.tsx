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
const disk = (
  name: string,
  isMedia: boolean,
  usedTb = 6,
  totalTb = 8,
  extra: Partial<DiskDto> = {},
): DiskDto => ({
  key: `disk:${totalTb * TB}:${name}`,
  name,
  label: null,
  paths: [name],
  totalBytes: totalTb * TB,
  freeBytes: (totalTb - usedTb) * TB,
  usedBytes: usedTb * TB,
  isMedia,
  pinned: false,
  rootFolders: isMedia ? [`${name}/tv`] : [],
  services: [{ id: 1, name: 'Sonarr', type: 'sonarr' }],
  ...extra,
});
const respond = (disks: DiskDto[]): DisksResponse => ({
  disks,
  unplacedRootFolders: [],
  errors: [],
  fetchedAt: new Date().toISOString(),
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
  it('with nothing pinned, shows a row per media disk and links to System > Disks', async () => {
    response = respond([disk('/data', true), disk('/data4k', true, 7.8), disk('/config', false)]);
    await renderWidget();
    const link = await screen.findByRole('link', { name: /disks/i });
    expect(link.getAttribute('href')).toBe('/system/disks');
    const rows = within(link).getAllByTestId('disk-widget-row');
    expect(rows.map((r) => r.textContent)).toEqual(['/data2.0 TB free', '/data4k205 GB free']);
    expect(
      within(link)
        .getAllByRole('meter')
        .map((m) => m.dataset.level),
    ).toEqual(['normal', 'critical']);
  });

  it('shows only the pinned disks when some are pinned', async () => {
    response = respond([
      disk('/data', true),
      disk('/data4k', true, 7.8, 8, { pinned: true }),
      disk('/', false, 0.1, 0.25, { pinned: true, paths: ['/', '/config'] }),
    ]);
    await renderWidget();
    const link = await screen.findByRole('link', { name: /disks/i });
    const rows = within(link).getAllByTestId('disk-widget-row');
    expect(rows.map((r) => r.querySelector('[title]')?.textContent)).toEqual(['/data4k', '/']);
    expect(rows[1]!.querySelector('[title]')?.getAttribute('title')).toBe('/: /, /config');
  });

  it('renders nothing without media or pinned disks', async () => {
    response = respond([disk('/config', false)]);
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
  const data: Pick<DisksResponse, 'disks' | 'errors' | 'unplacedRootFolders'> = {
    disks: [
      disk('/movies', true, 6, 8, { rootFolders: ['/movies', '/tv'] }),
      disk('/', false, 0.1, 0.25, { paths: ['/', '/config', '/downloads'] }),
      disk('/backup', false, 0.1, 0.5),
    ],
    unplacedRootFolders: [],
    errors: [{ serviceId: 3, serviceName: 'Radarr 4K', message: 'Radarr 4K: HTTP 500' }],
  };

  it('lists media disks, with other disks collapsed, and the errors', () => {
    render(<DisksView data={data} history={[]} />);
    const media = screen.getByRole('region', { name: 'Media disks' });
    expect(within(media).getAllByTestId('disk-row')).toHaveLength(1);
    expect(within(media).getByText('/movies')).toBeTruthy();
    expect(within(media).getByText('Root folders: /movies, /tv')).toBeTruthy();
    expect(within(media).getByText('Not enough history yet')).toBeTruthy();

    const details = screen.getByText('Other disks').closest('details')!;
    expect(details.open).toBe(false);
    expect(within(details).getAllByTestId('disk-row')).toHaveLength(2);
    expect(within(details).getByText('Also at /config, /downloads')).toBeTruthy();
    // No sparkline for a disk that is neither media nor pinned.
    expect(within(details).queryByText('Not enough history yet')).toBeNull();
    fireEvent.click(within(details).getByText('Other disks'));
    expect(details.open).toBe(true);

    expect(screen.getByRole('alert').textContent).toContain('Could not read disks from Radarr 4K');
  });

  it('shows the sparkline from the history of each media disk', () => {
    const points = [
      { at: '2027-01-01T00:00:00Z', totalBytes: 8 * TB, freeBytes: 3 * TB },
      { at: '2027-01-02T00:00:00Z', totalBytes: 8 * TB, freeBytes: 2 * TB },
    ];
    render(
      <DisksView data={data} history={[{ key: data.disks[0]!.key, name: '/movies', points }]} />,
    );
    const chart = screen.getByRole('img');
    expect(chart.getAttribute('aria-label')).toMatch(/last 30 days: 5.0 TB .* 6.0 TB now/);
  });

  it('has no "Other disks" section without other disks', () => {
    render(<DisksView data={respond([disk('/data', true)])} history={[]} />);
    expect(screen.queryByText('Other disks')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('opens "Other disks" when it holds a pinned disk, with its sparkline', () => {
    render(
      <DisksView
        data={respond([disk('/data', true), disk('/', false, 0.1, 0.25, { pinned: true })])}
        history={[]}
      />,
    );
    const details = screen.getByText('Other disks').closest('details')!;
    expect(details.open).toBe(true);
    expect(within(details).getByText('Pinned')).toBeTruthy();
    expect(within(details).getByText('Not enough history yet')).toBeTruthy();
  });

  it('pin toggles call back with the new state', () => {
    const onPin = vi.fn();
    render(
      <DisksView
        data={respond([disk('/data', true), disk('/data4k', true, 6, 8, { pinned: true })])}
        history={[]}
        onPin={onPin}
      />,
    );
    const pin = screen.getByRole('button', { name: 'Pin to sidebar' });
    const unpin = screen.getByRole('button', { name: 'Unpin from sidebar' });
    expect(pin.getAttribute('aria-pressed')).toBe('false');
    expect(unpin.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(pin);
    fireEvent.click(unpin);
    expect(onPin.mock.calls.map(([d, pinned]) => [d.name, pinned])).toEqual([
      ['/data', true],
      ['/data4k', false],
    ]);
  });

  it('lists root folders no disk could be matched to', () => {
    render(
      <DisksView
        data={{
          ...respond([disk('/data', true)]),
          unplacedRootFolders: [
            { path: '/gone', service: { id: 2, name: 'Radarr', type: 'radarr' }, freeBytes: null },
          ],
        }}
        history={[]}
      />,
    );
    expect(screen.getByTestId('unplaced-root-folders').textContent).toBe(
      "Couldn't tell which disk holds: /gone (Radarr)",
    );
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
