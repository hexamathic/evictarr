import { useCallback, useMemo, useState } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Search, ShieldCheck, ShieldOff, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  MatchStatus,
  MediaType,
  type ListItemActionResult,
  type MediaItemDto,
} from '@evictarr/shared';
import { DeleteDialog, WhitelistDialog } from '@/components/list-actions';
import type { MediaRowAction } from '@/components/media-columns';
import { MediaTable } from '@/components/media-table';
import { matchStatusInfo } from '@/components/match-badge';
import { PageHeader } from '@/components/page';
import { SyncButton } from '@/components/sync-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { useFacets } from '@/hooks/lists';
import { useMediaAction } from '@/hooks/media';
import { useFilteredSelection } from '@/hooks/use-filtered-selection';
import { useHasSeerr } from '@/hooks/services';
import {
  ANY_REQUEST,
  NOT_REQUESTED,
  requestedByMatches,
  requesterFilterValue,
  requesterOf,
} from '@/lib/requests';
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/format';

const WhitelistFilter = z.enum(['global', 'lists', 'none']);
type WhitelistFilter = z.infer<typeof WhitelistFilter>;

const whitelistMatches = (m: MediaItemDto, filter: WhitelistFilter | undefined) =>
  !filter ||
  (filter === 'global'
    ? !!m.whitelist?.global
    : filter === 'lists'
      ? !!m.whitelist && !m.whitelist.global
      : !m.whitelist);

const search = z.object({
  type: MediaType.optional().catch(undefined),
  status: MatchStatus.optional().catch(undefined),
  requestedBy: z.string().optional().catch(undefined),
  /** global: whitelisted on every list; lists: on some lists only; none: no whitelist at all. */
  whitelist: WhitelistFilter.optional().catch(undefined),
});

const LIBRARY = { kind: 'library' } as const;

export const Route = createFileRoute('/library')({
  validateSearch: search,
  component: LibraryPage,
});

function LibraryPage() {
  const { type, status, requestedBy, whitelist } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [q, setQ] = useState('');
  const hasSeerr = useHasSeerr();
  const { data: facets } = useFacets();
  const requesters = facets?.values['seerr.requestedBy'] ?? [];
  const selectedUser = requesterOf(requestedBy);

  const {
    data = [],
    isLoading,
    error,
  } = useQuery({
    queryKey: ['media'],
    queryFn: () => api.get<MediaItemDto[]>('/media'),
  });

  // Filter client-side: the whole cache is loaded once and filters are instant.
  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return data.filter(
      (m) =>
        (!type || m.type === type) &&
        (!status || m.matchStatus === status) &&
        (!hasSeerr || requestedByMatches(m, requestedBy)) &&
        whitelistMatches(m, whitelist) &&
        (!term || m.title.toLowerCase().includes(term)),
    );
  }, [data, type, status, requestedBy, whitelist, hasSeerr, q]);

  // Selection by media id. It is cleared whenever a filter changes, so rows hidden by the
  // filters can never be acted on; `selected` only ever holds visible rows anyway.
  const [selection, setSelection] = useFilteredSelection(
    JSON.stringify([q, type, status, requestedBy, whitelist, hasSeerr]),
  );
  const selected = useMemo(
    () => filtered.filter((m) => selection[String(m.id)]),
    [filtered, selection],
  );
  const selectedSize = selected.reduce((s, m) => s + (m.sizeBytes ?? 0), 0);

  // Dialogs act on the selection, or on one row from its actions menu.
  const [dialog, setDialog] = useState<{
    kind: 'delete' | 'whitelist';
    items: MediaItemDto[];
  } | null>(null);
  const action = useMediaAction();
  const { mutate } = action;
  const report = useCallback(
    (r: ListItemActionResult, verb: string) => {
      setSelection({});
      if (r.failed) toast.error(`${verb}: ${r.succeeded} done, ${r.failed} failed`);
      else toast.success(`${verb}: ${r.succeeded} item(s)`);
      for (const w of r.warnings ?? []) toast.warning(w);
    },
    [setSelection],
  );
  const unwhitelist = useCallback(
    (items: MediaItemDto[]) =>
      mutate(
        { action: 'unwhitelist', mediaItemIds: items.map((m) => m.id) },
        {
          onSuccess: (r) => report(r, 'Whitelist removed'),
          onError: (e) => toast.error(e.message),
        },
      ),
    [mutate, report],
  );
  const onRowAction = useCallback(
    (kind: MediaRowAction, item: MediaItemDto) => {
      if (kind === 'unwhitelist') unwhitelist([item]);
      else setDialog({ kind, items: [item] });
    },
    [unwhitelist, setDialog],
  );

  const totals = useMemo(() => {
    const size = filtered.reduce((s, m) => s + (m.sizeBytes ?? 0), 0);
    const unmatched = data.filter((m) => m.matchStatus === 'unmatched').length;
    const ambiguous = data.filter((m) => m.matchStatus === 'ambiguous').length;
    return { size, unmatched, ambiguous };
  }, [filtered, data]);

  return (
    <div className="flex h-full flex-col pb-6">
      <PageHeader
        title="Library"
        description={
          isLoading
            ? 'Loading…'
            : `${filtered.length.toLocaleString()} of ${data.length.toLocaleString()} items · ${formatBytes(totals.size)}`
        }
        actions={<SyncButton />}
      />
      <div className="flex flex-wrap items-center gap-2 px-6 pb-3">
        <div className="relative w-72">
          <Search className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search titles"
            className="pl-8"
            aria-label="Search titles"
          />
        </div>
        <NativeSelect
          aria-label="Type"
          value={type ?? ''}
          onChange={(e) =>
            void navigate({
              search: (s) => ({
                ...s,
                type: (e.target.value || undefined) as MediaType | undefined,
              }),
            })
          }
        >
          <option value="">All types</option>
          <option value="movie">Movies</option>
          <option value="series">Series</option>
        </NativeSelect>
        <NativeSelect
          aria-label="Match status"
          value={status ?? ''}
          onChange={(e) =>
            void navigate({
              search: (s) => ({
                ...s,
                status: (e.target.value || undefined) as MatchStatus | undefined,
              }),
            })
          }
        >
          <option value="">All match states</option>
          {MatchStatus.options.map((s) => (
            <option key={s} value={s}>
              {matchStatusInfo[s].label}
            </option>
          ))}
        </NativeSelect>
        {hasSeerr && (
          <NativeSelect
            aria-label="Requested by"
            value={requestedBy ?? ''}
            onChange={(e) =>
              void navigate({
                search: (s) => ({ ...s, requestedBy: e.target.value || undefined }),
              })
            }
          >
            <option value="">Any requester</option>
            <option value={ANY_REQUEST}>Requested</option>
            <option value={NOT_REQUESTED}>Not requested</option>
            {/* Keep a filter from the URL selectable even if that user has no requests now. */}
            {[...new Set([...requesters, ...(selectedUser !== null ? [selectedUser] : [])])].map(
              (u) => (
                <option key={u} value={requesterFilterValue(u)}>
                  Requested by {u}
                </option>
              ),
            )}
          </NativeSelect>
        )}
        <NativeSelect
          aria-label="Whitelist"
          value={whitelist ?? ''}
          onChange={(e) =>
            void navigate({
              search: (s) => ({
                ...s,
                whitelist: (e.target.value || undefined) as WhitelistFilter | undefined,
              }),
            })
          }
        >
          <option value="">Any whitelist state</option>
          <option value="global">Whitelisted on every list</option>
          <option value="lists">Whitelisted on some lists only</option>
          <option value="none">Not whitelisted</option>
        </NativeSelect>
        {(['unmatched', 'ambiguous'] as const)
          .filter((st) => totals[st] > 0 && status !== st)
          .map((st) => (
            <button
              key={st}
              type="button"
              className="text-xs text-warning hover:underline"
              title={matchStatusInfo[st].help}
              onClick={() => void navigate({ search: (s) => ({ ...s, status: st }) })}
            >
              {totals[st].toLocaleString()}{' '}
              {st === 'unmatched'
                ? "can't be deleted: not in Sonarr/Radarr"
                : "can't be deleted: ambiguous Sonarr/Radarr match"}
            </button>
          ))}
      </div>
      <div className="flex min-h-12 flex-wrap items-center gap-2 px-6 pb-3">
        {selected.length > 0 ? (
          <>
            <span className="text-sm">
              {selected.length} selected · {formatBytes(selectedSize)}
            </span>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => setDialog({ kind: 'delete', items: selected })}
            >
              <Trash2 /> Delete…
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setDialog({ kind: 'whitelist', items: selected })}
            >
              <ShieldCheck /> Whitelist…
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={action.isPending || !selected.some((m) => m.whitelist?.global)}
              title="Removes whitelist entries for every list; list-specific ones stay"
              onClick={() => unwhitelist(selected.filter((m) => m.whitelist?.global))}
            >
              <ShieldOff /> Remove from whitelist
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelection({})}>
              Clear
            </Button>
          </>
        ) : (
          <span className="text-sm text-muted-foreground">
            Select items to delete or whitelist them.
          </span>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-6">
        {error ? (
          <p className="text-destructive">{error.message}</p>
        ) : !isLoading && data.length === 0 ? (
          <div className="rounded-lg border border-dashed p-10 text-center text-muted-foreground">
            Nothing synced yet. Add your services under{' '}
            <Link to="/settings/services" className="text-primary hover:underline">
              Settings → Services
            </Link>{' '}
            and press <span className="text-foreground">Sync now</span>.
          </div>
        ) : (
          <MediaTable
            items={filtered}
            requests={hasSeerr}
            selection={{ value: selection, onChange: setSelection }}
            onAction={onRowAction}
          />
        )}
      </div>

      {dialog?.kind === 'delete' && (
        <DeleteDialog
          target={LIBRARY}
          items={dialog.items}
          open
          onOpenChange={(o) => !o && setDialog(null)}
          onDone={() => setSelection({})}
        />
      )}
      {dialog?.kind === 'whitelist' && (
        <WhitelistDialog
          target={LIBRARY}
          items={dialog.items}
          open
          onOpenChange={(o) => !o && setDialog(null)}
          onDone={(r) => report(r, 'Whitelisted')}
        />
      )}
    </div>
  );
}
