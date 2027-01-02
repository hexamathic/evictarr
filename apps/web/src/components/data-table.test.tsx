import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ColumnDef } from '@tanstack/react-table';
import type { MediaItemDto } from '@evictarr/shared';
import { mediaItem as item } from '@/lib/test-fixtures';
import { DataTable, sortNullAtBottom } from './data-table';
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
const titles = () => dataRows().map((r) => r.querySelector('.font-medium')!.textContent);
const header = (name: RegExp) =>
  screen.getAllByRole('columnheader').find((h) => within(h).queryByRole('button', { name }))!;

/** Clicks the header until it sorts in `dir`, then returns the titles in order. */
async function sortBy(name: RegExp, dir: 'ascending' | 'descending') {
  for (let i = 0; i < 3 && header(name).getAttribute('aria-sort') !== dir; i++)
    await act(async () => fireEvent.click(within(header(name)).getByRole('button')));
  expect(header(name).getAttribute('aria-sort')).toBe(dir);
  return titles();
}

const day = (d: number) => `2026-01-${String(d).padStart(2, '0')}T00:00:00.000Z`;
const request = (d: number) => ({ user: 'ann', is4k: false, requestedAt: day(d) });

// Each column: three items with values 1 < 2 < 3 and one empty item (Movie 0004).
const cases: {
  column: RegExp;
  over: (v: number | null) => Partial<MediaItemDto>;
  empty: 'smallest' | 'bottom';
}[] = [
  {
    column: /^last watched/i,
    over: (v) => ({ lastWatchedAt: v === null ? null : day(v) }),
    empty: 'smallest',
  },
  { column: /^plays/i, over: (v) => ({ playCount: v }), empty: 'smallest' },
  { column: /^size/i, over: (v) => ({ sizeBytes: v }), empty: 'bottom' },
  {
    column: /^added/i,
    over: (v) => ({ plexAddedAt: v === null ? null : day(v) }),
    empty: 'bottom',
  },
  {
    column: /^requested by/i,
    over: (v) => ({ requests: v ? [request(v)] : [] }),
    empty: 'bottom',
  },
  {
    column: /^rating/i,
    over: (v) => ({ rating: v, ratingSource: v ? 'tmdb' : null }),
    empty: 'bottom',
  },
];

describe('DataTable sorting of empty values', () => {
  it.each(cases)('$column: empty is $empty', async ({ column, over, empty }) => {
    // Out of order on purpose, so the sort has to move every row.
    const items = [item(2, over(2)), item(4, over(null)), item(1, over(1)), item(3, over(3))];
    render(<MediaTable items={items} requests />);
    const asc = await sortBy(column, 'ascending');
    const desc = await sortBy(column, 'descending');
    const values = ['Movie 0001', 'Movie 0002', 'Movie 0003'];
    const none = 'Movie 0004';
    if (empty === 'smallest') {
      expect(asc).toEqual([none, ...values]);
      expect(desc).toEqual([...values].reverse().concat(none));
    } else {
      expect(asc).toEqual([...values, none]);
      expect(desc).toEqual([...values].reverse().concat(none));
    }
  });

  it('keeps rows without a deletion date at the bottom (list detail)', async () => {
    type Row = { id: string; deleteAt: string | null };
    const columns: ColumnDef<Row>[] = [
      { id: 'title', accessorFn: (r) => r.id, header: 'Title', cell: ({ row }) => row.original.id },
      {
        id: 'deleteAt',
        ...sortNullAtBottom((r: Row) => r.deleteAt),
        header: 'Deletion date',
        sortDescFirst: false,
        cell: ({ row }) => row.original.deleteAt ?? '—',
      },
    ];
    const data: Row[] = [
      { id: 'b', deleteAt: day(2) },
      { id: 'none', deleteAt: null },
      { id: 'a', deleteAt: day(1) },
    ];
    render(<DataTable data={data} columns={columns} getRowId={(r) => r.id} />);
    const ids = () => dataRows().map((r) => within(r).getAllByRole('cell')[0]!.textContent);
    const click = () =>
      act(async () => fireEvent.click(screen.getByRole('button', { name: /deletion date/i })));
    await click();
    expect(header(/deletion date/i).getAttribute('aria-sort')).toBe('ascending');
    expect(ids()).toEqual(['a', 'b', 'none']);
    await click();
    expect(ids()).toEqual(['b', 'a', 'none']);
  });
});
