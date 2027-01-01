import { and, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm';
import type { ActionItemResult, ListItemActionResult } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { exclusion, list, listItem, mediaItem } from '../db/schema.js';
import { evaluateList } from '../lists/evaluate-list.js';
import { referencingLists, resolverOf, whitelistListIds } from '../lists/refs.js';
import { logAction } from './log.js';

const DAY_MS = 86_400_000;

function loadMedia(db: Db, ids: number[]) {
  return db
    .select()
    .from(mediaItem)
    .where(inArray(mediaItem.id, [...new Set(ids)]))
    .all();
}

const summary = (action: string, results: ActionItemResult[]): ListItemActionResult => ({
  action,
  dryRun: false,
  succeeded: results.filter((r) => r.ok).length,
  failed: results.filter((r) => !r.ok).length,
  results,
});

/**
 * Re-evaluate the enabled lists whose rules refer to `listId` (recursively), so a whitelist
 * change on it shows on them at once (decision 69).
 */
function reevaluateReferencing(db: Db, listId: number) {
  const all = db.select().from(list).all();
  const resolve = resolverOf(all);
  for (const l of referencingLists(all, listId))
    if (l.enabled) evaluateList(db, l, undefined, resolve);
}

/**
 * Whitelist items for one list or globally (all lists), optionally until a date.
 * Replaces an existing whitelist entry with the same scope. `listId` is the list the action was
 * started from, or null from the Library, which only whitelists globally. A whitelist on one
 * list also applies to the lists whose rules refer to it ("in list"), which are re-evaluated.
 */
export function whitelistItems(
  db: Db,
  req: {
    listId: number | null;
    mediaItemIds: number[];
    scope: 'list' | 'global';
    expiresAt?: string | null;
    reason?: string;
    actor: string;
  },
): ListItemActionResult {
  if (req.listId === null && req.scope !== 'global') {
    throw new Error('A whitelist without a list must be global');
  }
  const media = loadMedia(db, req.mediaItemIds);
  const targetListId = req.scope === 'global' ? null : req.listId;
  const ts = new Date().toISOString();
  db.transaction((tx) => {
    for (const m of media) {
      tx.delete(exclusion)
        .where(
          and(
            eq(exclusion.mediaItemId, m.id),
            targetListId === null ? isNull(exclusion.listId) : eq(exclusion.listId, targetListId),
          ),
        )
        .run();
      tx.insert(exclusion)
        .values({
          mediaItemId: m.id,
          listId: targetListId,
          reason: req.reason || null,
          expiresAt: req.expiresAt ?? null,
        })
        .run();
      tx.update(listItem)
        .set({ status: 'whitelisted', updatedAt: ts })
        .where(
          and(
            eq(listItem.mediaItemId, m.id),
            ne(listItem.status, 'deleted'),
            targetListId === null ? undefined : eq(listItem.listId, targetListId),
          ),
        )
        .run();
      logAction(tx, {
        action: 'whitelist',
        actor: req.actor,
        media: m,
        listId: req.listId,
        dryRun: false,
        success: true,
        details: { scope: req.scope, expiresAt: req.expiresAt ?? null, reason: req.reason ?? null },
      });
    }
  });
  if (targetListId !== null) reevaluateReferencing(db, targetListId);
  return summary(
    'whitelist',
    media.map((m) => ({
      mediaItemId: m.id,
      title: m.title,
      ok: true,
      message: req.scope === 'global' ? 'Whitelisted on every list' : 'Whitelisted on this list',
    })),
  );
}

/**
 * Lift the whitelist entries that apply to this list: its own and any global one (which also
 * affects other lists). With a null `listId` (the Library) only global entries are lifted, and
 * list-specific ones stay. Entries on lists this list's rules refer to stay too (the item stays
 * whitelisted here, and the message says where). Affected lists, including those referring to
 * this one, are re-evaluated so items return or drop off at once.
 */
export function unwhitelistItems(
  db: Db,
  req: { listId: number | null; mediaItemIds: number[]; actor: string },
) {
  const media = loadMedia(db, req.mediaItemIds);
  let touchedGlobal = false;
  db.transaction((tx) => {
    for (const m of media) {
      const removed = tx
        .delete(exclusion)
        .where(
          and(
            eq(exclusion.mediaItemId, m.id),
            req.listId === null
              ? isNull(exclusion.listId)
              : or(isNull(exclusion.listId), eq(exclusion.listId, req.listId)),
          ),
        )
        .returning({ listId: exclusion.listId })
        .all();
      if (removed.some((r) => r.listId === null)) touchedGlobal = true;
      logAction(tx, {
        action: 'unwhitelist',
        actor: req.actor,
        media: m,
        listId: req.listId,
        dryRun: false,
        success: true,
        details: { removedEntries: removed.length, global: removed.some((r) => r.listId === null) },
      });
    }
  });
  const lists = touchedGlobal
    ? db.select().from(list).all()
    : req.listId === null
      ? []
      : db.select().from(list).where(eq(list.id, req.listId)).all();
  for (const l of lists) evaluateList(db, l);
  if (!touchedGlobal && req.listId !== null) reevaluateReferencing(db, req.listId);
  const stillVia = req.listId === null ? new Map() : referencedWhitelists(db, req.listId, media);
  return summary(
    'unwhitelist',
    media.map((m) => {
      const via = stillVia.get(m.id);
      return {
        mediaItemId: m.id,
        title: m.title,
        ok: true,
        message: via
          ? `Whitelist removed here, but it is still whitelisted on "${via}", which this list's rules refer to`
          : 'Whitelist removed',
      };
    }),
  );
}

/**
 * For each item, the name of a list this list's rules refer to (recursively) where it is still
 * whitelisted (unexpired), if any.
 */
function referencedWhitelists(db: Db, listId: number, media: { id: number }[]) {
  const out = new Map<number, string>();
  const others = whitelistListIds(db, listId).filter((id) => id !== listId);
  if (others.length === 0 || media.length === 0) return out;
  const now = new Date().toISOString();
  const rows = db
    .select({ mediaItemId: exclusion.mediaItemId, name: list.name })
    .from(exclusion)
    .innerJoin(list, eq(list.id, exclusion.listId))
    .where(
      and(
        inArray(
          exclusion.mediaItemId,
          media.map((m) => m.id),
        ),
        inArray(exclusion.listId, others),
        or(isNull(exclusion.expiresAt), gt(exclusion.expiresAt, now)),
      ),
    )
    .all();
  for (const r of rows) if (!out.has(r.mediaItemId)) out.set(r.mediaItemId, r.name);
  return out;
}

/** Restart the deletion countdown of active items on a list. */
export function resetTimers(
  db: Db,
  req: { listId: number; deleteAfterDays: number; mediaItemIds: number[]; actor: string },
) {
  const media = loadMedia(db, req.mediaItemIds);
  const now = Date.now();
  const deleteAt = new Date(now + req.deleteAfterDays * DAY_MS).toISOString();
  const results: ActionItemResult[] = [];
  db.transaction((tx) => {
    for (const m of media) {
      const updated = tx
        .update(listItem)
        .set({ deleteAt, updatedAt: new Date(now).toISOString() })
        .where(
          and(
            eq(listItem.listId, req.listId),
            eq(listItem.mediaItemId, m.id),
            eq(listItem.status, 'active'),
          ),
        )
        .run().changes;
      if (updated) {
        logAction(tx, {
          action: 'reset_timer',
          actor: req.actor,
          media: m,
          listId: req.listId,
          dryRun: false,
          success: true,
          details: { deleteAt },
        });
      }
      results.push({
        mediaItemId: m.id,
        title: m.title,
        ok: updated > 0,
        message: updated ? `Now deleted after ${deleteAt.slice(0, 10)}` : 'Not active on this list',
      });
    }
  });
  return summary('resetTimer', results);
}
