import type { MediaItemDto } from '@evictarr/shared';
import { DataTable } from '@/components/data-table';
import { addedColumn, linksColumn, mediaColumns } from '@/components/media-columns';

const identity = (m: MediaItemDto) => m;
const columns = [...mediaColumns(identity), addedColumn(identity), linksColumn(identity)];

export function MediaTable({ items, empty }: { items: MediaItemDto[]; empty?: React.ReactNode }) {
  return (
    <DataTable
      data={items}
      columns={columns}
      getRowId={(r) => String(r.id)}
      initialSorting={[{ id: 'title', desc: false }]}
      empty={empty}
    />
  );
}
