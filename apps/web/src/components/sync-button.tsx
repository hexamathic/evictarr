import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { SYNC_SHRINK_ERROR_PREFIX } from '@evictarr/shared';
import { Button } from '@/components/ui/button';
import { useRunJob, useSyncJob } from '@/hooks/jobs';
import { formatRelative } from '@/lib/format';

export function SyncButton() {
  const sync = useSyncJob();
  const run = useRunJob();
  const runJob = run.mutate;
  const qc = useQueryClient();
  const wasRunning = useRef(false);
  const running = !!sync?.running || run.isPending;

  // When a run finishes, refresh the library and report the outcome.
  useEffect(() => {
    if (wasRunning.current && sync && !sync.running) {
      void qc.invalidateQueries({ queryKey: ['media'] });
      const last = sync.lastRun;
      if (last?.status === 'success') toast.success('Library sync finished');
      else if (last?.status === 'failed' && last.error?.startsWith(SYNC_SHRINK_ERROR_PREFIX)) {
        // A source returned far less than before. Let the user confirm it is expected.
        toast.error(last.error, {
          duration: Infinity,
          action: {
            label: 'Sync anyway',
            onClick: () =>
              runJob(
                { job: 'sync', input: { force: true } },
                { onError: (e) => toast.error(e.message) },
              ),
          },
        });
      } else if (last?.status === 'failed') toast.error(last.error ?? 'Library sync failed');
    }
    wasRunning.current = !!sync?.running;
  }, [sync, qc, runJob]);

  const last = sync?.lastRun;
  return (
    <div className="flex items-center gap-3">
      <span className="text-xs text-muted-foreground">
        {last
          ? `Last sync ${formatRelative(last.finishedAt ?? last.startedAt)}${last.status === 'failed' ? ' (failed)' : ''}`
          : 'Never synced'}
      </span>
      <Button
        size="sm"
        onClick={() => run.mutate('sync', { onError: (e) => toast.error(e.message) })}
        disabled={running}
      >
        {running ? <Loader2 className="animate-spin" /> : <RefreshCw />}
        {running ? 'Syncing…' : 'Sync now'}
      </Button>
    </div>
  );
}
