import { useMemo } from 'react';
import type { RowSelectionState } from '@tanstack/react-table';
import type { MediaItemDto } from '@evictarr/shared';
import { DataTable } from '@/components/data-table';
import {
  actionsColumn,
  addedColumn,
  linksColumn,
  mediaColumns,
  requestsColumn,
  type MediaRowAction,
} from '@/components/media-columns';

const identity = (m: MediaItemDto) => m;

/**
 * `requests`: show the Seerr "Requested by" column (when a Seerr service is configured).
 * `selection`: row checkboxes, keyed by media id. `onAction`: a per-row actions menu.
 */
export function MediaTable({
  items,
  empty,
  requests = false,
  selection,
  onAction,
}: {
  items: MediaItemDto[];
  empty?: React.ReactNode;
  requests?: boolean;
  selection?: { value: RowSelectionState; onChange: (v: RowSelectionState) => void };
  onAction?: (action: MediaRowAction, item: MediaItemDto) => void;
}) {
  const columns = useMemo(
    () => [
      ...mediaColumns(identity, { whitelistBadge: true }),
      addedColumn(identity),
      ...(requests ? [requestsColumn(identity)] : []),
      ...(onAction ? [actionsColumn(identity, onAction)] : []),
      linksColumn(identity),
    ],
    [requests, onAction],
  );
  return (
    <DataTable
      data={items}
      columns={columns}
      getRowId={(r) => String(r.id)}
      initialSorting={[{ id: 'title', desc: false }]}
      selection={selection}
      empty={empty}
    />
  );
}
