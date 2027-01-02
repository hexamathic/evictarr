import { useMemo, useState } from 'react';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef, RowSelectionState } from '@tanstack/react-table';
import {
  AlertTriangle,
  HelpCircle,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShieldOff,
  Timer,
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
import { DataTable, sortNullAtBottom } from '@/components/data-table';
import { ExplainView } from '@/components/explain-view';
import { DeleteDialog, WhitelistDialog } from '@/components/list-actions';
import { addedColumn, linksColumn, mediaColumns, requestsColumn } from '@/components/media-columns';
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
import { useJobs } from '@/hooks/jobs';
import { useHasSeerr } from '@/hooks/services';
import { useSettings } from '@/hooks/settings';
import { api } from '@/lib/api';
import { deletionNote, type AutoState, type DeletionNote } from '@/lib/deletion-note';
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
  const { data: jobs } = useJobs();
  const { data: settings } = useSettings();
  const hasSeerr = useHasSeerr();
  /** Auto-delete off: a review list, which shows when items joined rather than deletion dates. */
  const review = list ? !list.actionConfig.autoDelete : false;
  const autoJob = jobs?.find((j) => j.job === 'auto-delete');
  const maxGb = settings?.['deletion.maxGbPerRun'] ?? null;
  const autoState: AutoState =
    !list?.actionConfig.autoDelete || !list.enabled
      ? 'off'
      : autoJob?.note
        ? 'paused'
        : (settings?.['deletion.dryRun'] ?? true)
          ? 'dry'
          : 'live';
  const selectedSize = selected.reduce((s, i) => s + (i.media.sizeBytes ?? 0), 0);

  const columns = useMemo<ColumnDef<ListItemDto>[]>(
    () => [
      ...mediaColumns<ListItemDto>((r) => r.media),
      addedColumn<ListItemDto>((r) => r.media),
      ...(hasSeerr ? [requestsColumn<ListItemDto>((r) => r.media)] : []),
      status === 'active' && review
        ? {
            id: 'listAddedAt',
            accessorFn: (r) => r.addedAt,
            header: 'On list since',
            size: 140,
            cell: ({ row }) => (
              <span title={formatDateTime(row.original.addedAt)}>
                {formatRelative(row.original.addedAt)}
              </span>
            ),
          }
        : status === 'active'
          ? {
              id: 'deleteAt',
              // Items without a deletion date at the bottom.
              ...sortNullAtBottom((r: ListItemDto) => r.deleteAt),
              header: 'Deletion date',
              size: 190,
              sortDescFirst: false,
              // Rendered per cell (like the other columns), so the countdown is current on every render.
              cell: ({ row }) => (
                <DeletionCell
                  deleteAt={row.original.deleteAt}
                  note={deletionNote(row.original, autoState, maxGb, Date.now())}
                />
              ),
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
                        title={
                          [
                            ex.viaList &&
                              `Whitelisted on "${ex.viaList.name}", which this list's rules use`,
                            ex.reason,
                          ]
                            .filter(Boolean)
                            .join(' · ') || undefined
                        }
                      >
                        {ex.global
                          ? 'all lists'
                          : ex.viaList
                            ? `Whitelisted on ${ex.viaList.name}`
                            : 'this list'}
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
      linksColumn<ListItemDto>((r) => r.media),
    ],
    [status, review, autoState, maxGb, hasSeerr],
  );

  const report = (r: ListItemActionResult, verb: string) => {
    setSelection({});
    if (r.failed) toast.error(`${verb}: ${r.succeeded} done, ${r.failed} failed`);
    else toast.success(`${verb}: ${r.succeeded} item(s)`);
    for (const w of r.warnings ?? []) toast.warning(w);
    // E.g. still whitelisted on a list this one's rules use (decision 69).
    const notes = r.results.filter((x) => x.ok && x.message.includes('still whitelisted'));
    for (const x of notes.slice(0, 3)) toast.warning(`${x.title}: ${x.message}`);
    if (notes.length > 3) toast.warning(`${notes.length - 3} more stay whitelisted the same way`);
  };

  if (error) return <p className="p-6 text-destructive">{error.message}</p>;
  if (!list) return null;

  return (
    <div className="flex h-full flex-col pb-6">
      <PageHeader
        title={list.name}
        description={
          <>
            {list.stats.active.toLocaleString()} items · {formatBytes(list.stats.activeSizeBytes)} ·{' '}
            {review
              ? 'review list'
              : `deleted automatically ${list.actionConfig.deleteAfterDays} days after joining`}
            {list.lastEvaluatedAt && ` · evaluated ${formatRelative(list.lastEvaluatedAt)}`}
            {list.schedule ? ` · on schedule ${list.schedule}` : ' · after every sync'}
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
                removeList.mutate(id, {
                  onSuccess: () => void navigate({ to: '/lists' }),
                  // E.g. 409: other lists use this one in their rules.
                  onError: (err) => toast.error(err.message),
                });
              }}
            >
              <Trash2 /> Delete list
            </Button>
          </>
        }
      />

      <AutoDeleteBanner
        state={autoState}
        enabled={list.enabled}
        autoDelete={list.actionConfig.autoDelete}
        nextRunAt={autoJob?.nextRunAt ?? null}
        note={autoJob?.note ?? null}
        nextDeleteAt={list.stats.nextDeleteAt}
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
                {!review && (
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
                )}
              </>
            )}
            {status === 'whitelisted' && (
              <Button
                size="sm"
                variant="secondary"
                disabled={action.isPending}
                title="Removes this list's whitelist entries and any global ones (entries on lists this one's rules use stay)"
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
                ? review
                  ? 'Select items to delete or whitelist.'
                  : 'Select items to delete, whitelist or reset their timer.'
                : `${items.length} item(s)`}
          </span>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col px-6">
        <DataTable
          // Sorting starts from initialSorting on mount, so remount when the tab or the list's kind
          // changes (each has its own columns and default sort).
          key={`${status}:${review ? 'review' : 'auto'}`}
          data={items}
          columns={columns}
          getRowId={(r) => String(r.id)}
          initialSorting={
            status !== 'active'
              ? [{ id: 'title', desc: false }]
              : [{ id: review ? 'listAddedAt' : 'deleteAt', desc: false }]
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
          target={{ kind: 'list', list }}
          items={selected.map((i) => i.media)}
          open
          onOpenChange={(o) => !o && setDialog(null)}
          onDone={() => setSelection({})}
        />
      )}
      {dialog === 'whitelist' && (
        <WhitelistDialog
          target={{ kind: 'list', list }}
          items={selected.map((i) => i.media)}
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

/** An auto-delete list's "Deletion date" cell; the note is about this item only (decision 67). */
function DeletionCell({ deleteAt, note }: { deleteAt: string | null; note: DeletionNote | null }) {
  if (!deleteAt || !note) return <span>—</span>;
  const date = formatDateTime(deleteAt);
  return (
    <span
      title={
        note.reason
          ? `${date} · ${note.reason}`
          : `${date}${note.automatic ? ' · deleted automatically' : ''}`
      }
      className={cn('flex items-center gap-1.5', note.overdue && 'text-warning')}
    >
      {note.automatic && <Timer className="size-3.5 shrink-0" aria-label="Automatic" />}
      {note.when}
      {note.note && (
        <span className={cn('text-xs', note.warning ? 'text-warning' : 'text-muted-foreground')}>
          · {note.note}
        </span>
      )}
    </span>
  );
}

function AutoDeleteBanner({
  state,
  enabled,
  autoDelete,
  nextRunAt,
  note,
  nextDeleteAt,
}: {
  state: AutoState;
  enabled: boolean;
  autoDelete: boolean;
  nextRunAt: string | null;
  note: string | null;
  nextDeleteAt: string | null;
}) {
  if (!autoDelete) return null;
  const base = 'mx-6 mb-3 flex items-start gap-2 rounded-md border px-3 py-2 text-sm';
  if (!enabled) {
    return (
      <div className={cn(base, 'text-muted-foreground')} role="status">
        <Timer className="mt-0.5 size-4 shrink-0" /> Auto-delete is on, but the list is disabled, so
        nothing is deleted.
      </div>
    );
  }
  const next = nextDeleteAt ? ` The next item is due ${formatRelative(nextDeleteAt)}.` : '';
  const check = nextRunAt ? ` Next check ${formatRelative(nextRunAt)}.` : '';
  if (state === 'paused') {
    return (
      <div className={cn(base, 'border-warning/50 text-warning')} role="status">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        <span>Automatic deletion is paused: {note}</span>
      </div>
    );
  }
  return (
    <div
      className={cn(base, state === 'live' ? 'border-destructive/50' : 'border-success/40')}
      role="status"
    >
      <Timer className="mt-0.5 size-4 shrink-0" />
      <span>
        {state === 'dry' ? (
          <>
            Auto-delete is on, in <span className="text-success">dry run</span>: when an item's date
            passes, Evictarr records in Activity what it would delete and deletes nothing.
          </>
        ) : (
          <>
            Auto-delete is on: when an item's date passes it is{' '}
            <span className="text-destructive">deleted through Sonarr/Radarr</span>, after a fresh
            check with Tautulli and Plex.
          </>
        )}
        {next}
        {check}
      </span>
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
