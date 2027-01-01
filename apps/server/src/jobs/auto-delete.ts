import { and, asc, eq, gt, inArray, lte, ne, sql } from 'drizzle-orm';
import { AUTO_DELETE_MIN_DAYS, referencedListIds, type SyncStats } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { actionLog, list, listItem, mediaItem } from '../db/schema.js';
import {
  deleteMediaItemsLocked,
  DeletionCapError,
  unresolvedDeleteAt,
  type DeleteItemOutcome,
} from '../actions/delete.js';
import { recheckItem } from '../actions/recheck.js';
import { evaluateList } from '../lists/evaluate-list.js';
import { listResolver } from '../lists/refs.js';
import { isDeletable } from '../media/subject.js';
import type { EvaluationWithAdded } from '../notifications/events.js';
import { getSettings } from '../settings.js';
import { cacheNeedsResync } from '../sync/sync-job.js';
import { selectWithinBudget, type Budget } from './budget.js';
import { mediaLock } from './media-lock.js';
import { lastRun } from './runner.js';

export const AUTO_DELETE_ACTOR = 'job:auto-delete';

const DAY_MS = 86_400_000;
const GB = 1024 ** 3;
/** The caps apply to automatic deletion per rolling window of this length (decision 34). */
export const BUDGET_WINDOW_MS = DAY_MS;

type ListRow = typeof list.$inferSelect;

/** One item the job deleted, would have deleted, or skipped; used for notifications. */
export interface AutoDeleteItem {
  title: string;
  listName: string;
  sizeBytes: number | null;
  outcome: DeleteItemOutcome['outcome'];
  message: string;
  /** Whether dry run was on for this item (it can be turned on during a run). */
  dryRun: boolean;
}

export interface AutoDeleteStats extends Record<string, unknown> {
  dryRun: boolean;
  /** Why nothing was attempted, or null. */
  paused: string | null;
  lists: number;
  /** Items past their deletion date (after the minimum-age guard), across all lists. */
  due: number;
  /** Deleted for real. */
  deleted: number;
  /** Dry run: would have been deleted. */
  wouldDelete: number;
  /** Refused or failed (re-check no longer matches, whitelisted, Sonarr/Radarr error...). */
  skipped: number;
  /** The DELETE went out but got no clear answer; may have deleted, counts against the budget. */
  unconfirmed: number;
  /** Over the remaining budget; tried again in a later run. */
  waiting: number;
  /** Dry run only: items already reported as "would delete" for their current deletion date. */
  alreadyReported: number;
  /** Freed by real deletes, plus what dry-run deletes would have freed. */
  deletedBytes: number;
  /** The budget left when the run started (rolling 24 hours). */
  budget: Budget;
  warnings: string[];
  items: AutoDeleteItem[];
  /** Re-evaluations at the end of the run, for "items added" notifications. */
  evaluations: EvaluationWithAdded[];
}

/**
 * Why automatic deletion must not run right now, or null. Checked under the media lock, so no
 * sync can start or finish in between:
 * - no successful sync yet, or the last sync failed (the cache may be stale and a source may be
 *   misbehaving: the shrink check stopped it, or a service is down);
 * - the last successful sync was forced ("Sync anyway"), which can leave items without watch
 *   data; deletion waits for one more normal sync (decision 29);
 * - the cache predates the stored arr ids (decision 28).
 */
export function autoDeletePause(db: Db): string | null {
  const last = lastRun(db, 'sync');
  if (!last) return 'No library sync has run yet';
  if (last.status === 'running') return 'A library sync is running';
  if (last.status === 'failed') {
    return 'The last library sync failed; automatic deletion waits for a successful sync';
  }
  if ((last.stats as Partial<SyncStats> | null)?.forced === true) {
    return 'The last sync was forced past the shrink check ("Sync anyway"); automatic deletion waits for one more normal sync';
  }
  if (cacheNeedsResync(db)) return 'The media cache is from an older version and needs a sync';
  return null;
}

/**
 * What the job has used in the last 24 hours. Live: real deletes, DELETEs that failed without a
 * clear refusal (timeout, network error, 5xx: `outcomeUnknown`), and attempts whose result was
 * never recorded (they may all have deleted). Dry run: "would delete" entries, so a dry run shows
 * what a real run would do and switching dry run off starts with a full budget.
 *
 * Each media item counts once, at the largest size logged for it: an item sent DELETE again
 * after a sync showed it was still there frees its files once, not twice.
 */
export function usedBudget(db: Db, dryRun: boolean, now: number): Budget {
  const since = new Date(now - BUDGET_WINDOW_MS).toISOString();
  const kinds = dryRun
    ? sql`(${actionLog.action} = 'dry_run_delete' AND ${actionLog.success} = 1)`
    : sql`((${actionLog.action} = 'delete' AND ${actionLog.dryRun} = 0 AND (${actionLog.success} = 1
          OR json_extract(${actionLog.details}, '$.outcomeUnknown') = 1))
        OR (${actionLog.action} = 'delete_attempt' AND NOT EXISTS (
          SELECT 1 FROM action_log o WHERE json_extract(o.details, '$.attemptId') = ${actionLog.id})))`;
  const perItem = db
    .select({ bytes: sql<number>`coalesce(max(${actionLog.sizeBytes}), 0)` })
    .from(actionLog)
    .where(and(eq(actionLog.actor, AUTO_DELETE_ACTOR), gt(actionLog.ts, since), kinds))
    // Rows without a media item (never expected here) count on their own.
    .groupBy(sql`coalesce(${actionLog.mediaItemId}, -${actionLog.id})`)
    .all();
  return { items: perItem.length, bytes: perItem.reduce((n, r) => n + r.bytes, 0) };
}

/** Enabled lists with auto-delete on. */
export function autoDeleteLists(db: Db): ListRow[] {
  return db
    .select()
    .from(list)
    .where(eq(list.enabled, true))
    .all()
    .filter((l) => l.actionConfig.autoDelete);
}

/**
 * The auto-delete job: delete active list items whose deletion date has passed, on enabled lists
 * with auto-delete on, through deleteMediaItems (the only delete path) with:
 * - the media lock held for the whole run (no sync or manual delete in between, decision 29);
 * - the pause checks above;
 * - the caps as a budget across all lists per rolling 24 hours; the rest waits (decision 34);
 * - each list's own listId, so its whitelist entries count (and those of the lists its rules
 *   refer to, decision 69);
 * - per item, right before deleting: a fresh Tautulli/Plex re-check against the list's rules
 *   (with the referenced lists' scope and rules as they are then), and whitelists, list
 *   membership and the deletion date read again; an edit to the list, or to a list its rules
 *   refer to, since its batch started refuses the item.
 */
export async function runAutoDelete(
  db: Db,
  /** Defaults to the time the media lock is acquired (the run may have waited for it). */
  now?: number,
  beat: () => void = () => {},
): Promise<AutoDeleteStats> {
  return mediaLock.run(() => autoDeleteLocked(db, now ?? Date.now(), beat), beat);
}

/**
 * The same, for a caller that already holds the media lock: the auto-delete job holds it until
 * its job_run result is recorded, like the sync job (decisions 53, 56).
 */
export async function runAutoDeleteLocked(
  db: Db,
  beat: () => void = () => {},
): Promise<AutoDeleteStats> {
  if (!mediaLock.busy) throw new Error('runAutoDeleteLocked needs the media lock');
  return autoDeleteLocked(db, Date.now(), beat);
}

async function autoDeleteLocked(db: Db, now: number, beat: () => void): Promise<AutoDeleteStats> {
  const settings = getSettings(db);
  const dryRun = settings['deletion.dryRun'];
  const maxBytes = settings['deletion.maxGbPerRun'] * GB;
  const lists = autoDeleteLists(db);
  const used = usedBudget(db, dryRun, now);
  const budget = {
    items: Math.max(0, settings['deletion.maxItemsPerRun'] - used.items),
    bytes: Math.max(0, maxBytes - used.bytes),
  };
  const stats: AutoDeleteStats = {
    dryRun,
    paused: null,
    lists: lists.length,
    due: 0,
    deleted: 0,
    wouldDelete: 0,
    skipped: 0,
    unconfirmed: 0,
    waiting: 0,
    alreadyReported: 0,
    deletedBytes: 0,
    budget,
    warnings: [],
    items: [],
    evaluations: [],
  };
  if (lists.length === 0) return stats;
  const paused = autoDeletePause(db);
  if (paused) return { ...stats, paused };

  const usable = lists.filter((l) => {
    if (l.actionConfig.deleteAfterDays >= AUTO_DELETE_MIN_DAYS) return true;
    stats.warnings.push(
      `List "${l.name}": auto-delete needs at least ${AUTO_DELETE_MIN_DAYS} days before deletion; edit the list`,
    );
    return false;
  });
  const nowIso = new Date(now).toISOString();
  const minAddedAt = new Date(now - AUTO_DELETE_MIN_DAYS * DAY_MS).toISOString();

  const due = usable.length
    ? db
        .select({
          listId: listItem.listId,
          mediaItemId: listItem.mediaItemId,
          deleteAt: listItem.deleteAt,
          sizeBytes: mediaItem.sizeBytes,
          title: mediaItem.title,
          matchStatus: mediaItem.matchStatus,
          arrServiceId: mediaItem.arrServiceId,
          arrId: mediaItem.arrId,
        })
        .from(listItem)
        .innerJoin(mediaItem, eq(mediaItem.id, listItem.mediaItemId))
        .where(
          and(
            inArray(
              listItem.listId,
              usable.map((l) => l.id),
            ),
            eq(listItem.status, 'active'),
            lte(listItem.deleteAt, nowIso),
            // Defence in depth for the grace period: never anything that joined the list less
            // than the minimum ago, whatever its deletion date says.
            lte(listItem.addedAt, minAddedAt),
          ),
        )
        .orderBy(asc(listItem.deleteAt), asc(listItem.id))
        .all()
    : [];
  stats.due = due.length;

  // Items that can never be deleted (unmatched, ambiguous) must not take budget in every run.
  const deletable = due.filter((d) => {
    if (isDeletable(d)) return true;
    stats.warnings.push(
      `"${d.title}" is not matched to exactly one Sonarr/Radarr item, so it is not deleted automatically`,
    );
    return false;
  });

  // A DELETE that got no clear answer may have deleted the item; only the next sync can tell
  // (decision 41). Until then it is not sent again (and not charged again every hour).
  const unresolved = new Set<number>();
  const settled = deletable.filter((d) => {
    if (!unresolvedDeleteAt(db, d.mediaItemId)) return true;
    if (unresolved.has(d.mediaItemId)) return false;
    unresolved.add(d.mediaItemId);
    stats.warnings.push(
      `"${d.title}" was sent a DELETE without a clear result; it waits for the next library sync to show whether it is gone`,
    );
    return false;
  });

  // In dry run nothing changes, so the same items stay due. Report each once per deletion date
  // instead of every hour (a reset timer or re-added item gets a new date and is reported again).
  // Per media item, not per list: an item due on several lists is deleted once by a real run,
  // so once any of its lists reported it (for that list's current date), the item is done.
  const reported = new Set(
    dryRun ? settled.filter((d) => alreadyReported(db, d, nowIso)).map((d) => d.mediaItemId) : [],
  );
  const fresh = settled.filter((d) => !reported.has(d.mediaItemId));
  stats.alreadyReported = reported.size;

  const sel = selectWithinBudget(fresh, budget, maxBytes);
  stats.waiting = sel.waiting.length;
  for (const d of sel.tooLarge) {
    stats.warnings.push(
      `"${d.title}" is larger than the ${settings['deletion.maxGbPerRun']} GB limit, so it is never deleted automatically`,
    );
  }
  for (const d of sel.unknownSize) {
    stats.warnings.push(`"${d.title}" has an unknown size, so it is not deleted automatically`);
  }

  /** Media items whose cached watch data the re-check updated during this run. */
  const updatedItems = new Set<number>();
  let usedBytes = 0;
  let usedItems = 0;
  // An item due on several lists was charged once, for its first list. If that list refuses
  // it (for example a sticky list it no longer matches), the next list it is due on gets a turn
  // in another round; every try goes through the full delete path again.
  const fallbacks = new Map<number, typeof sel.fallbacks>();
  for (const d of sel.fallbacks) {
    fallbacks.set(d.mediaItemId, [...(fallbacks.get(d.mediaItemId) ?? []), d]);
  }
  const runBatch = async (l: ListRow, batch: typeof sel.selected, retry: typeof sel.selected) => {
    const deleteAtOf = new Map(batch.map((d) => [d.mediaItemId, d.deleteAt]));
    const refs = referencedVersions(db, l);
    let result;
    try {
      result = await deleteMediaItemsLocked(db, {
        mediaItemIds: batch.map((d) => d.mediaItemId),
        listId: l.id,
        actor: AUTO_DELETE_ACTOR,
        addImportExclusion: l.actionConfig.addImportExclusion,
        // What is left of the budget after earlier lists (sizes reported live may differ).
        limits: { maxItems: budget.items - usedItems, maxBytes: budget.bytes - usedBytes },
        quietRepeats: true,
        onProgress: beat,
        logDetails: (row) => ({ deleteAt: deleteAtOf.get(row.id) ?? null }),
        finalCheck: (row) => stillDue(db, l, refs, row.id, nowIso),
        precheck: async (row) => {
          beat();
          const outcome = await recheckItem(db, l, row, now);
          if (outcome.updated) updatedItems.add(row.id);
          return outcome.problem;
        },
      });
    } catch (err) {
      if (!(err instanceof DeletionCapError)) throw err;
      // Live sizes from earlier lists used more of the budget than the cache said.
      stats.waiting += batch.length;
      return;
    }
    usedBytes += result.usedBytes;
    usedItems += result.usedItems;
    stats.warnings.push(...result.warnings);
    const sizes = new Map(batch.map((d) => [d.mediaItemId, d.sizeBytes]));
    // Counted per item: dry run is re-read per item, so one batch can hold both modes.
    result.results.forEach((r, i) => {
      const o = result.outcomes[i]!;
      // Refused here before any DELETE was sent (logged in Activity); judged again on its next
      // list. Never after a DELETE went out, whatever the answer: one DELETE per item per run.
      const next = o.outcome === 'refused' ? fallbacks.get(r.mediaItemId)?.shift() : undefined;
      if (next) {
        retry.push(next);
        return;
      }
      if (o.outcome === 'deleted') stats.deleted++;
      else if (o.outcome === 'wouldDelete') stats.wouldDelete++;
      else if (o.outcome === 'unknown') stats.unconfirmed++;
      else stats.skipped++;
      if (o.outcome === 'deleted' || o.outcome === 'wouldDelete')
        stats.deletedBytes += o.bytes ?? 0;
      stats.items.push({
        title: r.title,
        listName: l.name,
        sizeBytes: o.bytes ?? sizes.get(r.mediaItemId) ?? null,
        outcome: o.outcome,
        message: r.message,
        dryRun: o.dryRun,
      });
    });
  };

  let round = sel.selected;
  while (round.length > 0) {
    const retry: typeof round = [];
    for (const l of usable) {
      const batch = round.filter((d) => d.listId === l.id);
      if (batch.length === 0) continue;
      await runBatch(l, batch, retry);
    }
    round = retry;
  }

  // Fresh watch data was written to the cache: re-evaluate every enabled list holding one of
  // those items, so watched items drop off their (non-sticky) lists now instead of at the next
  // sync. By item, not by the list that re-checked it: a later list (a fallback) sees the cache
  // already updated. Lists disabled or deleted during the run are left alone.
  stats.evaluations.push(...reevaluateListsHolding(db, [...updatedItems], new Date(now)));
  return stats;
}

/** Evaluate every enabled list with a (not deleted) entry for one of the items. */
function reevaluateListsHolding(db: Db, mediaItemIds: number[], now: Date) {
  if (mediaItemIds.length === 0) return [];
  const listIds = db
    .selectDistinct({ listId: listItem.listId })
    .from(listItem)
    .where(and(inArray(listItem.mediaItemId, mediaItemIds), ne(listItem.status, 'deleted')))
    .all()
    .map((r) => r.listId);
  if (listIds.length === 0) return [];
  return db
    .select()
    .from(list)
    .where(and(inArray(list.id, listIds), eq(list.enabled, true)))
    .orderBy(asc(list.id))
    .all()
    .map((l) => evaluateList(db, l, now));
}

function alreadyReported(
  db: Db,
  d: { listId: number; mediaItemId: number; deleteAt: string | null },
  nowIso: string,
): boolean {
  return !!db
    .select({ id: actionLog.id })
    .from(actionLog)
    .where(
      and(
        eq(actionLog.actor, AUTO_DELETE_ACTOR),
        eq(actionLog.action, 'dry_run_delete'),
        eq(actionLog.success, true),
        eq(actionLog.listId, d.listId),
        eq(actionLog.mediaItemId, d.mediaItemId),
        lte(actionLog.ts, nowIso),
        sql`json_extract(${actionLog.details}, '$.deleteAt') = ${d.deleteAt}`,
      ),
    )
    .get();
}

/**
 * `updatedAt` of every list the list's rules refer to ("in list", recursively), when its batch
 * starts; null for a referenced list that does not exist.
 */
function referencedVersions(db: Db, l: ListRow): Map<number, string | null> {
  const resolve = listResolver(db);
  const out = new Map<number, string | null>();
  for (const id of referencedListIds(l.rules, resolve)) {
    const r = db.select({ updatedAt: list.updatedAt }).from(list).where(eq(list.id, id)).get();
    out.set(id, r?.updatedAt ?? null);
  }
  return out;
}

/**
 * Read right before each delete: the list still exists unchanged with auto-delete on (the
 * re-check used the rules as they were when the run started), no list its rules refer to was
 * edited or removed since its batch started (the re-check read their rules before awaiting Plex,
 * Tautulli and Sonarr/Radarr, decision 69), and the item is still active on it and due (a timer
 * reset or edit in the meantime moves it out of this run).
 */
function stillDue(
  db: Db,
  started: ListRow,
  refs: Map<number, string | null>,
  mediaItemId: number,
  nowIso: string,
): string | null {
  const l = db.select().from(list).where(eq(list.id, started.id)).get();
  if (!l || !l.enabled || !l.actionConfig.autoDelete) {
    return 'Auto-delete was turned off for this list during the run';
  }
  if (l.updatedAt !== started.updatedAt) return 'The list was edited during the run';
  for (const [id, updatedAt] of refs) {
    const r = db.select({ updatedAt: list.updatedAt }).from(list).where(eq(list.id, id)).get();
    if ((r?.updatedAt ?? null) !== updatedAt) {
      return "A list this list's rules use was edited during the run";
    }
  }
  const it = db
    .select({ deleteAt: listItem.deleteAt, status: listItem.status })
    .from(listItem)
    .where(and(eq(listItem.listId, started.id), eq(listItem.mediaItemId, mediaItemId)))
    .get();
  if (!it || it.status !== 'active') return null; // reported by the membership check
  if (!it.deleteAt || it.deleteAt > nowIso) return 'Its deletion date was moved; not due any more';
  return null;
}
