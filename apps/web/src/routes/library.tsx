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
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/format';

const search = z.object({
  type: MediaType.optional().catch(undefined),
  status: MatchStatus.optional().catch(undefined),
});

export const Route = createFileRoute('/library')({
  validateSearch: search,
  component: LibraryPage,
});

function LibraryPage() {
  const { type, status } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [q, setQ] = useState('');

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
        (!term || m.title.toLowerCase().includes(term)),
    );
  }, [data, type, status, q]);

  const totals = useMemo(() => {
    const size = filtered.reduce((s, m) => s + (m.sizeBytes ?? 0), 0);
    const problems = data.filter(
      (m) => m.matchStatus === 'unmatched' || m.matchStatus === 'ambiguous',
    ).length;
    return { size, problems };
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
        {totals.problems > 0 && status !== 'unmatched' && (
          <button
            type="button"
            className="text-xs text-warning hover:underline"
            onClick={() => void navigate({ search: (s) => ({ ...s, status: 'unmatched' }) })}
          >
            {totals.problems} item(s) can't be deleted because they aren't matched to Sonarr/Radarr
          </button>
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
          <MediaTable items={filtered} />
        )}
      </div>
    </div>
  );
}
