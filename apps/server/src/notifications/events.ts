import { eq, inArray } from 'drizzle-orm';
import type { ListEvaluationResult } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { list, listItem, mediaItem } from '../db/schema.js';
import { deletedMessage, itemsAddedMessage, type DeletedItem } from './format.js';
import { notify } from './notify.js';

export type EvaluationWithAdded = ListEvaluationResult & { addedMediaItemIds: number[] };

/** "Items added to list" after a scheduled or sync-triggered evaluation. Returns errors. */
export async function notifyItemsAdded(db: Db, results: EvaluationWithAdded[]) {
  const groups = results
    .filter((r) => r.addedMediaItemIds.length > 0)
    .map((r) => {
      const l = db.select().from(list).where(eq(list.id, r.listId)).get();
      const rows = db
        .select({
          title: mediaItem.title,
          year: mediaItem.year,
          sizeBytes: mediaItem.sizeBytes,
          deleteAt: listItem.deleteAt,
          mediaItemId: listItem.mediaItemId,
          listId: listItem.listId,
        })
        .from(listItem)
        .innerJoin(mediaItem, eq(mediaItem.id, listItem.mediaItemId))
        .where(inArray(listItem.mediaItemId, r.addedMediaItemIds))
        .all()
        .filter((x) => x.listId === r.listId);
      return {
        listName: l?.name ?? `List ${r.listId}`,
        autoDelete: !!l?.actionConfig.autoDelete,
        items: rows.map((x) => ({
          title: x.year ? `${x.title} (${x.year})` : x.title,
          sizeBytes: x.sizeBytes,
          deleteAt: x.deleteAt,
        })),
      };
    });
  return notify(db, 'list.itemsAdded', itemsAddedMessage(groups));
}

/** "Items deleted" after a delete run (real, or dry run for the automatic job). */
export function notifyDeleted(
  db: Db,
  input: { dryRun: boolean; automatic: boolean; items: DeletedItem[] },
) {
  return notify(db, 'media.deleted', deletedMessage(input));
}
