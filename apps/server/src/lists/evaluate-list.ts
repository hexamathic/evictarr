import { and, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import {
  evaluate,
  type ListEvaluationResult,
  type ListPreviewResult,
  type ListScope,
  type MediaType,
  type RuleTree,
} from '@evictarr/shared';
import type { Db, DbOrTx } from '../db/client.js';
import { exclusion, list, listItem, mediaItem, service } from '../db/schema.js';
import { isDeletable, toMediaDto, toRuleSubject } from '../media/subject.js';
import { diffListItems } from './diff.js';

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
  const sections = def.scope.plexSectionIds ?? [];
  const instances = def.scope.arrServiceIds ?? [];
  return (
    m.type === def.mediaType &&
    (sections.length === 0 || (m.plexSectionId !== null && sections.includes(m.plexSectionId))) &&
    (instances.length === 0 || (m.arrServiceId !== null && instances.includes(m.arrServiceId)))
  );
}

export function matchingItems(db: DbOrTx, def: ListDefinition, now = Date.now()) {
  const inScope = itemsInScope(db, def);
  return { inScope, matching: inScope.filter((m) => evaluate(def.rules, toRuleSubject(m), now)) };
}

/** Media item ids with an unexpired whitelist entry for this list (or global, if listId is null). */
export function excludedIds(
  db: DbOrTx,
  listId: number | null,
  now = new Date().toISOString(),
): Set<number> {
  const scope =
    listId === null
      ? isNull(exclusion.listId)
      : or(isNull(exclusion.listId), eq(exclusion.listId, listId));
  const rows = db
    .select({ mediaItemId: exclusion.mediaItemId })
    .from(exclusion)
    .where(and(scope, or(isNull(exclusion.expiresAt), gt(exclusion.expiresAt, now))))
    .all();
  return new Set(rows.map((r) => r.mediaItemId));
}

const PREVIEW_LIMIT = 500;

export function previewList(db: Db, def: ListDefinition, now = Date.now()): ListPreviewResult {
  const { inScope, matching } = matchingItems(db, def, now);
  const globallyExcluded = excludedIds(db, null, new Date(now).toISOString());
  const names = serviceNames(db);
  const sorted = [...matching].sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0));
  return {
    evaluated: inScope.length,
    count: matching.length,
    totalSizeBytes: matching.reduce((s, m) => s + (m.sizeBytes ?? 0), 0),
    notDeletable: matching.filter((m) => !isDeletable(m)).length,
    whitelisted: matching.filter((m) => globallyExcluded.has(m.id)).length,
    items: sorted.slice(0, PREVIEW_LIMIT).map((m) => toMediaDto(m, names)),
  };
}

export function serviceNames(db: Db): Map<number, string> {
  return new Map(
    db
      .select({ id: service.id, name: service.name })
      .from(service)
      .all()
      .map((s) => [s.id, s.name]),
  );
}

/** Evaluate a list against the cache and apply the diff in one transaction. */
export function evaluateList(
  db: Db,
  row: ListRow,
  now = new Date(),
): ListEvaluationResult & { addedMediaItemIds: number[] } {
  return db.transaction((tx) => {
    const { matching } = matchingItems(tx, row, now.getTime());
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
      excluded: excludedIds(tx, row.id, now.toISOString()),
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
  const lists = db
    .select()
    .from(list)
    .where(eq(list.enabled, true))
    .all()
    .filter((l) => !only || only(l));
  const results: ReturnType<typeof evaluateList>[] = [];
  const errors: string[] = [];
  for (const l of lists) {
    try {
      results.push(evaluateList(db, l, now));
    } catch (err) {
      errors.push(`List "${l.name}": ${(err as Error).message}`);
    }
  }
  return { results, errors };
}
