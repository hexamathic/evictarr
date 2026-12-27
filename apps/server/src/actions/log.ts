import type { ActionLogAction } from '@evictarr/shared';
import type { DbOrTx } from '../db/client.js';
import { actionLog, type mediaItem } from '../db/schema.js';

type MediaRow = typeof mediaItem.$inferSelect;

/** Append to the immutable audit log. Returns the new row's id. */
export function logAction(
  db: DbOrTx,
  entry: {
    action: ActionLogAction;
    actor: string;
    media: MediaRow;
    listId: number | null;
    dryRun: boolean;
    success: boolean;
    details?: Record<string, unknown>;
  },
): number {
  return db
    .insert(actionLog)
    .values({
      action: entry.action,
      actor: entry.actor,
      mediaItemId: entry.media.id,
      listId: entry.listId,
      title: entry.media.year ? `${entry.media.title} (${entry.media.year})` : entry.media.title,
      mediaType: entry.media.type,
      arrServiceId: entry.media.arrServiceId,
      arrId: entry.media.arrId,
      sizeBytes: entry.media.sizeBytes,
      dryRun: entry.dryRun,
      success: entry.success,
      details: entry.details ?? null,
    })
    .returning({ id: actionLog.id })
    .get().id;
}

/** Log a delete request for an id that is not in the cache, so refused ids are auditable too. */
export function logUnknownItem(
  db: DbOrTx,
  entry: { id: number; actor: string; listId: number | null; dryRun: boolean },
): void {
  db.insert(actionLog)
    .values({
      action: entry.dryRun ? 'dry_run_delete' : 'delete',
      actor: entry.actor,
      mediaItemId: entry.id,
      listId: entry.listId,
      title: `#${entry.id}`,
      dryRun: entry.dryRun,
      success: false,
      details: { error: 'Item not found' },
    })
    .run();
}
