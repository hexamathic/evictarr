import { z } from 'zod';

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
});
export type MediaItemDto = z.infer<typeof MediaItemDto>;

export const MediaQuery = z.object({
  type: MediaType.optional(),
  status: MatchStatus.optional(),
  q: z.string().optional(),
});
export type MediaQuery = z.infer<typeof MediaQuery>;
