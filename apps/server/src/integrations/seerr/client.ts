import { z } from 'zod';
import type { ServiceConnection } from '../arr/client.js';
import { HttpClient } from '../http.js';

/**
 * Overseerr, Jellyseerr and Seerr share this `/api/v1` API (checked against seerr-team/seerr's
 * `seerr-api.yml` and its entities). Evictarr reads requests and, after a real delete, removes a
 * title's media entry. It never calls `/settings/*` (those answers include the Sonarr/Radarr API
 * keys) or `/media/:id/file` (which deletes files through Sonarr/Radarr).
 */

/** `GET /status`. Public: it answers without a key, so it cannot check one. */
export const SeerrStatus = z.looseObject({ version: z.string() });

/** Request status: 1 pending, 2 approved, 3 declined, 4 failed, 5 completed. */
export const SEERR_REQUEST_DECLINED = 3;
export const SEERR_REQUEST_FAILED = 4;

const nullableNumber = z.number().nullable().optional();
const nullableString = z.string().nullable().optional();

export const SeerrMedia = z.looseObject({
  id: z.number(),
  mediaType: z.enum(['movie', 'tv']).optional(),
  tmdbId: z.number(),
  tvdbId: nullableNumber,
  /** The Sonarr/Radarr item id in the (non-4K / 4K) server Seerr sent the request to. */
  externalServiceId: nullableNumber,
  externalServiceId4k: nullableNumber,
  /** Plex ratingKey of the (non-4K / 4K) copy. */
  ratingKey: nullableString,
  ratingKey4k: nullableString,
});
export type SeerrMedia = z.infer<typeof SeerrMedia>;

/** Only names are kept; tokens and emails that a user object may carry are never stored. */
export const SeerrUser = z.looseObject({
  id: z.number(),
  displayName: nullableString,
  username: nullableString,
  plexUsername: nullableString,
  jellyfinUsername: nullableString,
});
export type SeerrUser = z.infer<typeof SeerrUser>;

export const SeerrRequest = z.looseObject({
  id: z.number(),
  status: z.number(),
  type: z.enum(['movie', 'tv']).optional(),
  is4k: z.boolean().nullable().optional(),
  createdAt: z.string(),
  media: SeerrMedia,
  requestedBy: SeerrUser.nullable().optional(),
});
export type SeerrRequest = z.infer<typeof SeerrRequest>;

const SeerrRequestPage = z.looseObject({
  pageInfo: z.looseObject({ pages: z.number(), results: z.number() }),
  results: z.array(SeerrRequest),
});

/** `GET /movie/:tmdbId` and `/tv/:tmdbId`: only the media entry matters (absent = none). */
const SeerrDetails = z.looseObject({
  mediaInfo: z.looseObject({ id: z.number() }).nullable().optional(),
});

export const SEERR_PAGE_SIZE = 500;
/** A runaway pager (an API that ignores `skip`) must not loop forever. */
const MAX_PAGES = 1000;

/** The name Seerr shows for a user. */
export function seerrUserName(u: SeerrUser | null | undefined): string {
  if (!u) return 'Unknown user';
  return (
    u.displayName?.trim() ||
    u.username?.trim() ||
    u.plexUsername?.trim() ||
    u.jellyfinUsername?.trim() ||
    `User ${u.id}`
  );
}

export class SeerrClient {
  private readonly http: HttpClient;

  constructor(conn: ServiceConnection) {
    this.http = new HttpClient({
      service: 'Seerr',
      baseUrl: `${conn.url.replace(/\/+$/, '')}/api/v1`,
      headers: { 'X-Api-Key': conn.apiKey },
      timeoutMs: conn.timeoutMs,
    });
  }

  status() {
    return this.http.getJson('/status', SeerrStatus);
  }

  /** One small authenticated request, so a test catches a wrong key (`/status` is public). */
  async checkKey(): Promise<void> {
    await this.http.getJson('/request', SeerrRequestPage, {
      query: { take: 1, skip: 0, filter: 'all' },
    });
  }

  /** Every request, oldest first, page by page. */
  async getRequests(progress: () => void = () => {}): Promise<SeerrRequest[]> {
    const all: SeerrRequest[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await this.http.getJson('/request', SeerrRequestPage, {
        query: {
          take: SEERR_PAGE_SIZE,
          skip: page * SEERR_PAGE_SIZE,
          filter: 'all',
          sort: 'added',
          sortDirection: 'asc',
        },
        timeoutMs: 60_000,
      });
      all.push(...res.results);
      progress();
      if (res.results.length < SEERR_PAGE_SIZE || all.length >= res.pageInfo.results) return all;
    }
    return all;
  }

  /** Seerr's media entry id for a title, or null when it has none. */
  async getMediaId(type: 'movie' | 'series', tmdbId: number): Promise<number | null> {
    const details = await this.http.getJson(
      `/${type === 'movie' ? 'movie' : 'tv'}/${tmdbId}`,
      SeerrDetails,
    );
    return details.mediaInfo?.id ?? null;
  }

  /** Remove a media entry (and its requests) from Seerr. Never touches files. */
  async deleteMedia(id: number): Promise<void> {
    await this.http.raw(`/media/${id}`, { method: 'DELETE' });
  }
}
