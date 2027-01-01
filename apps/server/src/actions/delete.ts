import { and, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import type { ActionItemResult, ListItemActionResult } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { actionLog, exclusion, listItem, mediaItem, service } from '../db/schema.js';
import { IntegrationError, RadarrClient, SonarrClient } from '../integrations/index.js';
import { mediaLock } from '../jobs/media-lock.js';
import { lastSyncCutoff } from '../sync/sync-job.js';
import { isDeletable } from '../media/subject.js';
import { getSettings } from '../settings.js';
import { whitelistListIds } from '../lists/refs.js';
import { logAction, logUnknownItem } from './log.js';
import { askSeerrToSync } from './seerr-sync.js';

type MediaRow = typeof mediaItem.$inferSelect;
type ServiceRow = typeof service.$inferSelect;

export class DeletionCapError extends Error {
  readonly statusCode = 400;
}

/** The dry run setting changed between the user's confirmation and the request. */
export class DryRunChangedError extends Error {
  readonly statusCode = 409;
}

const GB = 1024 ** 3;

export interface DeleteRequest {
  mediaItemIds: number[];
  /**
   * List the deletion was started from. When set, every item must be active on that list
   * (not whitelisted, dropped off or already deleted). Null only for callers that are not
   * list-driven; whitelists are honoured either way.
   */
  listId: number | null;
  actor: string;
  addImportExclusion: boolean;
  /** If given, the request is refused unless the dry run setting still has this value. */
  expectDryRun?: boolean;
  /**
   * Extra check run before each item is deleted (or dry-run deleted). Returns a reason to skip
   * the item, or null to go ahead. Automatic deletion uses this to re-check the rules against
   * fresh Tautulli/Plex data. Whitelists and list membership are checked again after it.
   */
  precheck?: (row: MediaRow) => Promise<string | null>;
  /**
   * Synchronous check run with the whitelist and membership checks: before the precheck, after
   * it, and immediately before the DELETE (no await in between). Returns a reason to skip.
   */
  finalCheck?: (row: MediaRow) => string | null;
  /** Stricter limits than the settings for this request (the auto-delete job's remaining budget). */
  limits?: { maxItems: number; maxBytes: number };
  /**
   * Don't log a refusal again when the last entry by this actor for the item and list was the
   * same refusal, so an hourly job does not repeat itself in the Activity log.
   */
  quietRepeats?: boolean;
  /** Extra details stored with every log entry of an item. */
  logDetails?: (row: MediaRow) => Record<string, unknown>;
  /** Progress callback (the job heartbeat), also called before asking Seerr to sync. */
  onProgress?: () => void;
}

/** What happened to one item, and in which mode (dry run is re-read per item). */
export interface DeleteItemOutcome {
  mediaItemId: number;
  /** Whether dry run was on when the item was handled. */
  dryRun: boolean;
  /**
   * deleted: confirmed; wouldDelete: dry run; unknown: sent, no clear answer (may have deleted);
   * rejected: the DELETE was sent and Sonarr/Radarr clearly refused it (3xx/4xx); refused: not
   * done, and no DELETE was sent. Only `refused` items may be tried again in the same run.
   */
  outcome: 'deleted' | 'wouldDelete' | 'unknown' | 'rejected' | 'refused';
  /** Live size for deleted / unknown, cached size for wouldDelete, else null. */
  bytes: number | null;
}

export interface DeleteRunResult extends ListItemActionResult {
  /** One entry per result, in the same order. */
  outcomes: DeleteItemOutcome[];
  /**
   * Bytes deleted (or that would have been, in dry run), as Sonarr/Radarr reported them,
   * including DELETEs whose result is unknown (they may have deleted).
   */
  usedBytes: number;
  /** Items deleted, dry-run deleted, or sent without a clear result: what counts against caps. */
  usedItems: number;
  /** Problems after the deletes that did not change their outcome (Seerr not asked to sync). */
  warnings: string[];
}

/**
 * 4xx statuses that mean "no answer in time" rather than a refusal: 408 Request Timeout (often a
 * proxy giving up while Sonarr/Radarr is still deleting) and 499 (nginx: the client went away).
 */
const TIMEOUT_STATUSES = new Set([408, 499]);

/**
 * Whether a failed DELETE was clearly refused by Sonarr/Radarr, so nothing was deleted: a 3xx
 * (never followed) or 4xx answer other than a timeout. A timeout (also as 408/499), a network
 * error, a 5xx or anything unexpected may still have deleted the files, so those count as
 * "result unknown". Pure.
 */
export function deleteClearlyRefused(err: unknown): boolean {
  return (
    err instanceof IntegrationError &&
    err.status !== undefined &&
    err.status >= 300 &&
    err.status < 500 &&
    !TIMEOUT_STATUSES.has(err.status)
  );
}

/**
 * The only code path that deletes media. Guarantees:
 * - Dry run (the default) never calls Sonarr/Radarr; it logs `dry_run_delete` instead. The
 *   setting is re-read before every item, so turning dry run on stops a running batch.
 * - Whitelisted items (globally or for the list) are never deleted, and list-driven deletes only
 *   touch items that are active on that list. Both are read per item, before and after the
 *   precheck and again right before the DELETE, so a whitelist added mid-run is honoured.
 * - The per-run caps (count and GB) refuse the whole request up front when exceeded, and the GB
 *   cap is checked again against the size Sonarr/Radarr reports right before each delete.
 * - Only items matched to exactly one Sonarr/Radarr item are deleted, via its API with
 *   deleteFiles=true; files are never touched directly.
 * - Before deleting, the arr item is fetched and its ids and path compared with the cache, so a
 *   stale or reused arr id can never delete the wrong title. Missing ids fail closed.
 * - Deletes and syncs never overlap (mediaLock), so a sync cannot resurrect a deleted item.
 * - Every attempt, successful or not, is written to action_log. A real DELETE is preceded by a
 *   `delete_attempt` row, so even a crash right after the request leaves a trace.
 * - After a batch with real deletes, Seerr may be asked once to run its availability sync
 *   (`seerr-sync.ts`); Seerr's data is never changed, and a failure is only a warning.
 */
export async function deleteMediaItems(
  db: Db,
  req: DeleteRequest,
): Promise<Omit<DeleteRunResult, 'usedBytes' | 'usedItems'>> {
  const {
    usedBytes: _bytes,
    usedItems: _items,
    ...result
  } = await mediaLock.tryRun('A library sync or another delete is running; try again shortly', () =>
    runDelete(db, req),
  );
  return result;
}

/**
 * The same, for a caller that already holds the media lock for a longer run (the auto-delete
 * job holds it across all lists, so no sync or manual delete can slip in between).
 */
export async function deleteMediaItemsLocked(db: Db, req: DeleteRequest): Promise<DeleteRunResult> {
  if (!mediaLock.busy) throw new Error('deleteMediaItemsLocked needs the media lock');
  return runDelete(db, req);
}

async function runDelete(db: Db, req: DeleteRequest): Promise<DeleteRunResult> {
  const settings = getSettings(db);
  const startedDry = settings['deletion.dryRun'];
  // Checked inside the lock, from the same read the batch starts with.
  if (req.expectDryRun !== undefined && req.expectDryRun !== startedDry) {
    throw new DryRunChangedError(
      startedDry
        ? 'Dry run was turned on since you opened this dialog. Nothing was deleted; try again.'
        : 'Dry run was turned off since you opened this dialog, so this would delete files for real. Nothing was done; check and try again.',
    );
  }
  const ids = [...new Set(req.mediaItemIds)];
  const rows = ids.length
    ? db.select().from(mediaItem).where(inArray(mediaItem.id, ids)).all()
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));

  const maxItems = Math.min(settings['deletion.maxItemsPerRun'], req.limits?.maxItems ?? Infinity);
  const maxBytes = Math.min(
    settings['deletion.maxGbPerRun'] * GB,
    req.limits?.maxBytes ?? Infinity,
  );
  const totalBytes = rows.reduce((s, r) => s + (r.sizeBytes ?? 0), 0);
  if (ids.length > maxItems) {
    throw new DeletionCapError(
      `${ids.length} items selected, but at most ${maxItems} may be deleted per run (Settings → General)`,
    );
  }
  if (totalBytes > maxBytes) {
    throw new DeletionCapError(
      `${(totalBytes / GB).toFixed(1)} GB selected, but at most ${settings['deletion.maxGbPerRun']} GB may be deleted per run (Settings → General)`,
    );
  }

  const services = new Map(
    db
      .select()
      .from(service)
      .all()
      .map((s) => [s.id, s]),
  );
  const results: ActionItemResult[] = [];
  const outcomes: DeleteItemOutcome[] = [];
  const done = (r: ActionItemResult, o: Omit<DeleteItemOutcome, 'mediaItemId'>) => {
    results.push(r);
    outcomes.push({ mediaItemId: r.mediaItemId, ...o });
  };
  /** Bytes deleted (or that would be) so far, using the size Sonarr/Radarr reported. */
  let usedBytes = 0;
  let usedItems = 0;
  /** Items really deleted in this batch, for the Seerr availability sync after it. */
  let deletedCount = 0;

  for (const id of ids) {
    // Re-read per item: turning dry run on must stop a batch that is already running.
    const dryRun = startedDry || getSettings(db)['deletion.dryRun'];
    const row = byId.get(id);
    if (!row) {
      logUnknownItem(db, { id, actor: req.actor, listId: req.listId, dryRun });
      done(
        { mediaItemId: id, title: `#${id}`, ok: false, message: 'Item not found' },
        { dryRun, outcome: 'refused', bytes: null },
      );
      continue;
    }
    const extra = req.logDetails?.(row) ?? {};
    const fail = (
      message: string,
      details: Record<string, unknown> = {},
      outcome: 'refused' | 'rejected' = 'refused',
    ) => {
      done(
        { mediaItemId: id, title: row.title, ok: false, message },
        { dryRun, outcome, bytes: null },
      );
      const action = dryRun ? 'dry_run_delete' : 'delete';
      if (req.quietRepeats && repeatsLastEntry(db, req, row.id, action, message)) return;
      logAction(db, {
        action,
        actor: req.actor,
        media: row,
        listId: req.listId,
        dryRun,
        success: false,
        details: { error: message, ...extra, ...details },
      });
    };
    /** Whitelists, list membership and the caller's check, read fresh every time. */
    const gate = () =>
      (isWhitelisted(db, row.id, req.listId) ? 'Whitelisted, so it is never deleted' : null) ??
      (req.listId !== null && !isActiveOnList(db, req.listId, row.id)
        ? 'Not on this list (it was whitelisted, dropped off or already deleted)'
        : null) ??
      req.finalCheck?.(row) ??
      null;

    // Refusals before anything is sent to Sonarr/Radarr are marked `skipped`.
    let problem = validate(row, services) ?? unresolvedDeleteProblem(db, row.id) ?? gate();
    if (!problem && req.precheck) problem = (await req.precheck(row)) ?? gate();
    if (problem) {
      fail(problem, { skipped: true });
      continue;
    }
    const svc = services.get(row.arrServiceId!)!;
    const isMovie = row.type === 'movie';
    const exclusionParam = isMovie ? 'addImportExclusion' : 'addImportListExclusion';
    const request = `DELETE ${svc.url}/api/v3/${isMovie ? 'movie' : 'series'}/${row.arrId}?deleteFiles=true&${exclusionParam}=${req.addImportExclusion}`;

    if (dryRun) {
      usedBytes += row.sizeBytes!;
      usedItems++;
      logAction(db, {
        action: 'dry_run_delete',
        actor: req.actor,
        media: row,
        listId: req.listId,
        dryRun: true,
        success: true,
        details: { service: svc.name, wouldRequest: request, ...extra },
      });
      done(
        {
          mediaItemId: id,
          title: row.title,
          ok: true,
          message: `Dry run: would delete through ${svc.name}`,
        },
        { dryRun: true, outcome: 'wouldDelete', bytes: row.sizeBytes },
      );
      continue;
    }

    /** Set once the attempt row is written, right before the DELETE goes out. */
    let attemptId: number | null = null;
    /** The size Sonarr/Radarr reported right before the DELETE. */
    let size: number;
    let sentBytes = 0;
    try {
      size = await verifyAndDelete(
        row,
        svc,
        req.addImportExclusion,
        (bytes) => {
          if (usedBytes + bytes > maxBytes) {
            throw new DeleteRefusedError(
              `Sonarr/Radarr now reports ${(bytes / GB).toFixed(1)} GB, which would exceed the ${settings['deletion.maxGbPerRun']} GB limit for this run`,
            );
          }
        },
        (bytes) => {
          // Last checks with no await before the DELETE: dry run turned on, whitelisted or
          // dropped off the list while the checks above were waiting on the network.
          if (getSettings(db)['deletion.dryRun'])
            throw new DeleteRefusedError('Dry run was turned on during this run; not deleted');
          const late = gate();
          if (late) throw new DeleteRefusedError(late);
          // Logged before the request, so a crash between the DELETE and the result row can
          // never leave a real delete unrecorded (the log is append-only, so the outcome is a
          // second row pointing back here).
          sentBytes = bytes;
          attemptId = logAction(db, {
            action: 'delete_attempt',
            actor: req.actor,
            media: { ...row, sizeBytes: bytes },
            listId: req.listId,
            dryRun: false,
            success: false,
            details: { service: svc.name, request, ...extra },
          });
        },
      );
      usedBytes += size;
      usedItems++;
    } catch (err) {
      if (attemptId !== null && !deleteClearlyRefused(err)) {
        // The DELETE went out and no clear answer came back: Sonarr/Radarr may have deleted the
        // files. Logged with the live size and `outcomeUnknown`, so the 24 h budget keeps
        // charging it; the item stays on the list and the next sync shows whether it is gone.
        usedBytes += sentBytes;
        usedItems++;
        const reason = err instanceof IntegrationError ? err.message : 'Unexpected error';
        const message = `${reason}; it may have been deleted anyway (the next sync shows), so it counts against the limits`;
        done(
          { mediaItemId: id, title: row.title, ok: false, message },
          { dryRun: false, outcome: 'unknown', bytes: sentBytes },
        );
        logAction(db, {
          action: 'delete',
          actor: req.actor,
          media: { ...row, sizeBytes: sentBytes },
          listId: req.listId,
          dryRun: false,
          success: false,
          details: {
            error: message,
            outcomeUnknown: true,
            service: svc.name,
            request,
            attemptId,
            ...extra,
          },
        });
        continue;
      }
      // attemptId is set right before the DELETE, so from here on a clear 3xx/4xx answer to it
      // is `rejected`: the item was sent once and must not be sent again in this run.
      fail(
        err instanceof IntegrationError || err instanceof DeleteRefusedError
          ? err.message
          : 'Unexpected error while deleting',
        { service: svc.name, request, ...(attemptId !== null ? { attemptId } : {}) },
        attemptId !== null ? 'rejected' : 'refused',
      );
      continue;
    }

    const ts = new Date().toISOString();
    db.transaction((tx) => {
      logAction(tx, {
        action: 'delete',
        actor: req.actor,
        // The live size, as on the attempt row: the 24 h budget counts what was really freed.
        media: { ...row, sizeBytes: size },
        listId: req.listId,
        dryRun: false,
        success: true,
        details: {
          service: svc.name,
          request,
          addImportExclusion: req.addImportExclusion,
          attemptId,
          ...extra,
        },
      });
      tx.update(listItem)
        .set({ status: 'deleted', updatedAt: ts })
        .where(eq(listItem.mediaItemId, row.id))
        .run();
      tx.update(mediaItem)
        .set({ removedAt: ts, facts: { ...row.facts, deletedAt: ts, deletedBy: req.actor } })
        .where(eq(mediaItem.id, row.id))
        .run();
    });
    done(
      { mediaItemId: id, title: row.title, ok: true, message: `Deleted through ${svc.name}` },
      { dryRun: false, outcome: 'deleted', bytes: size },
    );
    deletedCount++;
  }

  // Counts only `deleted` outcomes: never dry run, unknown, rejected or refused. Never throws.
  const warnings = await askSeerrToSync(
    db,
    { actor: req.actor, listId: req.listId, deletedCount },
    req.onProgress,
  );

  // `rejected` counts too: the DELETE went out, even though Sonarr/Radarr refused it.
  const sentForReal = outcomes.some(
    (o) => o.outcome === 'deleted' || o.outcome === 'unknown' || o.outcome === 'rejected',
  );
  return {
    action: 'delete',
    // Dry run unless a real DELETE went out: dry run can be turned on during a batch, so each
    // item's outcome (and message) says what actually happened to it.
    dryRun: !sentForReal && (startedDry || outcomes.some((o) => o.dryRun)),
    succeeded: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
    outcomes,
    usedBytes,
    usedItems,
    warnings,
  };
}

/**
 * The newest DELETE for the item that was sent without a clear result (`outcomeUnknown`, or an
 * attempt row with no outcome at all) since the last successful sync started fetching, or null. Such an
 * item may already be gone; only the next sync can tell (decision 41), so it is not sent again
 * before that, by the job or by hand.
 */
export function unresolvedDeleteAt(db: Db, mediaItemId: number): string | null {
  // Strictly after: a row at the same millisecond was written before the sync took the lock.
  const since = lastSyncCutoff(db) ?? '';
  const row = db
    .select({ ts: actionLog.ts })
    .from(actionLog)
    .where(
      and(
        eq(actionLog.mediaItemId, mediaItemId),
        eq(actionLog.dryRun, false),
        gt(actionLog.ts, since),
        sql`((${actionLog.action} = 'delete' AND json_extract(${actionLog.details}, '$.outcomeUnknown') = 1)
          OR (${actionLog.action} = 'delete_attempt' AND NOT EXISTS (
            SELECT 1 FROM action_log o WHERE json_extract(o.details, '$.attemptId') = ${actionLog.id})))`,
      ),
    )
    .orderBy(desc(actionLog.ts))
    .limit(1)
    .get();
  return row?.ts ?? null;
}

function unresolvedDeleteProblem(db: Db, mediaItemId: number): string | null {
  const at = unresolvedDeleteAt(db, mediaItemId);
  return at
    ? `A DELETE sent at ${at} got no clear result, so it may be gone already; it is not sent again until the next library sync shows`
    : null;
}

/**
 * An unexpired whitelist entry for the item, global or (when listId is set) for that list or any
 * list its current rules refer to, recursively ("in list", decision 69). Read fresh each call.
 */
function isWhitelisted(db: Db, mediaItemId: number, listId: number | null): boolean {
  const now = new Date().toISOString();
  return !!db
    .select({ id: exclusion.id })
    .from(exclusion)
    .where(
      and(
        eq(exclusion.mediaItemId, mediaItemId),
        listId === null
          ? isNull(exclusion.listId)
          : or(isNull(exclusion.listId), inArray(exclusion.listId, whitelistListIds(db, listId))),
        or(isNull(exclusion.expiresAt), gt(exclusion.expiresAt, now)),
      ),
    )
    .get();
}

function isActiveOnList(db: Db, listId: number, mediaItemId: number): boolean {
  return !!db
    .select({ id: listItem.id })
    .from(listItem)
    .where(
      and(
        eq(listItem.listId, listId),
        eq(listItem.mediaItemId, mediaItemId),
        eq(listItem.status, 'active'),
      ),
    )
    .get();
}

/** True when the newest entry by this actor for the item (and list) is the same refusal. */
function repeatsLastEntry(
  db: Db,
  req: DeleteRequest,
  mediaItemId: number,
  action: 'delete' | 'dry_run_delete',
  message: string,
): boolean {
  const last = db
    .select()
    .from(actionLog)
    .where(
      and(
        eq(actionLog.actor, req.actor),
        eq(actionLog.mediaItemId, mediaItemId),
        req.listId === null ? undefined : eq(actionLog.listId, req.listId),
      ),
    )
    .orderBy(desc(actionLog.id))
    .limit(1)
    .get();
  return !!last && last.action === action && !last.success && last.details?.error === message;
}

function validate(row: MediaRow, services: Map<number, ServiceRow>): string | null {
  if (row.removedAt) return 'Item is no longer in the library';
  if (!isDeletable(row)) {
    return row.matchStatus === 'ambiguous'
      ? 'Several Plex or Sonarr/Radarr items match this title; it cannot be deleted automatically'
      : 'Not matched to a Sonarr/Radarr item, so it cannot be deleted';
  }
  if (row.sizeBytes === null) return 'Its size is unknown, so the GB limit cannot be checked';
  const svc = services.get(row.arrServiceId!);
  if (!svc) return 'Its Sonarr/Radarr service no longer exists';
  if (!svc.enabled) return `${svc.name} is disabled`;
  const expected = row.type === 'movie' ? 'radarr' : 'sonarr';
  if (svc.type !== expected)
    return `${svc.name} is not a ${expected === 'radarr' ? 'Radarr' : 'Sonarr'} service`;
  return null;
}

class DeleteRefusedError extends Error {}

/** Ids as Sonarr/Radarr reported them at the last sync (see match.ts), never Plex's. */
interface ArrIds {
  tmdbId?: number | null;
  tvdbId?: number | null;
  imdbId?: string | null;
}

const normPath = (p: string | null | undefined) =>
  (p ?? '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

/**
 * Compare the arr item as it is now with the cache. Fails closed: if the cache has no id to
 * compare with, nothing is deleted.
 */
export function identityProblem(
  row: Pick<MediaRow, 'type' | 'arrId' | 'arrPath' | 'facts'>,
  current: { title: string; path?: string; tmdbId?: number; tvdbId?: number; imdbId?: string },
  serviceName: string,
): string | null {
  const cached = (row.facts.arrIds ?? null) as ArrIds | null;
  const what = `${serviceName} ${row.type === 'movie' ? 'movie' : 'series'} ${row.arrId}`;
  if (!cached) return `${what} has no ids from the last sync to compare with; run a sync first`;
  const keys: (keyof ArrIds)[] =
    row.type === 'movie' ? ['tmdbId', 'imdbId'] : ['tvdbId', 'tmdbId', 'imdbId'];
  const key = keys.find((k) => cached[k]);
  if (!key) return `${what} has no tmdb/tvdb/imdb id to verify it with, so it is not deleted`;
  if ((current[key] || null) !== cached[key]) {
    return `${what} is now "${current.title}" (${key} ${current[key] ?? 'none'}), not ${key} ${cached[key]}; run a sync first`;
  }
  if (row.arrPath && current.path && normPath(row.arrPath) !== normPath(current.path)) {
    return `${what} has moved to ${current.path} since the last sync; run a sync first`;
  }
  return null;
}

/** Verify the arr item, check its current size, then delete it. Returns the deleted bytes. */
async function verifyAndDelete(
  row: MediaRow,
  svc: ServiceRow,
  addImportExclusion: boolean,
  checkSize: (bytes: number) => void,
  beforeDelete: (bytes: number) => void,
): Promise<number> {
  const conn = { url: svc.url, apiKey: svc.apiKey };
  if (row.type === 'movie') {
    const client = new RadarrClient(conn);
    const current = await client.getMovie(row.arrId!);
    const problem = identityProblem(row, current, svc.name);
    if (problem) throw new DeleteRefusedError(problem);
    const bytes = current.sizeOnDisk ?? row.sizeBytes!;
    checkSize(bytes);
    beforeDelete(bytes);
    await client.deleteMovie(row.arrId!, { addImportExclusion });
    return bytes;
  }
  const client = new SonarrClient(conn);
  const current = await client.getSeriesById(row.arrId!);
  const problem = identityProblem(row, current, svc.name);
  if (problem) throw new DeleteRefusedError(problem);
  const bytes = current.statistics?.sizeOnDisk ?? row.sizeBytes!;
  checkSize(bytes);
  beforeDelete(bytes);
  await client.deleteSeries(row.arrId!, { addImportListExclusion: addImportExclusion });
  return bytes;
}
