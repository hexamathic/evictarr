import { AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { SYNC_SHRINK_ERROR_PREFIX, type JobInfoDto } from '@evictarr/shared';
import { Button } from '@/components/ui/button';
import { useRunJob } from '@/hooks/jobs';

/** True when the last sync was stopped because a source returned far less than before. */
export const syncWasStopped = (job: JobInfoDto | undefined) =>
  !!job &&
  !job.running &&
  job.lastRun?.status === 'failed' &&
  !!job.lastRun.error?.startsWith(SYNC_SHRINK_ERROR_PREFIX);

/**
 * Shown wherever a stopped sync is visible (Library, Tasks), so a scheduled run that stopped can
 * be accepted too, not only one the user watched.
 */
export function SyncAnyway({ job, compact = false }: { job: JobInfoDto; compact?: boolean }) {
  const run = useRunJob();
  if (!syncWasStopped(job)) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-warning">
      <AlertTriangle className="size-4 shrink-0" />
      {!compact && <span className="max-w-2xl">{job.lastRun!.error}</span>}
      {compact && <span>Last sync was stopped</span>}
      <Button
        size="sm"
        variant="outline"
        title={job.lastRun!.error ?? undefined}
        disabled={run.isPending}
        onClick={() => {
          if (
            !confirm(
              `${job.lastRun!.error}\n\nSync anyway? Items missing from a source will be marked as removed or unwatched.`,
            )
          )
            return;
          run.mutate(
            { job: 'sync', input: { force: true } },
            { onError: (e) => toast.error(e.message) },
          );
        }}
      >
        Sync anyway
      </Button>
    </div>
  );
}
