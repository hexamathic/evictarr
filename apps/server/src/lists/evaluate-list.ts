import { and, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import {
  evaluate,
  referencedListIds,
  subjectInScope,
  type ListEvaluationResult,
  type ListResolver,
  type ListPreviewResult,
  type ListScope,
  type MediaType,
  type RuleTree,
} from '@evictarr/shared';
import type { Db, DbOrTx } from '../db/client.js';
import { exclusion, list, listItem, mediaItem } from '../db/schema.js';
import { mediaDtoContext } from '../media/context.js';
import { isDeletable, toMediaDto, toRuleSubject } from '../media/subject.js';
import { diffListItems } from './diff.js';
import { listResolver, resolverOf } from './refs.js';

type MediaRow = typeof mediaItem.$inferSelect;
type ListRow = typeof list.$inferSelect;

export interface ListDefinition {
  mediaType: MediaType;
  scope: Partial<ListScope>;
  rules: RuleTree;
}

/** Media items a list can see: current (not removed) items of its type within its scope. */
export function itemsInScope(
  db: DbOrTx,
  def: Pick<ListDefinition, 'mediaType' | 'scope'>,
): MediaRow[] {
  return db
    .select()
    .from(mediaItem)
    .where(and(isNull(mediaItem.removedAt), eq(mediaItem.type, def.mediaType)))
    .all()
    .filter((m) => inListScope(def, m));
}

/** Whether a (current) media item is within a list's type and scope. */
export function inListScope(
  def: Pick<ListDefinition, 'mediaType' | 'scope'>,
  m: Pick<MediaRow, 'type' | 'plexSectionId' | 'arrServiceId'>,
): boolean {
  // The same check as a referenced list's scope in the rule evaluator ("in list").
  return subjectInScope(def, m);
}

/**
 * Items in scope that match the rules. "In list" conditions are evaluated through `resolve`
 * (stored lists); `listId` is the list's own id when it is stored, so a reference back to it is
 * a loop.
 */
export function matchingItems(
  db: DbOrTx,
  def: ListDefinition & { id?: number },
  now = Date.now(),
  resolve: ListResolver = listResolver(db),
) {
  const inScope = itemsInScope(db, def);
  const opts = { resolve, mediaType: def.mediaType, listId: def.id };
  return {
    inScope,
    matching: inScope.filter((m) => evaluate(def.rules, toRuleSubject(m), now, opts)),
  };
}

/**
 * Media item ids with an unexpired whitelist entry that is global or for one of `listIds` (only
 * global ones when it is null or empty).
 */
export function excludedIds(
  db: DbOrTx,
  listIds: number | number[] | null,
  now = new Date().toISOString(),
): Set<number> {
  const ids = listIds === null ? [] : Array.isArray(listIds) ? listIds : [listIds];
  const scope =
    ids.length === 0
      ? isNull(exclusion.listId)
      : or(isNull(exclusion.listId), inArray(exclusion.listId, ids));
  const rows = db
    .select({ mediaItemId: exclusion.mediaItemId })
    .from(exclusion)
    .where(and(scope, or(isNull(exclusion.expiresAt), gt(exclusion.expiresAt, now))))
    .all();
  return new Set(rows.map((r) => r.mediaItemId));
}

const PREVIEW_LIMIT = 500;

/** `def.id`: the stored list being edited, if any, so a reference back to it is a loop. */
export function previewList(
  db: Db,
  def: ListDefinition & { id?: number },
  now = Date.now(),
): ListPreviewResult {
  const resolve = listResolver(db);
  const { inScope, matching } = matchingItems(db, def, now, resolve);
  // Global whitelists, and those of the lists the rules refer to (they would apply once saved).
  const globallyExcluded = excludedIds(
    db,
    [...referencedListIds(def.rules, resolve)],
    new Date(now).toISOString(),
  );
  const dtoCtx = mediaDtoContext(db);
  const sorted = [...matching].sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0));
  return {
    evaluated: inScope.length,
    count: matching.length,
    totalSizeBytes: matching.reduce((s, m) => s + (m.sizeBytes ?? 0), 0),
    notDeletable: matching.filter((m) => !isDeletable(m)).length,
    whitelisted: matching.filter((m) => globallyExcluded.has(m.id)).length,
    items: sorted.slice(0, PREVIEW_LIMIT).map((m) => toMediaDto(m, dtoCtx)),
  };
}

/**
 * Evaluate a list against the cache and apply the diff in one transaction. Items whitelisted on
 * a list its rules refer to (recursively) are whitelisted here too, whatever the operator
 * (decision 69).
 */
export function evaluateList(
  db: Db,
  row: ListRow,
  now = new Date(),
  resolver?: ListResolver,
): ListEvaluationResult & { addedMediaItemIds: number[] } {
  return db.transaction((tx) => {
    const resolve = resolver ?? listResolver(tx);
    const { matching } = matchingItems(tx, row, now.getTime(), resolve);
    const existing = tx
      .select({ id: listItem.id, mediaItemId: listItem.mediaItemId, status: listItem.status })
      .from(listItem)
      .where(eq(listItem.listId, row.id))
      .all();
    const existingIds = existing.map((e) => e.mediaItemId);
    const gone = new Set(
      existingIds.length
        ? tx
            .select({ id: mediaItem.id, removedAt: mediaItem.removedAt })
            .from(mediaItem)
            .where(inArray(mediaItem.id, existingIds))
            .all()
            .filter((m) => m.removedAt !== null)
            .map((m) => m.id)
        : [],
    );
    const diff = diffListItems({
      matching: new Set(matching.map((m) => m.id)),
      existing,
      excluded: excludedIds(
        tx,
        [row.id, ...referencedListIds(row.rules, resolve)],
        now.toISOString(),
      ),
      gone,
      sticky: row.actionConfig.stickyItems,
      deleteAfterDays: row.actionConfig.deleteAfterDays,
      now,
    });

    const ts = now.toISOString();
    for (const ins of diff.insert) {
      tx.insert(listItem)
        .values({ listId: row.id, ...ins, updatedAt: ts })
        .run();
    }
    for (const { id, ...set } of diff.update) {
      tx.update(listItem)
        .set({ ...set, updatedAt: ts })
        .where(eq(listItem.id, id))
        .run();
    }
    tx.update(list).set({ lastEvaluatedAt: ts }).where(eq(list.id, row.id)).run();

    const count = (s: string) =>
      diff.insert.filter((i) => i.status === s).length +
      diff.update.filter((u) => u.status === s).length;
    const byRow = new Map(existing.map((e) => [e.id, e.mediaItemId]));
    const addedMediaItemIds = [
      ...diff.insert.filter((i) => i.status === 'active').map((i) => i.mediaItemId),
      ...diff.update.filter((u) => u.status === 'active').map((u) => byRow.get(u.id)!),
    ];
    return {
      listId: row.id,
      addedMediaItemIds,
      matched: matching.length,
      added: count('active'),
      removed: count('removed'),
      whitelisted: count('whitelisted'),
    };
  });
}

/**
 * Evaluate every enabled list (or those `only` picks). A failure in one list does not stop the
 * others.
 */
export function evaluateAllLists(db: Db, now = new Date(), only?: (l: ListRow) => boolean) {
  const all = db.select().from(list).all();
  const resolve = resolverOf(all);
  const lists = all.filter((l) => l.enabled && (!only || only(l)));
  const results: ReturnType<typeof evaluateList>[] = [];
  const errors: string[] = [];
  for (const l of lists) {
    try {
      results.push(evaluateList(db, l, now, resolve));
    } catch (err) {
      errors.push(`List "${l.name}": ${(err as Error).message}`);
    }
  }
  return { results, errors };
}
