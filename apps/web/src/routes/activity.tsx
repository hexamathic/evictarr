import { useMemo, useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import type { ActionLogAction, ActionLogDto } from '@evictarr/shared';
import { DataTable } from '@/components/data-table';
import { PageHeader } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { NativeSelect } from '@/components/ui/select';
import { useActivity } from '@/hooks/lists';
import { formatBytes, formatDateTime, formatRelative } from '@/lib/format';

export const Route = createFileRoute('/activity')({ component: ActivityPage });

const actionLabels: Record<ActionLogAction, string> = {
  delete: 'Deleted',
  delete_attempt: 'Delete sent, no result',
  dry_run_delete: 'Would delete (dry run)',
  whitelist: 'Whitelisted',
  unwhitelist: 'Whitelist removed',
  reset_timer: 'Timer reset',
  // Legacy: only 0.3.0-rc.1 wrote these (it removed the title's Seerr entry).
  seerr_clear: 'Cleared from Seerr',
  seerr_sync: 'Asked Seerr to check availability',
};

const columns: ColumnDef<ActionLogDto>[] = [
  {
    id: 'ts',
    accessorKey: 'ts',
    header: 'When',
    size: 140,
    cell: ({ row }) => (
      <span title={formatDateTime(row.original.ts)}>{formatRelative(row.original.ts)}</span>
    ),
  },
  {
    id: 'action',
    accessorKey: 'action',
    header: 'Action',
    size: 190,
    cell: ({ row }) => {
      const r = row.original;
      if (r.action === 'delete_attempt') {
        return (
          <Badge
            variant="warning"
            title="Evictarr stopped between sending the DELETE and recording the result. Check Sonarr/Radarr; the next sync shows whether it is gone."
          >
            {actionLabels[r.action]}
          </Badge>
        );
      }
      // The DELETE went out but timed out or failed without a clear refusal.
      if (r.action === 'delete' && !r.success && r.details?.outcomeUnknown === true) {
        return (
          <Badge
            variant="warning"
            title="The DELETE was sent but Sonarr/Radarr gave no clear answer, so it may have deleted the files. It counts against the deletion limits; the next sync shows whether it is gone."
          >
            Delete sent, result unknown
          </Badge>
        );
      }
      if (r.action === 'seerr_sync') {
        return r.success ? (
          <Badge
            variant="secondary"
            title="Seerr was asked to run its availability sync, so deleted titles show as deleted there. Seerr's data is not changed."
          >
            {actionLabels[r.action]}
          </Badge>
        ) : (
          <Badge
            variant="destructive"
            title="The deletes went through; Seerr's next scheduled availability sync will catch up"
          >
            Seerr availability check failed
          </Badge>
        );
      }
      // Legacy rows from 0.3.0-rc.1.
      if (r.action === 'seerr_clear') {
        return r.success ? (
          <Badge
            variant="secondary"
            title="Removed from Seerr after the delete, so it can be requested again"
          >
            Cleared from Seerr
          </Badge>
        ) : r.details?.skipped === true ? (
          <Badge variant="outline" title="Nothing was removed from Seerr">
            Seerr: skipped
          </Badge>
        ) : (
          <Badge variant="destructive" title="The delete itself went through">
            Seerr clear failed
          </Badge>
        );
      }
      const variant = !r.success
        ? 'destructive'
        : r.action === 'delete'
          ? 'warning'
          : r.action === 'dry_run_delete'
            ? 'info'
            : 'secondary';
      // Refused before anything was sent to Sonarr/Radarr (whitelisted, re-check, limits...).
      if (!r.success && r.details?.skipped === true) {
        return (
          <Badge variant="outline" title="Nothing was sent to Sonarr/Radarr">
            {r.action === 'dry_run_delete' ? 'Skipped (dry run)' : 'Skipped'}
          </Badge>
        );
      }
      return (
        <Badge variant={variant}>
          {actionLabels[r.action]}
          {!r.success && ' · failed'}
        </Badge>
      );
    },
  },
  {
    id: 'title',
    accessorKey: 'title',
    header: 'Title',
    size: 0,
    cell: ({ row }) => {
      const r = row.original;
      const d = r.details ?? {};
      const note =
        (d.error as string) ??
        (d.wouldRequest as string) ??
        (d.request as string) ??
        (d.reason as string) ??
        '';
      return (
        <div className="min-w-0">
          <div className="truncate font-medium">{r.title}</div>
          <div className="truncate text-xs text-muted-foreground" title={note}>
            {[r.listName && `list: ${r.listName}`, note].filter(Boolean).join(' · ')}
          </div>
        </div>
      );
    },
  },
  {
    id: 'size',
    accessorKey: 'sizeBytes',
    header: 'Size',
    size: 90,
    cell: ({ row }) => formatBytes(row.original.sizeBytes),
  },
  {
    id: 'actor',
    accessorKey: 'actor',
    header: 'By',
    size: 110,
    cell: ({ row }) => (
      <span className="text-muted-foreground">
        {row.original.actor === 'job:auto-delete' ? 'auto-delete' : row.original.actor}
      </span>
    ),
  },
];

function ActivityPage() {
  const { data = [], isLoading } = useActivity();
  const [action, setAction] = useState<ActionLogAction | ''>('');
  const filtered = useMemo(
    () => (action ? data.filter((r) => r.action === action) : data),
    [data, action],
  );
  return (
    <div className="flex h-full flex-col pb-6">
      <PageHeader
        title="Activity"
        description="Every delete, dry run and whitelist action. This log cannot be edited or cleared."
        actions={
          <NativeSelect
            aria-label="Action"
            value={action}
            onChange={(e) => setAction(e.target.value as ActionLogAction | '')}
          >
            <option value="">All actions</option>
            {Object.entries(actionLabels).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </NativeSelect>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col px-6">
        <DataTable
          data={filtered}
          columns={columns}
          getRowId={(r) => String(r.id)}
          initialSorting={[{ id: 'ts', desc: true }]}
          empty={isLoading ? 'Loading…' : 'Nothing has happened yet.'}
        />
      </div>
    </div>
  );
}
