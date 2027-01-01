import { referencedListIds, type ListResolver } from '@evictarr/shared';
import type { DbOrTx } from '../db/client.js';
import { list } from '../db/schema.js';

type ListRow = typeof list.$inferSelect;

/**
 * Looks up stored lists for "in list" conditions (decision 69), disabled ones included (their
 * rules still count). Reads every list once; build one per evaluation or check so it is fresh.
 */
export function listResolver(db: DbOrTx): ListResolver {
  return resolverOf(db.select().from(list).all());
}

export function resolverOf(rows: ListRow[]): ListResolver {
  const byId = new Map(rows.map((l) => [l.id, l]));
  return (id) => byId.get(id);
}

/**
 * The lists whose whitelists apply to `listId`: the list itself and every list its rules refer
 * to, recursively (the cautious rule of decision 69). Read fresh.
 */
export function whitelistListIds(db: DbOrTx, listId: number): number[] {
  const resolve = listResolver(db);
  const row = resolve(listId);
  return row ? [listId, ...referencedListIds(row.rules, resolve)] : [listId];
}

/** The lists whose rules refer to `listId`, directly or through other lists. */
export function referencingLists(rows: ListRow[], listId: number): ListRow[] {
  const resolve = resolverOf(rows);
  return rows.filter((r) => r.id !== listId && referencedListIds(r.rules, resolve).has(listId));
}
