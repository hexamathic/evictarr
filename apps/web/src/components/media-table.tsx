import type { MediaItemDto } from '@evictarr/shared';
import { DataTable } from '@/components/data-table';
import { addedColumn, linksColumn, mediaColumns, requestsColumn } from '@/components/media-columns';

const identity = (m: MediaItemDto) => m;
const columns = [...mediaColumns(identity), addedColumn(identity), linksColumn(identity)];
const withRequests = [
  ...mediaColumns(identity),
  addedColumn(identity),
  requestsColumn(identity),
  linksColumn(identity),
];

/** `requests`: show the Seerr "Requested by" column (when a Seerr service is configured). */
export function MediaTable({
  items,
  empty,
  requests = false,
}: {
  items: MediaItemDto[];
  empty?: React.ReactNode;
  requests?: boolean;
}) {
  return (
    <DataTable
      data={items}
      columns={requests ? withRequests : columns}
      getRowId={(r) => String(r.id)}
      initialSorting={[{ id: 'title', desc: false }]}
      empty={empty}
    />
  );
}
