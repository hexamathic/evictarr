import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type Row,
  type RowSelectionState,
  type SortingState,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { cn } from '@/lib/utils';

const ROW_HEIGHT = 60;

export interface DataTableProps<T> {
  data: T[];
  /** Column `size` in px; size 0 = flexible width. */
  columns: ColumnDef<T>[];
  getRowId: (row: T) => string;
  initialSorting?: SortingState;
  /** Enables a checkbox column. */
  selection?: { value: RowSelectionState; onChange: (v: RowSelectionState) => void };
  empty?: ReactNode;
}

/** Virtualised, sortable table: renders only visible rows, so lists of thousands stay fast. */
export function DataTable<T>({
  data,
  columns,
  getRowId,
  initialSorting = [],
  selection,
  empty,
}: DataTableProps<T>) {
  const [sorting, setSorting] = useState<SortingState>(initialSorting);
  // Shift-click range selection: the row whose checkbox was clicked last. Row order changes with
  // the sorting or the data, so the anchor is dropped then; also after "Select all" in the header
  // and whenever the selection is empty (e.g. cleared from a toolbar).
  const anchor = useRef<string | null>(null);
  useEffect(() => {
    anchor.current = null;
  }, [sorting, data]);
  /**
   * A row checkbox was clicked. With Shift and an anchor still in the table, every row from the
   * anchor to this one (in the table's current order, not the DOM's: rows are virtualised) gets
   * the clicked box's new state; otherwise just this row. The clicked row becomes the anchor.
   */
  const onRowCheck = (rowId: string, checked: boolean, shift: boolean) => {
    if (!selection) return;
    const rows = table.getRowModel().rows;
    const to = rows.findIndex((r) => r.id === rowId);
    const empty = !Object.values(selection.value).some(Boolean);
    const from =
      shift && anchor.current && !empty ? rows.findIndex((r) => r.id === anchor.current) : -1;
    anchor.current = rowId;
    const ids =
      from === -1 || to === -1
        ? [rowId]
        : rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((r) => r.id);
    const next = { ...selection.value };
    for (const id of ids) {
      if (checked) next[id] = true;
      else delete next[id];
    }
    selection.onChange(next);
  };
  const allColumns: ColumnDef<T>[] = selection
    ? [
        {
          id: '__select',
          size: 36,
          enableSorting: false,
          header: ({ table }) => (
            <Checkbox
              aria-label="Select all"
              checked={table.getIsAllRowsSelected()}
              indeterminate={table.getIsSomeRowsSelected()}
              onChange={(e) => {
                anchor.current = null;
                table.getToggleAllRowsSelectedHandler()(e);
              }}
            />
          ),
          cell: ({ row }) => (
            <Checkbox
              aria-label="Select row"
              checked={row.getIsSelected()}
              // Handled on click, which (unlike change) carries shiftKey; Space also fires click.
              onChange={() => {}}
              onClick={(e) => onRowCheck(row.id, e.currentTarget.checked, e.shiftKey)}
              // Keep Shift-click from selecting the page's text.
              onMouseDown={(e) => {
                if (e.shiftKey) e.preventDefault();
              }}
            />
          ),
        },
        ...columns,
      ]
    : columns;

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table is not compiler-safe; this component is not memoised by the compiler.
  const table = useReactTable({
    data,
    columns: allColumns,
    state: { sorting, ...(selection ? { rowSelection: selection.value } : {}) },
    onSortingChange: setSorting,
    enableRowSelection: !!selection,
    onRowSelectionChange: (updater) => {
      if (!selection) return;
      selection.onChange(typeof updater === 'function' ? updater(selection.value) : updater);
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId,
  });
  const rows = table.getRowModel().rows;
  const gridTemplate = allColumns.map((c) => (c.size ? `${c.size}px` : 'minmax(0,1fr)')).join(' ');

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
                      className="inline-flex items-center gap-1 uppercase hover:text-foreground"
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
        {rows.length === 0 && empty ? (
          <div className="p-10 text-center text-sm text-muted-foreground">{empty}</div>
        ) : (
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((v) => {
              const row = rows[v.index]!;
              return (
                <div
                  key={row.id}
                  role="row"
                  aria-selected={selection ? row.getIsSelected() : undefined}
                  className={cn(
                    'absolute inset-x-0 grid items-center gap-3 border-b border-border/50 px-3 text-sm hover:bg-accent/40',
                    row.getIsSelected() && 'bg-primary/10',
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
        )}
      </div>
    </div>
  );
}

function Checkbox({
  indeterminate,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { indeterminate?: boolean }) {
  return (
    <input
      type="checkbox"
      ref={(el) => {
        if (el) el.indeterminate = !!indeterminate && !props.checked;
      }}
      className="size-4 cursor-pointer accent-[var(--primary)]"
      {...props}
    />
  );
}

type SortValue = string | number;
type Get<T> = (row: T) => SortValue | null | undefined;
const compareValues = (x: SortValue, y: SortValue) => (x === y ? 0 : x < y ? -1 : 1);

/**
 * Sorting for a column where an empty value is the smallest one (never watched is older than the
 * oldest watch, no plays is like 0 plays): first ascending, last descending.
 */
export function sortNullAsSmallest<T>(get: Get<T>) {
  return {
    accessorFn: (row: T) => get(row) ?? null,
    sortingFn: (a: Row<T>, b: Row<T>) => {
      const x = get(a.original) ?? null;
      const y = get(b.original) ?? null;
      if (x === y) return 0;
      if (x === null) return -1;
      if (y === null) return 1;
      return compareValues(x, y);
    },
  } satisfies Partial<ColumnDef<T>>;
}

/**
 * Sorting for a column where an empty value means unknown or not applicable (no size, not
 * requested, no deletion date): always at the bottom, in both directions. The accessor turns
 * empty into `undefined` so TanStack's `sortUndefined: 'last'` handles it before the comparator,
 * which flips for descending.
 */
export function sortNullAtBottom<T>(get: Get<T>) {
  return {
    accessorFn: (row: T) => get(row) ?? undefined,
    sortUndefined: 'last' as const,
    sortingFn: (a: Row<T>, b: Row<T>) => compareValues(get(a.original)!, get(b.original)!),
  } satisfies Partial<ColumnDef<T>>;
}
