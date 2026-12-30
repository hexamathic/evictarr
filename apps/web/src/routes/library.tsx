import { useMemo, useState } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { z } from 'zod';
import { MatchStatus, MediaType, type MediaItemDto } from '@evictarr/shared';
import { MediaTable } from '@/components/media-table';
import { matchStatusInfo } from '@/components/match-badge';
import { PageHeader } from '@/components/page';
import { SyncButton } from '@/components/sync-button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { useFacets } from '@/hooks/lists';
import { useHasSeerr } from '@/hooks/services';
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/format';

/** "Requested by" filter values besides a user name. */
const NOT_REQUESTED = ':none';
const ANY_REQUEST = ':any';

const search = z.object({
  type: MediaType.optional().catch(undefined),
  status: MatchStatus.optional().catch(undefined),
  requestedBy: z.string().optional().catch(undefined),
});

/** Whether an item passes the "Requested by" filter. Items without Seerr data never do. */
function requestedByMatches(m: MediaItemDto, filter: string | undefined): boolean {
  if (!filter) return true;
  if (m.requests === null) return false;
  if (filter === NOT_REQUESTED) return m.requests.length === 0;
  if (filter === ANY_REQUEST) return m.requests.length > 0;
  return m.requests.some((r) => r.user === filter);
}

export const Route = createFileRoute('/library')({
  validateSearch: search,
  component: LibraryPage,
});

function LibraryPage() {
  const { type, status, requestedBy } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [q, setQ] = useState('');
  const hasSeerr = useHasSeerr();
  const { data: facets } = useFacets();
  const requesters = facets?.values['seerr.requestedBy'] ?? [];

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
        (!term || m.title.toLowerCase().includes(term)),
    );
  }, [data, type, status, requestedBy, hasSeerr, q]);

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
            {[
              ...new Set([
                ...requesters,
                ...(requestedBy && !requestedBy.startsWith(':') ? [requestedBy] : []),
              ]),
            ].map((u) => (
              <option key={u} value={u}>
                Requested by {u}
              </option>
            ))}
          </NativeSelect>
        )}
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
          <MediaTable items={filtered} requests={hasSeerr} />
        )}
      </div>
    </div>
  );
}
