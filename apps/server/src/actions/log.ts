import type { ActionLogAction } from '@evictarr/shared';
import type { DbOrTx } from '../db/client.js';
import { actionLog, type mediaItem } from '../db/schema.js';

type MediaRow = typeof mediaItem.$inferSelect;

/** Append to the immutable audit log. */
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
): void {
  db.insert(actionLog)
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
    .run();
}
