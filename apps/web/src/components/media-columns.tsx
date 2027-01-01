import type { ColumnDef } from '@tanstack/react-table';
import { MoreHorizontal, ShieldCheck, ShieldOff, Trash2 } from 'lucide-react';
import type { MediaItemDto, RatingSource } from '@evictarr/shared';
import { nullsLast } from '@/components/data-table';
import { MatchBadge } from '@/components/match-badge';
import { MediaLinks } from '@/components/media-links';
import { Poster } from '@/components/poster';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatBytes, formatDateTime, formatRelative } from '@/lib/format';

/**
 * Media columns for any row type that carries a MediaItemDto. `whitelistBadge`: show the item's
 * whitelist state in the title column (the Library; list pages have their own status column).
 */
export function mediaColumns<T>(
  get: (row: T) => MediaItemDto,
  { whitelistBadge = false }: { whitelistBadge?: boolean } = {},
): ColumnDef<T>[] {
  return [
    {
      id: 'poster',
      header: '',
      size: 44,
      enableSorting: false,
      cell: ({ row }) => <Poster item={get(row.original)} />,
    },
    {
      id: 'title',
      accessorFn: (r) => get(r).title,
      header: 'Title',
      size: 0,
      sortingFn: (a, b) => get(a.original).title.localeCompare(get(b.original).title),
      cell: ({ row }) => {
        const m = get(row.original);
        return (
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate font-medium" title={m.title}>
                {m.title}
              </span>
              {m.year && <span className="shrink-0 text-muted-foreground">({m.year})</span>}
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
              <span>{m.type === 'movie' ? 'Movie' : 'Series'}</span>
              {m.plexLibraryTitle && <span>· {m.plexLibraryTitle}</span>}
              {m.arrServiceName && <span>· {m.arrServiceName}</span>}
              <MatchBadge status={m.matchStatus} />
              {whitelistBadge && <WhitelistBadge item={m} />}
            </div>
          </div>
        );
      },
    },
    {
      id: 'size',
      accessorFn: (r) => get(r).sizeBytes,
      header: 'Size',
      size: 90,
      sortDescFirst: true,
      sortingFn: nullsLast((r: T) => get(r).sizeBytes),
      cell: ({ row }) => formatBytes(get(row.original).sizeBytes),
    },
    {
      id: 'lastWatched',
      accessorFn: (r) => get(r).lastWatchedAt,
      header: 'Last watched',
      size: 130,
      sortingFn: nullsLast((r: T) => get(r).lastWatchedAt),
      cell: ({ row }) => {
        const v = get(row.original).lastWatchedAt;
        return <span title={formatDateTime(v)}>{formatRelative(v)}</span>;
      },
    },
    {
      id: 'plays',
      accessorFn: (r) => get(r).playCount,
      header: 'Plays',
      size: 70,
      sortDescFirst: true,
      sortingFn: nullsLast((r: T) => get(r).playCount),
      cell: ({ row }) => get(row.original).playCount ?? '—',
    },
    {
      id: 'rating',
      // Undefined for unrated items so `sortUndefined` keeps them last in both directions
      // (`nullsLast` alone only does that ascending, and this column sorts descending first).
      accessorFn: (r) => get(r).rating ?? undefined,
      header: 'Rating',
      size: 60,
      sortDescFirst: true,
      sortUndefined: 'last',
      sortingFn: nullsLast((r: T) => get(r).rating),
      cell: ({ row }) => {
        const m = get(row.original);
        return (
          <span title={m.ratingSource ? `${RATING_SOURCE[m.ratingSource]} rating` : 'Rating'}>
            {m.rating === null ? '—' : m.rating.toFixed(1)}
          </span>
        );
      },
    },
  ];
}

const RATING_SOURCE: Record<RatingSource, string> = { imdb: 'IMDb', tmdb: 'TMDb', tvdb: 'TVDb' };

export function addedColumn<T>(get: (row: T) => MediaItemDto): ColumnDef<T> {
  const added = (m: MediaItemDto) => m.plexAddedAt ?? m.arrAddedAt;
  return {
    id: 'added',
    accessorFn: (r) => added(get(r)),
    header: 'Added',
    size: 120,
    sortingFn: nullsLast((r: T) => added(get(r))),
    cell: ({ row }) => {
      const v = added(get(row.original));
      return <span title={formatDateTime(v)}>{formatRelative(v)}</span>;
    },
  };
}

const latestRequest = (m: MediaItemDto) =>
  m.requests?.reduce<string | null>(
    (latest, r) => (latest === null || r.requestedAt > latest ? r.requestedAt : latest),
    null,
  ) ?? null;

/** "Requested by" (Seerr): the first requester and "+N", every request in the tooltip. */
export function requestsColumn<T>(get: (row: T) => MediaItemDto): ColumnDef<T> {
  return {
    id: 'requests',
    accessorFn: (r) => latestRequest(get(r)),
    header: 'Requested by',
    size: 140,
    // By the latest request, like the seerr.requestedAt rule field.
    sortingFn: nullsLast((r: T) => latestRequest(get(r))),
    cell: ({ row }) => {
      const requests = get(row.original).requests;
      if (requests === null) return <span className="text-muted-foreground">—</span>;
      if (requests.length === 0)
        return <span className="text-muted-foreground">Not requested</span>;
      const users = [...new Set(requests.map((r) => r.user))];
      const tooltip = requests
        .map((r) => `${r.user}${r.is4k ? ' (4K)' : ''}: ${formatDateTime(r.requestedAt)}`)
        .join('\n');
      return (
        <span className="block truncate" title={tooltip}>
          {users[0]}
          {users.length > 1 && <span className="text-muted-foreground"> +{users.length - 1}</span>}
        </span>
      );
    },
  };
}

/** Per-row "Open in…" menu (links out to the services). */
export function linksColumn<T>(get: (row: T) => MediaItemDto): ColumnDef<T> {
  return {
    id: 'links',
    header: '',
    size: 40,
    enableSorting: false,
    cell: ({ row }) => {
      const m = get(row.original);
      return <MediaLinks title={m.title} links={m.links} />;
    },
  };
}

/** "Whitelisted" (every list, expiry and reason in the tooltip) or "Whitelisted on N lists". */
export function WhitelistBadge({ item }: { item: MediaItemDto }) {
  const w = item.whitelist;
  if (!w) return null;
  if (w.global) {
    const tooltip = [
      'Whitelisted on every list',
      w.global.expiresAt ? `until ${formatDateTime(w.global.expiresAt)}` : null,
      w.global.reason,
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <Badge variant="success" title={tooltip}>
        <ShieldCheck /> Whitelisted
      </Badge>
    );
  }
  return (
    <Badge variant="outline" title="Whitelisted on some lists only">
      <ShieldCheck /> Whitelisted on {w.lists} list{w.lists === 1 ? '' : 's'}
    </Badge>
  );
}

export type MediaRowAction = 'delete' | 'whitelist' | 'unwhitelist';

/** Per-row actions menu (Library): delete, whitelist or lift a global whitelist. */
export function actionsColumn<T>(
  get: (row: T) => MediaItemDto,
  onAction: (action: MediaRowAction, item: MediaItemDto) => void,
): ColumnDef<T> {
  return {
    id: 'actions',
    header: '',
    size: 40,
    enableSorting: false,
    cell: ({ row }) => {
      const m = get(row.original);
      return (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 text-muted-foreground"
              aria-label={`Actions for ${m.title}`}
              title="Actions"
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onAction('delete', m)}>
              <Trash2 /> Delete…
            </DropdownMenuItem>
            {m.whitelist?.global ? (
              <DropdownMenuItem onSelect={() => onAction('unwhitelist', m)}>
                <ShieldOff /> Remove from whitelist
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onSelect={() => onAction('whitelist', m)}>
                <ShieldCheck /> Whitelist…
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      );
    },
  };
}
