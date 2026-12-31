import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { mediaItem as item } from '@/lib/test-fixtures';
import { MediaTable } from './media-table';

beforeAll(() => {
  // jsdom has no ResizeObserver; the virtualiser only needs it to exist.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  // jsdom has no layout either: give elements a viewport-sized box so rows get virtualised.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 800 });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 1000 });
});

afterEach(cleanup);

const dataRows = () =>
  screen.getAllByRole('row').filter((r) => within(r).queryAllByRole('cell').length > 0);

describe('MediaTable', () => {
  it('only renders the visible rows of a large list', () => {
    render(<MediaTable items={Array.from({ length: 2000 }, (_, i) => item(i + 1))} />);
    const rows = dataRows();
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.length).toBeLessThan(60);
    expect(screen.getByRole('table').getAttribute('aria-rowcount')).toBe('2000');
  });

  it('sorts by size, largest first', async () => {
    render(<MediaTable items={[item(1), item(3), item(2)]} />);
    expect(within(dataRows()[0]!).getByText('Movie 0001')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /size/i })));
    expect(within(dataRows()[0]!).getByText('Movie 0003')).toBeTruthy();
    expect(within(dataRows()[0]!).getByText('3.0 GB')).toBeTruthy();
  });

  it('shows the rating with its source, sorted highest first with unrated items last', async () => {
    render(
      <MediaTable
        items={[
          item(1, { rating: 7, ratingSource: 'tmdb' }),
          item(2),
          item(3, { rating: 8.8, ratingSource: 'imdb' }),
          item(4, { rating: 6.5, ratingSource: null }),
        ]}
      />,
    );
    expect(within(dataRows()[0]!).getByText('7.0').getAttribute('title')).toBe('TMDb rating');
    expect(within(dataRows()[1]!).getByText('—').getAttribute('title')).toBe('Rating');
    expect(within(dataRows()[3]!).getByText('6.5').getAttribute('title')).toBe('Rating');
    const titles = () => dataRows().map((r) => r.querySelector('.font-medium')!.textContent);

    const sortByRating = () => fireEvent.click(screen.getByRole('button', { name: /rating/i }));
    await act(async () => sortByRating());
    expect(titles()).toEqual(['Movie 0003', 'Movie 0001', 'Movie 0004', 'Movie 0002']);
    expect(within(dataRows()[0]!).getByText('8.8').getAttribute('title')).toBe('IMDb rating');
    await act(async () => sortByRating());
    expect(titles()).toEqual(['Movie 0004', 'Movie 0001', 'Movie 0003', 'Movie 0002']);
  });

  it('flags items that cannot be deleted', () => {
    render(
      <MediaTable
        items={[
          item(1, { matchStatus: 'unmatched', arrServiceName: null }),
          item(2, { matchStatus: 'arr_only', plexLibraryTitle: null }),
          item(3),
        ]}
      />,
    );
    expect(screen.getByText('Not in Sonarr/Radarr')).toBeTruthy();
    expect(screen.getByText('Not in Plex')).toBeTruthy();
    expect(screen.queryByText('Matched')).toBeNull();
  });

  it('shows Never for unwatched items', () => {
    render(<MediaTable items={[item(1)]} />);
    expect(within(dataRows()[0]!).getAllByText('Never').length).toBeGreaterThan(0);
  });

  it('shows the "Requested by" column only when asked, sorted by the latest request', async () => {
    const req = (user: string, requestedAt: string, is4k = false) => ({ user, requestedAt, is4k });
    const items = [
      item(1, {
        requests: [req('Alice', '2023-01-01T00:00:00Z'), req('Bob', '2023-06-01T00:00:00Z', true)],
      }),
      item(2, { requests: [] }),
      item(3, { requests: [req('Carol', '2024-01-01T00:00:00Z')] }),
      item(4),
    ];
    const { unmount } = render(<MediaTable items={items} />);
    expect(screen.queryByRole('button', { name: /requested by/i })).toBeNull();
    unmount();

    render(<MediaTable items={items} requests />);
    const first = dataRows()[0]!.querySelector('[title^="Alice:"]')!;
    expect(first.textContent).toBe('Alice +1');
    expect(first.getAttribute('title')).toMatch(/^Alice: .*\nBob \(4K\): /);
    expect(within(dataRows()[1]!).getByText('Not requested')).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: /requested by/i })));
    // Ascending: oldest latest request first, items without requests last.
    const order = () => dataRows().map((r) => within(r).getByText(/^Movie \d+$/).textContent);
    expect(order().slice(0, 2)).toEqual(['Movie 0001', 'Movie 0003']);
  });

  it('opens an item in its services from the row menu, and has no menu without links', async () => {
    const links = [
      { service: 'radarr', label: 'Radarr 4K', url: 'http://radarr.lan/movie/1' },
      { service: 'plex', label: 'Plex', url: 'https://app.plex.tv/desktop#!/server/m/details' },
    ] as const;
    render(<MediaTable items={[item(1, { links: [...links] }), item(2)]} />);
    expect(screen.queryByRole('button', { name: 'Open Movie 0002 in…' })).toBeNull();

    const trigger = screen.getByRole('button', { name: 'Open Movie 0001 in…' });
    await act(async () => fireEvent.keyDown(trigger, { key: 'Enter' }));
    const items = screen.getAllByRole('menuitem');
    expect(items.map((a) => [a.textContent, a.getAttribute('href')])).toEqual(
      links.map((l) => [l.label, l.url]),
    );
    for (const a of items) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noreferrer');
    }
  });
});
