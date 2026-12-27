import { useMemo, useState } from 'react';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef, RowSelectionState } from '@tanstack/react-table';
import {
  HelpCircle,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  ListItemStatus,
  type Explanation,
  type ListItemActionResult,
  type ListItemDto,
} from '@evictarr/shared';
import { DataTable, nullsLast } from '@/components/data-table';
import { ExplainView } from '@/components/explain-view';
import { DeleteDialog, WhitelistDialog } from '@/components/list-actions';
import { mediaColumns } from '@/components/media-columns';
import { PageHeader } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  useDeleteList,
  useEvaluateList,
  useList,
  useListAction,
  useListItems,
} from '@/hooks/lists';
import { api } from '@/lib/api';
import { formatBytes, formatDateTime, formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';

export const Route = createFileRoute('/lists/$listId/')({
  validateSearch: z.object({ status: ListItemStatus.optional().catch(undefined) }),
  component: ListDetailPage,
});

const tabs: { status: ListItemStatus; label: string }[] = [
  { status: 'active', label: 'On the list' },
  { status: 'whitelisted', label: 'Whitelisted' },
  { status: 'removed', label: 'Dropped off' },
  { status: 'deleted', label: 'Deleted' },
];

const statusBadge: Record<ListItemStatus, 'default' | 'success' | 'outline' | 'destructive'> = {
  active: 'default',
  whitelisted: 'success',
  removed: 'outline',
  deleted: 'destructive',
};

function ListDetailPage() {
  const { listId } = Route.useParams();
  const id = Number(listId);
  const { status = 'active' } = Route.useSearch();
  const navigate = useNavigate();
  const { data: list, error } = useList(id);
  const { data: items = [], isLoading } = useListItems(id, status);
  const evaluate = useEvaluateList(id);
  const action = useListAction(id);
  const removeList = useDeleteList();

  const [selection, setSelection] = useState<RowSelectionState>({});
  const [dialog, setDialog] = useState<'delete' | 'whitelist' | null>(null);
  const [explainFor, setExplainFor] = useState<ListItemDto | null>(null);
  const selected = useMemo(() => items.filter((i) => selection[String(i.id)]), [items, selection]);
  const selectedSize = selected.reduce((s, i) => s + (i.media.sizeBytes ?? 0), 0);

  const columns = useMemo<ColumnDef<ListItemDto>[]>(
    () => [
      ...mediaColumns<ListItemDto>((r) => r.media),
      status === 'active'
        ? {
            id: 'deleteAt',
            accessorFn: (r) => r.deleteAt,
            header: 'Deletion date',
            size: 130,
            sortingFn: nullsLast((r: ListItemDto) => r.deleteAt),
            cell: ({ row }) => {
              const d = row.original.deleteAt;
              const overdue = d !== null && Date.parse(d) <= Date.now();
              return (
                <span title={formatDateTime(d)} className={cn(overdue && 'text-warning')}>
                  {d ? (overdue ? 'due now' : formatRelative(d)) : '—'}
                </span>
              );
            },
          }
        : {
            id: 'status',
            accessorFn: (r) => r.status,
            header: 'Status',
            size: 130,
            cell: ({ row }) => {
              const ex = row.original.exclusion;
              return (
                <div className="grid gap-0.5">
                  <Badge variant={statusBadge[row.original.status]} className="w-fit">
                    {row.original.status}
                  </Badge>
                  {ex && (
                    <span
                      className="truncate text-xs text-muted-foreground"
                      title={ex.reason ?? undefined}
                    >
                      {ex.global ? 'all lists' : 'this list'}
                      {ex.expiresAt ? ` · until ${ex.expiresAt.slice(0, 10)}` : ''}
                    </span>
                  )}
                </div>
              );
            },
          },
      {
        id: 'explain',
        header: '',
        size: 40,
        enableSorting: false,
        cell: ({ row }) => (
          <Button
            variant="ghost"
            size="icon"
            className="size-8 text-muted-foreground"
            aria-label="Why is this on the list?"
            title="Why is this on the list?"
            onClick={() => setExplainFor(row.original)}
          >
            <HelpCircle />
          </Button>
        ),
      },
    ],
    [status],
  );

  const report = (r: ListItemActionResult, verb: string) => {
    setSelection({});
    if (r.failed) toast.error(`${verb}: ${r.succeeded} done, ${r.failed} failed`);
    else toast.success(`${verb}: ${r.succeeded} item(s)`);
  };

  if (error) return <p className="p-6 text-destructive">{error.message}</p>;
  if (!list) return null;

  return (
    <div className="flex h-full flex-col pb-6">
      <PageHeader
        title={list.name}
        description={
          <>
            {list.stats.active.toLocaleString()} items · {formatBytes(list.stats.activeSizeBytes)} ·
            deleted {list.actionConfig.deleteAfterDays} days after joining
            {list.lastEvaluatedAt && ` · evaluated ${formatRelative(list.lastEvaluatedAt)}`}
          </>
        }
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={evaluate.isPending}
              onClick={() =>
                evaluate.mutate(undefined, {
                  onSuccess: (r) =>
                    toast.success(
                      `${r.matched} match · ${r.added} added · ${r.removed} dropped off`,
                    ),
                  onError: (e) => toast.error(e.message),
                })
              }
            >
              {evaluate.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />} Evaluate
              now
            </Button>
            <Button variant="secondary" size="sm" asChild>
              <Link to="/lists/$listId/edit" params={{ listId }}>
                <Pencil /> Edit
              </Link>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive"
              onClick={() => {
                if (!confirm(`Delete the list "${list.name}"? Media is not affected.`)) return;
                removeList.mutate(id, { onSuccess: () => void navigate({ to: '/lists' }) });
              }}
            >
              <Trash2 /> Delete list
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-1 px-6 pb-3">
        {tabs.map((t) => (
          <button
            key={t.status}
            type="button"
            onClick={() => {
              setSelection({});
              void navigate({
                to: '/lists/$listId',
                params: { listId },
                search: { status: t.status },
              });
            }}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm',
              status === t.status
                ? 'bg-accent text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t.label}
            {t.status === 'active' && (
              <span className="ml-1.5 text-xs text-muted-foreground">{list.stats.active}</span>
            )}
            {t.status === 'whitelisted' && list.stats.whitelisted > 0 && (
              <span className="ml-1.5 text-xs text-muted-foreground">{list.stats.whitelisted}</span>
            )}
          </button>
        ))}
      </div>

      <div className="flex min-h-12 flex-wrap items-center gap-2 px-6 pb-3">
        {selected.length > 0 ? (
          <>
            <span className="text-sm">
              {selected.length} selected · {formatBytes(selectedSize)}
            </span>
            {status === 'active' && (
              <>
                <Button size="sm" variant="destructive" onClick={() => setDialog('delete')}>
                  <Trash2 /> Delete…
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setDialog('whitelist')}>
                  <ShieldCheck /> Whitelist…
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={action.isPending}
                  onClick={() =>
                    action.mutate(
                      { action: 'resetTimer', mediaItemIds: selected.map((i) => i.media.id) },
                      { onSuccess: (r) => report(r, 'Timer reset') },
                    )
                  }
                >
                  <RotateCcw /> Reset timer
                </Button>
              </>
            )}
            {status === 'whitelisted' && (
              <Button
                size="sm"
                variant="secondary"
                disabled={action.isPending}
                title="Removes this list's whitelist entries and any global ones"
                onClick={() =>
                  action.mutate(
                    { action: 'unwhitelist', mediaItemIds: selected.map((i) => i.media.id) },
                    { onSuccess: (r) => report(r, 'Whitelist removed') },
                  )
                }
              >
                <ShieldOff /> Remove from whitelist
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setSelection({})}>
              Clear
            </Button>
          </>
        ) : (
          <span className="text-sm text-muted-foreground">
            {isLoading
              ? 'Loading…'
              : status === 'active'
                ? 'Select items to delete, whitelist or reset their timer.'
                : `${items.length} item(s)`}
          </span>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col px-6">
        <DataTable
          data={items}
          columns={columns}
          getRowId={(r) => String(r.id)}
          initialSorting={
            status === 'active' ? [{ id: 'deleteAt', desc: false }] : [{ id: 'title', desc: false }]
          }
          selection={
            status === 'active' || status === 'whitelisted'
              ? { value: selection, onChange: setSelection }
              : undefined
          }
          empty={status === 'active' ? 'Nothing on this list right now.' : 'None.'}
        />
      </div>

      {dialog === 'delete' && (
        <DeleteDialog
          list={list}
          items={selected}
          open
          onOpenChange={(o) => !o && setDialog(null)}
          onDone={() => setSelection({})}
        />
      )}
      {dialog === 'whitelist' && (
        <WhitelistDialog
          list={list}
          items={selected}
          open
          onOpenChange={(o) => !o && setDialog(null)}
          onDone={(r) => report(r, 'Whitelisted')}
        />
      )}
      {explainFor && (
        <ExplainDialog listId={id} item={explainFor} onClose={() => setExplainFor(null)} />
      )}
    </div>
  );
}

function ExplainDialog({
  listId,
  item,
  onClose,
}: {
  listId: number;
  item: ListItemDto;
  onClose: () => void;
}) {
  const { data, error } = useQuery({
    queryKey: ['lists', listId, 'explain', item.media.id],
    queryFn: () => api.get<Explanation>(`/lists/${listId}/items/${item.media.id}/explain`),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {item.media.title} {data && (data.result ? 'matches' : 'no longer matches')}
          </DialogTitle>
        </DialogHeader>
        {error && <p className="text-destructive">{error.message}</p>}
        {data && <ExplainView explanation={data} />}
      </DialogContent>
    </Dialog>
  );
}
