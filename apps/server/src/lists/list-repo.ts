import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ListDto, ListInputParsed, ListStats } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { list, listItem, mediaItem } from '../db/schema.js';
import { NotFoundError } from '../services/service-repo.js';
import { changesTimers, shiftedDeleteAt } from './timers.js';

export type ListRow = typeof list.$inferSelect;


export function listStats(db: Db, listIds: number[]): Map<number, ListStats> {
  const stats = new Map<number, ListStats>(
    listIds.map((id) => [
      id,
      { active: 0, whitelisted: 0, activeSizeBytes: 0, nextDeleteAt: null },
    ]),
  );
  if (listIds.length === 0) return stats;
  const rows = db
    .select({
      listId: listItem.listId,
      status: listItem.status,
      n: sql<number>`count(*)`,
      size: sql<number>`coalesce(sum(${mediaItem.sizeBytes}), 0)`,
      next: sql<string | null>`min(${listItem.deleteAt})`,
    })
    .from(listItem)
    .innerJoin(mediaItem, eq(mediaItem.id, listItem.mediaItemId))
    .where(
      and(inArray(listItem.listId, listIds), inArray(listItem.status, ['active', 'whitelisted'])),
    )
    .groupBy(listItem.listId, listItem.status)
    .all();
  for (const r of rows) {
    const s = stats.get(r.listId)!;
    if (r.status === 'active') {
      s.active = r.n;
      s.activeSizeBytes = r.size;
      s.nextDeleteAt = r.next;
    } else {
      s.whitelisted = r.n;
    }
  }
  return stats;
}

export function toListDto(row: ListRow, stats: ListStats): ListDto {
  return {
    id: row.id,
    name: row.name,
    mediaType: row.mediaType,
    scope: {
      plexSectionIds: row.scope.plexSectionIds ?? [],
      arrServiceIds: row.scope.arrServiceIds ?? [],
    },
    rules: row.rules,
    schedule: row.schedule,
    actionConfig: row.actionConfig,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastEvaluatedAt: row.lastEvaluatedAt,
    stats,
  };
}

export function getList(db: Db, id: number): ListRow {
  const row = db.select().from(list).where(eq(list.id, id)).get();
  if (!row) throw new NotFoundError(`List ${id} not found`);
  return row;
}

export function allLists(db: Db): ListRow[] {
  return db.select().from(list).orderBy(list.name).all();
}

export function createList(db: Db, input: ListInputParsed): ListRow {
  return db.insert(list).values(input).returning().get();
}

/**
 * Update a list. When deleteAfterDays changes, the deletion dates of active items shift by the
 * difference, so a countdown that was reset by hand stays reset. With auto-delete on, no edit
 * makes an item due within AUTO_DELETE_MIN_DAYS (see timers.ts).
 */
export function updateList(db: Db, id: number, input: ListInputParsed, now = new Date()): ListRow {
  return db.transaction((tx) => {
    const current = tx.select().from(list).where(eq(list.id, id)).get();
    if (!current) throw new NotFoundError(`List ${id} not found`);
    const change = {
      shiftDays: input.actionConfig.deleteAfterDays - current.actionConfig.deleteAfterDays,
      autoDeleteBefore: current.actionConfig.autoDelete,
      autoDeleteAfter: input.actionConfig.autoDelete,
      now,
    };
    if (changesTimers(change)) {
      const items = tx
        .select({ id: listItem.id, deleteAt: listItem.deleteAt })
        .from(listItem)
        .where(and(eq(listItem.listId, id), eq(listItem.status, 'active')))
        .all();
      for (const it of items) {
        if (!it.deleteAt) continue;
        const deleteAt = shiftedDeleteAt(it.deleteAt, change);
        if (deleteAt !== it.deleteAt)
          tx.update(listItem).set({ deleteAt }).where(eq(listItem.id, it.id)).run();
      }
    }
    return tx
      .update(list)
      .set({ ...input, updatedAt: now.toISOString() })
      .where(eq(list.id, id))
      .returning()
      .get();
  });
}

export function deleteList(db: Db, id: number): void {
  getList(db, id);
  db.delete(list).where(eq(list.id, id)).run();
}
