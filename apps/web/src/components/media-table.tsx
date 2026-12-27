import { useMemo, useRef, useState } from 'react';
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { MediaItemDto } from '@evictarr/shared';
import { MatchBadge } from '@/components/match-badge';
import { Poster } from '@/components/poster';
import { formatBytes, formatDateTime, formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';

const ROW_HEIGHT = 60;

// Nulls always sort last, whatever the direction.
const nullsLast =
  <K extends keyof MediaItemDto>(key: K) =>
  (a: { original: MediaItemDto }, b: { original: MediaItemDto }) => {
    const x = a.original[key];
    const y = b.original[key];
    if (x === y) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return x < y ? -1 : 1;
  };

const columns: ColumnDef<MediaItemDto>[] = [
  {
    id: 'poster',
    header: '',
    size: 56,
    enableSorting: false,
    cell: ({ row }) => <Poster item={row.original} />,
  },
  {
    id: 'title',
    accessorKey: 'title',
    header: 'Title',
    size: 0, // flexible
    sortingFn: (a, b) => a.original.title.localeCompare(b.original.title),
    cell: ({ row }) => {
      const m = row.original;
      return (
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium" title={m.title}>
              {m.title}
            </span>
            {m.year && <span className="shrink-0 text-muted-foreground">({m.year})</span>}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
            <span>{m.type === 'movie' ? 'Movie' : 'Series'}</span>
            {m.plexLibraryTitle && <span>· {m.plexLibraryTitle}</span>}
            {m.arrServiceName && <span>· {m.arrServiceName}</span>}
            <MatchBadge status={m.matchStatus} />
          </div>
        </div>
      );
    },
  },
  {
    id: 'size',
    accessorKey: 'sizeBytes',
    header: 'Size',
    size: 100,
    sortDescFirst: true,
    sortingFn: nullsLast('sizeBytes'),
    cell: ({ row }) => formatBytes(row.original.sizeBytes),
  },
  {
    id: 'lastWatched',
    accessorKey: 'lastWatchedAt',
    header: 'Last watched',
    size: 140,
    sortingFn: nullsLast('lastWatchedAt'),
    cell: ({ row }) => (
      <span title={formatDateTime(row.original.lastWatchedAt)}>
        {formatRelative(row.original.lastWatchedAt)}
      </span>
    ),
  },
  {
    id: 'plays',
    accessorKey: 'playCount',
    header: 'Plays',
    size: 80,
    sortDescFirst: true,
    sortingFn: nullsLast('playCount'),
    cell: ({ row }) => row.original.playCount ?? '—',
  },
  {
    id: 'added',
    accessorFn: (m) => m.plexAddedAt ?? m.arrAddedAt,
    header: 'Added',
    size: 120,
    sortingFn: (a, b) => {
      const x = a.original.plexAddedAt ?? a.original.arrAddedAt ?? '';
      const y = b.original.plexAddedAt ?? b.original.arrAddedAt ?? '';
      return x < y ? -1 : x > y ? 1 : 0;
    },
    cell: ({ row }) => {
      const v = row.original.plexAddedAt ?? row.original.arrAddedAt;
      return <span title={formatDateTime(v)}>{formatRelative(v)}</span>;
    },
  },
];

const gridTemplate = columns.map((c) => (c.size ? `${c.size}px` : 'minmax(0,1fr)')).join(' ');

export function MediaTable({ items }: { items: MediaItemDto[] }) {
  const [sorting, setSorting] = useState<SortingState>([{ id: 'title', desc: false }]);
  const data = useMemo(() => items, [items]);
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table is not compiler-safe; this component is not memoised by the compiler.
  const table = useReactTable({
    data,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (r) => String(r.id),
  });
  const rows = table.getRowModel().rows;

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });

  return (
    <div
      className="flex min-h-0 flex-1 flex-col rounded-lg border bg-card"
      role="table"
      aria-rowcount={rows.length}
    >
      <div role="rowgroup" className="border-b">
        {table.getHeaderGroups().map((hg) => (
          <div
            key={hg.id}
            role="row"
            className="grid items-center gap-3 px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted-foreground"
            style={{ gridTemplateColumns: gridTemplate }}
          >
            {hg.headers.map((h) => {
              const sorted = h.column.getIsSorted();
              return (
                <div
                  key={h.id}
                  role="columnheader"
                  aria-sort={sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : undefined}
                >
                  {h.column.getCanSort() ? (
                    <button
                      type="button"
                      onClick={h.column.getToggleSortingHandler()}
                      className="inline-flex items-center gap-1 hover:text-foreground"
                    >
                      {flexRender(h.column.columnDef.header, h.getContext())}
                      {sorted === 'asc' && <ArrowUp className="size-3" />}
                      {sorted === 'desc' && <ArrowDown className="size-3" />}
                    </button>
                  ) : (
                    flexRender(h.column.columnDef.header, h.getContext())
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div ref={scrollRef} role="rowgroup" className="min-h-0 flex-1 overflow-auto">
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {virtualizer.getVirtualItems().map((v) => {
            const row = rows[v.index]!;
            return (
              <div
                key={row.id}
                role="row"
                className={cn(
                  'absolute inset-x-0 grid items-center gap-3 border-b border-border/50 px-3 text-sm hover:bg-accent/40',
                )}
                style={{
                  height: v.size,
                  transform: `translateY(${v.start}px)`,
                  gridTemplateColumns: gridTemplate,
                }}
              >
                {row.getVisibleCells().map((cell) => (
                  <div key={cell.id} role="cell" className="min-w-0">
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
