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

/** Failures in a row without an answer from Seerr before the rest of a batch is skipped. */
export const SEERR_MAX_UNREACHABLE = 2;

/** No answer: a network error, a timeout (no status, or 408/499) or a 5xx. */
const seerrUnreachable = (err: unknown) =>
  err instanceof IntegrationError &&
  (err.status === undefined || err.status >= 500 || err.status === 408 || err.status === 499);

/**
 * After real deletes, remove each title's Seerr media entry (and its requests), so it can be
 * requested again. Evictarr's only write outside Sonarr/Radarr, so it is guarded:
 * - only for items the delete path reports `deleted` (never dry run, unknown, rejected, refused);
 * - only when an enabled Seerr has `clearAfterDelete` on and the item has a Seerr media id;
 * - skipped while another live item holds the same title;
 * - Seerr's media id for the title's TMDB id is fetched first and must still be the cached one;
 * - every outcome is logged as `seerr_clear` (skips with `details.skipped`);
 * - it runs under the media lock, so it beats once per item (`beat`, decision 39), and after
 *   SEERR_MAX_UNREACHABLE network/timeout/5xx failures in a row the rest of the batch is not
 *   sent to Seerr (logged as skipped), so a hanging Seerr cannot hold the lock for long.
 * Never throws: a failure is returned as a warning and never fails the delete or the job.
 */
export async function clearDeletedFromSeerr(
  db: Db,
  items: DeletedItem[],
  beat: () => void = () => {},
): Promise<string[]> {
  if (items.length === 0) return [];
  const warnings: string[] = [];
  try {
    const [svc] = enabledServices(db, 'seerr');
    if (!svc || !seerrClearsAfterDelete(svc.settings as ServiceOptions | null)) return [];
    const client = new SeerrClient({ url: svc.url, apiKey: svc.apiKey });
    /** Media ids already handled in this batch (both copies of a title deleted together). */
    const handled = new Set<number>();
    /** Consecutive failures without an answer from Seerr. */
    let unanswered = 0;
    let notTried = 0;

    for (const { row, actor, listId } of items) {
      beat();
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
        if (unanswered >= SEERR_MAX_UNREACHABLE) {
          log(false, { skipped: true, error: 'Seerr unreachable, not tried' });
          notTried++;
          continue;
        }
        const current = await client.getMediaId(row.type, ids.tmdbId);
        // The count is reset only when an item is finished with an answer from Seerr: a GET
        // that works followed by a DELETE that never gets one (e.g. a proxy blocking DELETE)
        // must still count as unanswered.
        if (current === null) {
          unanswered = 0;
          log(false, { skipped: true, error: 'Seerr no longer has an entry for it' });
          continue;
        }
        if (current !== ids.mediaId) {
          unanswered = 0;
          const error = `Seerr's entry for TMDB ${ids.tmdbId} is now media ${current}, not ${ids.mediaId}; not cleared (run a sync first)`;
          log(false, { skipped: true, error });
          warnings.push(`"${label}" was deleted, but not cleared from Seerr: ${error}`);
          continue;
        }
        await client.deleteMedia(ids.mediaId);
        unanswered = 0;
        log(true, { request: `DELETE /api/v1/media/${ids.mediaId}` });
      } catch (err) {
        // IntegrationError messages never contain keys.
        const reason = err instanceof IntegrationError ? err.message : 'Unexpected error';
        unanswered = seerrUnreachable(err) ? unanswered + 1 : 0;
        log(false, { error: reason });
        warnings.push(`"${label}" was deleted, but clearing it from Seerr failed: ${reason}`);
      }
    }
    if (notTried > 0) {
      warnings.push(
        `Seerr did not answer ${SEERR_MAX_UNREACHABLE} times in a row, so ${notTried} more deleted title(s) were not cleared from it`,
      );
    }
  } catch (err) {
    warnings.push(
      `Clearing deleted titles from Seerr failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return warnings;
}
