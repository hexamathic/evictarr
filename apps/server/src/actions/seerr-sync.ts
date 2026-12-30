import { seerrSyncsAfterDelete } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { actionLog } from '../db/schema.js';
import { IntegrationError, SeerrClient } from '../integrations/index.js';
import { enabledServices } from '../services/service-repo.js';

/** Short: the call only queues a job, and it runs under the media lock. */
export const SEERR_SYNC_TIMEOUT_MS = 15_000;

/**
 * After a batch with real deletes, ask Seerr to run its availability sync now, so the deleted
 * titles show as deleted there and can be requested again. Evictarr never changes Seerr's data
 * (a media DELETE would cascade to its requests and history); Seerr's own sync only sets the
 * status, per 4K/non-4K tier, and keeps everything. If this run comes before Plex has noticed
 * the delete, Seerr's next scheduled run catches it.
 *
 * Called once per batch, only with `deletedCount > 0` (items whose outcome is `deleted`: never
 * dry run, unknown, rejected or refused), and only when an enabled Seerr has `syncAfterDelete`
 * on. Logs one `seerr_sync` row. Never throws: a failure is returned as a warning and never
 * changes the deletes' outcomes.
 */
export async function askSeerrToSync(
  db: Db,
  input: { actor: string; listId: number | null; deletedCount: number },
  beat: () => void = () => {},
): Promise<string[]> {
  if (input.deletedCount === 0) return [];
  const [svc] = enabledServices(db, 'seerr');
  if (!svc || !seerrSyncsAfterDelete(svc.settings)) return [];
  beat();
  const details = { service: svc.name, serviceId: svc.id, deletedTitles: input.deletedCount };
  const log = (success: boolean, extra: Record<string, unknown>) =>
    db
      .insert(actionLog)
      .values({
        action: 'seerr_sync',
        actor: input.actor,
        listId: input.listId,
        title: 'Seerr availability sync',
        dryRun: false,
        success,
        details: { ...details, ...extra },
      })
      .run();
  try {
    const job = await new SeerrClient({
      url: svc.url,
      apiKey: svc.apiKey,
      timeoutMs: SEERR_SYNC_TIMEOUT_MS,
    }).runAvailabilitySync(SEERR_SYNC_TIMEOUT_MS);
    log(true, { job: job.id, ...(job.name ? { jobName: job.name } : {}) });
    return [];
  } catch (err) {
    // IntegrationError messages never contain keys.
    let reason = err instanceof IntegrationError ? err.message : 'Unexpected error';
    if (err instanceof IntegrationError && err.status === 404) {
      reason += ' (this Seerr has no availability-sync job)';
    }
    try {
      log(false, { error: reason });
    } catch {
      // The warning below still reports it.
    }
    return [
      `Deleted, but asking ${svc.name} to check availability failed: ${reason}. Its next scheduled availability sync will catch up.`,
    ];
  }
}
