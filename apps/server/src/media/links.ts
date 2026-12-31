import type { MediaLink, MediaWhitelistDto, ServiceDto } from '@evictarr/shared';
import type { mediaItem } from '../db/schema.js';

type Row = typeof mediaItem.$inferSelect;

/**
 * What links need to know about a service. Built from `ServiceDto`, so it can never hold an API
 * key or token, and its URLs are the ones the API already shows (without user names/passwords).
 */
export type LinkService = Pick<
  ServiceDto,
  'id' | 'type' | 'name' | 'url' | 'externalUrl' | 'enabled'
> & {
  /** Plex only: needed for Plex Web links. */
  machineId: string | null;
};

/** Built once per request and shared by every item turned into a DTO. */
export interface MediaDtoContext {
  services: Map<number, LinkService>;
  /** Unexpired whitelist entries by media item id (items without any are absent). */
  whitelists: Map<number, MediaWhitelistDto>;
}

/** Plex Web on plex.tv: works from anywhere, while the connection URL is often internal-only. */
export const PLEX_APP_URL = 'https://app.plex.tv/desktop';

const base = (s: LinkService) => (s.externalUrl ?? s.url).replace(/\/+$/, '');
const slugOf = (row: Row) => {
  const v = row.facts?.titleSlug;
  return typeof v === 'string' && v ? v : null;
};

/** The TMDB id Seerr knows the item by: the cache's, else the one its Seerr requests carry. */
const seerrTmdbId = (row: Row): number | null => {
  if (row.tmdbId !== null) return row.tmdbId;
  const id = (row.facts?.seerr as { tmdbId?: unknown } | undefined)?.tmdbId;
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null;
};

/**
 * Links out to the item in Sonarr/Radarr, Plex, Tautulli and Seerr. A service is skipped when it is
 * disabled or the item lacks the id its page needs (e.g. no Plex ratingKey for arr_only items, no
 * Sonarr slug for rows cached before slugs were stored, no TMDB id for Seerr).
 */
export function mediaLinks(row: Row, ctx: MediaDtoContext): MediaLink[] {
  const links: MediaLink[] = [];
  const add = (s: LinkService, url: string) => links.push({ service: s.type, label: s.name, url });

  const arr = row.arrServiceId !== null ? ctx.services.get(row.arrServiceId) : undefined;
  if (arr?.enabled) {
    const slug = slugOf(row);
    if (arr.type === 'sonarr' && slug) {
      add(arr, `${base(arr)}/series/${encodeURIComponent(slug)}`);
    } else if (arr.type === 'radarr') {
      // Radarr routes /movie/<tmdbId> too; its slug is usually the TMDB id anyway.
      const id = slug ?? (row.tmdbId !== null ? String(row.tmdbId) : null);
      if (id) add(arr, `${base(arr)}/movie/${encodeURIComponent(id)}`);
    }
  }

  if (row.plexRatingKey) {
    const key = encodeURIComponent(`/library/metadata/${row.plexRatingKey}`);
    for (const s of ctx.services.values()) {
      if (!s.enabled) continue;
      if (s.type === 'plex' && s.machineId) {
        const web = s.externalUrl ? `${base(s)}/web/index.html` : PLEX_APP_URL;
        add(s, `${web}#!/server/${encodeURIComponent(s.machineId)}/details?key=${key}`);
      } else if (s.type === 'tautulli') {
        // source=history: Tautulli falls back to its own history when Plex no longer has the key.
        add(
          s,
          `${base(s)}/info?rating_key=${encodeURIComponent(row.plexRatingKey)}&source=history`,
        );
      }
    }
  }

  const tmdbId = seerrTmdbId(row);
  if (tmdbId !== null) {
    for (const s of ctx.services.values()) {
      if (s.type !== 'seerr' || !s.enabled) continue;
      add(s, `${base(s)}/${row.type === 'movie' ? 'movie' : 'tv'}/${tmdbId}`);
    }
  }
  return links;
}
