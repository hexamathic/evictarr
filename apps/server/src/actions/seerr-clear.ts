import { and, eq, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { seerrClearsAfterDelete, type ServiceOptions } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { mediaItem } from '../db/schema.js';
import { IntegrationError, SeerrClient } from '../integrations/index.js';
import { enabledServices } from '../services/service-repo.js';
import { logAction } from './log.js';

type MediaRow = typeof mediaItem.$inferSelect;

/** A title that was really deleted (outcome `deleted`, never dry run). */
export interface DeletedItem {
  row: MediaRow;
  actor: string;
  listId: number | null;
}

/** `facts.seerr` as stored by the sync (see SeerrFacts in sync/match.ts), read defensively. */
function seerrIdsOf(
  row: MediaRow,
): { mediaId: number; tmdbId: number; requestCount: number } | null {
  const s = row.facts?.seerr as { mediaId?: unknown; tmdbId?: unknown; requests?: unknown };
  if (!s || typeof s !== 'object') return null;
  const { mediaId, tmdbId } = s;
  if (typeof mediaId !== 'number' || typeof tmdbId !== 'number') return null;
  return { mediaId, tmdbId, requestCount: Array.isArray(s.requests) ? s.requests.length : 0 };
}

/**
 * Another live item for the same title (e.g. the 1080p copy after the 4K one was deleted). Seerr
 * has one media entry for both, so clearing it would let the remaining copy be requested again.
 */
function otherCopy(
  db: Db,
  row: MediaRow,
  ids: { mediaId: number; tmdbId: number },
): MediaRow | undefined {
  const same: SQL[] = [
    sql`json_extract(${mediaItem.facts}, '$.seerr.mediaId') = ${ids.mediaId}`,
    // Seerr's TMDB id: a series matched by TVDB id may have none of its own.
    eq(mediaItem.tmdbId, ids.tmdbId),
  ];
  if (row.tmdbId !== null) same.push(eq(mediaItem.tmdbId, row.tmdbId));
  if (row.tvdbId !== null) same.push(eq(mediaItem.tvdbId, row.tvdbId));
  return db
    .select()
    .from(mediaItem)
    .where(
      and(
        isNull(mediaItem.removedAt),
        ne(mediaItem.id, row.id),
        eq(mediaItem.type, row.type),
        or(...same),
      ),
    )
    .get();
}

/**
 * After real deletes, remove each title's Seerr media entry (and its requests), so it can be
 * requested again. Evictarr's only write outside Sonarr/Radarr, so it is guarded:
 * - only for items the delete path reports `deleted` (never dry run, unknown, rejected, refused);
 * - only when an enabled Seerr has `clearAfterDelete` on and the item has a Seerr media id;
 * - skipped while another live item holds the same title;
 * - Seerr's media id for the title's TMDB id is fetched first and must still be the cached one;
 * - every outcome is logged as `seerr_clear` (skips with `details.skipped`).
 * Never throws: a failure is returned as a warning and never fails the delete or the job.
 */
export async function clearDeletedFromSeerr(db: Db, items: DeletedItem[]): Promise<string[]> {
  if (items.length === 0) return [];
  const warnings: string[] = [];
  try {
    const [svc] = enabledServices(db, 'seerr');
    if (!svc || !seerrClearsAfterDelete(svc.settings as ServiceOptions | null)) return [];
    const client = new SeerrClient({ url: svc.url, apiKey: svc.apiKey });
    /** Media ids already handled in this batch (both copies of a title deleted together). */
    const handled = new Set<number>();

    for (const { row, actor, listId } of items) {
      const ids = seerrIdsOf(row);
      if (!ids || handled.has(ids.mediaId)) continue;
      handled.add(ids.mediaId);
      const base = {
        service: svc.name,
        serviceId: svc.id,
        mediaId: ids.mediaId,
        tmdbId: ids.tmdbId,
        requestCount: ids.requestCount,
      };
      const log = (success: boolean, details: Record<string, unknown>) =>
        logAction(db, {
          action: 'seerr_clear',
          actor,
          media: { ...row, sizeBytes: null },
          listId,
          dryRun: false,
          success,
          details: { ...base, ...details },
        });
      const label = row.year ? `${row.title} (${row.year})` : row.title;

      try {
        const other = otherCopy(db, row, ids);
        if (other) {
          log(false, {
            skipped: true,
            error: `Another copy is still in the library (${other.title}, item ${other.id}), so its Seerr entry was kept`,
          });
          continue;
        }
        const current = await client.getMediaId(row.type, ids.tmdbId);
        if (current === null) {
          log(false, { skipped: true, error: 'Seerr no longer has an entry for it' });
          continue;
        }
        if (current !== ids.mediaId) {
          const error = `Seerr's entry for TMDB ${ids.tmdbId} is now media ${current}, not ${ids.mediaId}; not cleared (run a sync first)`;
          log(false, { skipped: true, error });
          warnings.push(`"${label}" was deleted, but not cleared from Seerr: ${error}`);
          continue;
        }
        await client.deleteMedia(ids.mediaId);
        log(true, { request: `DELETE /api/v1/media/${ids.mediaId}` });
      } catch (err) {
        // IntegrationError messages never contain keys.
        const reason = err instanceof IntegrationError ? err.message : 'Unexpected error';
        log(false, { error: reason });
        warnings.push(`"${label}" was deleted, but clearing it from Seerr failed: ${reason}`);
      }
    }
  } catch (err) {
    warnings.push(
      `Clearing deleted titles from Seerr failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return warnings;
}
