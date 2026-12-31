import { eq, inArray } from 'drizzle-orm';
import type { ListEvaluationResult } from '@evictarr/shared';
import type { DeleteRunResult } from '../actions/delete.js';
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

/**
 * The same for a run whose items may differ in mode (dry run is re-read per item, so it can be
 * turned on during a run): one message per mode, so a dry-run item is never reported as deleted.
 * `modes` limits which are sent (manual deletes only report real ones). Returns errors.
 */
export async function notifyDeletedPerMode(
  db: Db,
  input: {
    automatic: boolean;
    items: (DeletedItem & { dryRun: boolean })[];
    modes?: ('real' | 'dryRun')[];
  },
) {
  const errors: string[] = [];
  for (const mode of input.modes ?? ['real', 'dryRun']) {
    const dryRun = mode === 'dryRun';
    const items = input.items.filter((i) => i.dryRun === dryRun);
    if (items.length === 0) continue;
    errors.push(...(await notifyDeleted(db, { dryRun, automatic: input.automatic, items })));
  }
  return errors;
}

/**
 * Notify the real deletes of a manual delete run (from a list or the Library). A manual dry run
 * is shown to the user right away, so it is not sent. Returns errors (none when nothing is sent).
 */
export async function notifyManualDeletes(
  db: Db,
  run: Pick<DeleteRunResult, 'results' | 'outcomes'>,
  listName: string | null,
) {
  // Real deletes only (per item: dry run can be turned on during the batch).
  if (!run.outcomes.some((o) => !o.dryRun)) return [];
  const sizes = new Map(
    db
      .select({ id: mediaItem.id, sizeBytes: mediaItem.sizeBytes })
      .from(mediaItem)
      .where(inArray(mediaItem.id, [...new Set(run.results.map((r) => r.mediaItemId))]))
      .all()
      .map((m) => [m.id, m.sizeBytes]),
  );
  return notifyDeletedPerMode(db, {
    automatic: false,
    modes: ['real'],
    items: run.results.map((r, i) => ({
      ...r,
      listName,
      dryRun: run.outcomes[i]!.dryRun,
      outcome: run.outcomes[i]!.outcome,
      sizeBytes: run.outcomes[i]!.bytes ?? sizes.get(r.mediaItemId) ?? null,
    })),
  });
}
