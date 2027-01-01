import type { MediaItemDto, RatingSource, RuleSubject } from '@evictarr/shared';
import type { mediaItem } from '../db/schema.js';
import { mediaLinks, type MediaDtoContext } from './links.js';

type Row = typeof mediaItem.$inferSelect;

const maxIso = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const ratingSource = (v: unknown): RatingSource | null =>
  v === 'imdb' || v === 'tmdb' || v === 'tvdb' ? v : null;

/** A cached Seerr request (see `SeerrRequestFact` in sync/match.ts), read defensively. */
export interface CachedSeerrRequest {
  user: string;
  requestedAt: string;
  is4k: boolean;
}

/**
 * The requests in `facts.seerr`, oldest first, or null when the item has no Seerr data (Seerr
 * was not configured at the last sync).
 */
export function seerrRequestsOf(
  facts: Record<string, unknown> | null,
): CachedSeerrRequest[] | null {
  const seerr = facts?.seerr;
  if (!seerr || typeof seerr !== 'object') return null;
  const requests = (seerr as { requests?: unknown }).requests;
  if (!Array.isArray(requests)) return null;
  return requests.flatMap((r: unknown) => {
    const q = (r ?? {}) as Record<string, unknown>;
    const user = str(q.user);
    const requestedAt = str(q.requestedAt);
    return user && requestedAt ? [{ user, requestedAt, is4k: q.is4k === true }] : [];
  });
}

/** Flatten a cached media_item into what the rule engine evaluates. */
export function toRuleSubject(row: Row): RuleSubject {
  const f = row.facts ?? {};
  const requests = seerrRequestsOf(f);
  return {
    type: row.type,
    title: row.title,
    year: row.year,
    matchStatus: row.matchStatus,
    library: row.plexLibraryTitle,
    plexAddedAt: row.plexAddedAt,
    plexLastViewedAt: row.plexLastViewedAt,
    plexViewCount: row.plexViewCount,
    tautulliLastPlayed: row.tautulliLastPlayed,
    tautulliPlayCount: row.tautulliPlayCount,
    lastWatchedAt: maxIso(row.tautulliLastPlayed, row.plexLastViewedAt),
    playCount: maxCount(row.tautulliPlayCount, row.plexViewCount),
    arrAddedAt: row.arrAddedAt,
    sizeBytes: row.sizeBytes,
    releaseDate: row.releaseDate,
    arrInstance: str(f.arrInstance),
    tags: strings(f.tags),
    genres: strings(f.genres),
    qualityProfile: str(f.qualityProfile),
    monitored: bool(f.monitored),
    status: str(f.status),
    rating: num(f.rating),
    seerrRequested: requests ? requests.length > 0 : null,
    seerrRequestedBy: requests ? [...new Set(requests.map((r) => r.user))] : null,
    seerrRequestedAt: requests
      ? requests.reduce<string | null>((latest, r) => maxIso(latest, r.requestedAt), null)
      : null,
    seerrRequestCount: requests ? requests.length : null,
    plexSectionId: row.plexSectionId,
    arrServiceId: row.arrServiceId,
  };
}

/**
 * The higher of the two play counts. Tautulli only knows plays since it was installed, so its 0
 * must not hide Plex's count (that would make watched titles look unwatched).
 */
export function maxCount(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/** `ctx` comes from `mediaDtoContext(db)`, built once per request. */
export function toMediaDto(row: Row, ctx: MediaDtoContext): MediaItemDto {
  const rating = num(row.facts?.rating);
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    year: row.year,
    tmdbId: row.tmdbId,
    tvdbId: row.tvdbId,
    imdbId: row.imdbId,
    plexRatingKey: row.plexRatingKey,
    plexLibraryTitle: row.plexLibraryTitle,
    hasPoster: !!row.plexThumb,
    plexAddedAt: row.plexAddedAt,
    plexLastViewedAt: row.plexLastViewedAt,
    plexViewCount: row.plexViewCount,
    tautulliLastPlayed: row.tautulliLastPlayed,
    tautulliPlayCount: row.tautulliPlayCount,
    lastWatchedAt: maxIso(row.tautulliLastPlayed, row.plexLastViewedAt),
    playCount: maxCount(row.tautulliPlayCount, row.plexViewCount),
    arrServiceId: row.arrServiceId,
    arrServiceName:
      row.arrServiceId !== null ? (ctx.services.get(row.arrServiceId)?.name ?? null) : null,
    arrId: row.arrId,
    sizeBytes: row.sizeBytes,
    arrAddedAt: row.arrAddedAt,
    matchStatus: row.matchStatus,
    lastSyncedAt: row.lastSyncedAt,
    rating,
    // No source without a usable rating, so the UI never labels a missing one.
    ratingSource: rating !== null ? ratingSource(row.facts?.ratingSource) : null,
    requests: seerrRequestsOf(row.facts),
    links: mediaLinks(row, ctx),
    whitelist: ctx.whitelists.get(row.id) ?? null,
  };
}

/** Only items matched to exactly one Sonarr/Radarr item can be deleted. */
export const isDeletable = (row: Pick<Row, 'matchStatus' | 'arrServiceId' | 'arrId'>) =>
  (row.matchStatus === 'matched' || row.matchStatus === 'arr_only') &&
  row.arrServiceId !== null &&
  row.arrId !== null;
