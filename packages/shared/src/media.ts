import { z } from 'zod';
import { ServiceType } from './services.js';

export const MediaType = z.enum(['movie', 'series']);
export type MediaType = z.infer<typeof MediaType>;

/**
 * - matched: in Plex and matched to exactly one arr item
 * - unmatched: in Plex, no arr item found (cannot be deleted)
 * - ambiguous: in Plex, several arr instances hold it and the path could not decide
 * - arr_only: in Sonarr/Radarr with files, but not found in Plex
 */
export const MatchStatus = z.enum(['matched', 'unmatched', 'ambiguous', 'arr_only']);
export type MatchStatus = z.infer<typeof MatchStatus>;

/** A link out to the item in one of the services (opened in the browser, never fetched). */
export const MediaLink = z.object({
  service: ServiceType,
  /** The service's name, e.g. "Radarr 4K". */
  label: z.string(),
  url: z.string(),
});
export type MediaLink = z.infer<typeof MediaLink>;

/** A Seerr request for the item. */
export const MediaRequestDto = z.object({
  /** The requester's name in Seerr. */
  user: z.string(),
  requestedAt: z.string(),
  is4k: z.boolean(),
});
export type MediaRequestDto = z.infer<typeof MediaRequestDto>;

export const MediaWhitelistDto = z.object({
  global: z.object({ reason: z.string().nullable(), expiresAt: z.string().nullable() }).nullable(),
  lists: z.number().int(),
});
export type MediaWhitelistDto = z.infer<typeof MediaWhitelistDto>;

/** Where `MediaItemDto.rating` comes from: Radarr's IMDb or TMDb rating, Sonarr's (TVDb). */
export const RatingSource = z.enum(['imdb', 'tmdb', 'tvdb']);
export type RatingSource = z.infer<typeof RatingSource>;

export const MediaItemDto = z.object({
  id: z.number().int(),
  type: MediaType,
  title: z.string(),
  year: z.number().int().nullable(),
  tmdbId: z.number().int().nullable(),
  tvdbId: z.number().int().nullable(),
  imdbId: z.string().nullable(),
  plexRatingKey: z.string().nullable(),
  plexLibraryTitle: z.string().nullable(),
  hasPoster: z.boolean(),
  plexAddedAt: z.string().nullable(),
  plexLastViewedAt: z.string().nullable(),
  plexViewCount: z.number().int().nullable(),
  tautulliLastPlayed: z.string().nullable(),
  tautulliPlayCount: z.number().int().nullable(),
  /** Most recent of Tautulli last played and Plex last viewed. */
  lastWatchedAt: z.string().nullable(),
  /** Tautulli play count when known, otherwise the Plex view count. */
  playCount: z.number().int().nullable(),
  arrServiceId: z.number().int().nullable(),
  arrServiceName: z.string().nullable(),
  arrId: z.number().int().nullable(),
  sizeBytes: z.number().nullable(),
  arrAddedAt: z.string().nullable(),
  matchStatus: MatchStatus,
  lastSyncedAt: z.string(),
  /** The Sonarr/Radarr rating (the `arr.rating` rule field), null when it has none. */
  rating: z.number().nullable(),
  /** Where `rating` comes from; null without a rating, or for rows synced before it was stored. */
  ratingSource: RatingSource.nullable(),
  /**
   * Seerr requests, oldest first (declined and failed ones left out); empty if never requested,
   * null when the last sync had no Seerr.
   */
  requests: z.array(MediaRequestDto).nullable(),
  /** Sonarr/Radarr, Plex, Tautulli and Seerr pages for the item, for the services that know it. */
  links: z.array(MediaLink),
  /**
   * Unexpired whitelist entries: the global one (every list), if any, and the number of
   * list-specific ones. Null when the item has neither.
   */
  whitelist: MediaWhitelistDto.nullable(),
});
export type MediaItemDto = z.infer<typeof MediaItemDto>;

export const MediaQuery = z.object({
  type: MediaType.optional(),
  status: MatchStatus.optional(),
  q: z.string().optional(),
});
export type MediaQuery = z.infer<typeof MediaQuery>;

/** Media item ids for a bulk action. */
export const MediaItemIds = z.array(z.number().int()).min(1).max(5000);

/**
 * An action on items from the Library, not tied to a list. A delete has no list, so only global
 * whitelists block it; whitelisting is always global; unwhitelisting lifts global entries only.
 */
export const MediaItemAction = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('delete'),
    mediaItemIds: MediaItemIds,
    addImportExclusion: z.boolean(),
    /** The dry run state the user saw when confirming (409 if it has changed since). */
    expectDryRun: z.boolean(),
  }),
  // Strict: a `scope` (or any other key) is refused, never quietly turned into a global whitelist.
  z
    .object({
      action: z.literal('whitelist'),
      mediaItemIds: MediaItemIds,
      expiresAt: z.string().datetime().nullable().optional(),
      reason: z.string().trim().max(500).optional(),
    })
    .strict(),
  z.object({ action: z.literal('unwhitelist'), mediaItemIds: MediaItemIds }),
]);
export type MediaItemAction = z.infer<typeof MediaItemAction>;
