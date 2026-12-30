import { z } from 'zod';
import type { ServiceConnection } from '../arr/client.js';
import { HttpClient } from '../http.js';

/**
 * Overseerr, Jellyseerr and Seerr share this `/api/v1` API (checked against seerr-team/seerr's
 * `seerr-api.yml`, its entities and routes, and sct/overseerr's routes). Evictarr reads requests
 * and never changes Seerr's data: `DELETE /media/:id` would cascade to the title's requests,
 * seasons, issues, watchlist and blocklist entries, so it is never called (nor `/media/:id/file`,
 * which deletes files). The one write is asking Seerr to run its own availability sync early.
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

/**
 * `POST /settings/jobs/:jobId/run` answers with the job's description (id, name, type, schedule,
 * next run). Only id and name are read; nothing else is logged or returned.
 */
const SeerrJobRun = z.looseObject({ id: z.string(), name: z.string().optional() });

/** Seerr's job that marks titles gone from Plex/Jellyfin/Sonarr/Radarr as deleted. */
export const SEERR_AVAILABILITY_SYNC_JOB = 'availability-sync';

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

  /**
   * Ask Seerr to run its availability sync now (it sets status/status4k to deleted for titles
   * whose files are gone and keeps all request history). The only `/settings` call Evictarr
   * makes: every other `/settings` answer can contain the Sonarr/Radarr API keys. Needs an admin;
   * Seerr's API key acts as its original admin user.
   */
  async runAvailabilitySync(timeoutMs = 15_000): Promise<{ id: string; name: string | null }> {
    const res = await this.http.raw(`/settings/jobs/${SEERR_AVAILABILITY_SYNC_JOB}/run`, {
      method: 'POST',
      timeoutMs,
    });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // Loose: the job was accepted; a missing or odd body changes nothing.
    }
    const job = SeerrJobRun.safeParse(body);
    return job.success
      ? { id: job.data.id, name: job.data.name ?? null }
      : { id: SEERR_AVAILABILITY_SYNC_JOB, name: null };
  }
}
