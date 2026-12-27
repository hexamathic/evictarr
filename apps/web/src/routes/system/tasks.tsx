import { createFileRoute } from '@tanstack/react-router';
import { Loader2, Play } from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { SyncAnyway } from '@/components/sync-anyway';
import { useJobRuns, useJobs, useRunJob } from '@/hooks/jobs';
import { formatDateTime, formatRelative } from '@/lib/format';

export const Route = createFileRoute('/system/tasks')({ component: TasksPage });

const statusVariant = { running: 'info', success: 'success', failed: 'destructive' } as const;

function duration(start: string, end: string | null) {
  if (!end) return '—';
  const ms = Date.parse(end) - Date.parse(start);
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function TasksPage() {
  const { data: jobs = [] } = useJobs();
  const { data: runs = [] } = useJobRuns();
  const run = useRunJob();

  return (
    <div className="pb-8">
      <PageHeader title="Tasks" description="Scheduled jobs and their recent runs." />
      <div className="grid gap-6 px-6">
        <Card className="divide-y">
          {jobs.map((j) => (
            <div key={j.job} className="flex flex-wrap items-center justify-between gap-4 p-4">
              <div>
                <div className="font-medium">{j.label}</div>
                <div className="text-xs text-muted-foreground">
                  Last run: {j.lastRun ? formatRelative(j.lastRun.startedAt) : 'never'}
                  {j.nextRunAt && ` · Next: ${formatRelative(j.nextRunAt)}`}
                </div>
                {j.job === 'sync' && (
                  <div className="mt-2">
                    <SyncAnyway job={j} />
                  </div>
                )}
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={j.running}
                onClick={() => run.mutate(j.job, { onError: (e) => toast.error(e.message) })}
              >
                {j.running ? <Loader2 className="animate-spin" /> : <Play />}
                {j.running ? 'Running' : 'Run now'}
              </Button>
            </div>
          ))}
        </Card>

        <div>
          <h2 className="mb-2 text-lg font-semibold">History</h2>
          <Card className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase text-muted-foreground">
                <tr className="border-b">
                  <th className="p-3 font-medium">Job</th>
                  <th className="p-3 font-medium">Status</th>
                  <th className="p-3 font-medium">Trigger</th>
                  <th className="p-3 font-medium">Started</th>
                  <th className="p-3 font-medium">Duration</th>
                  <th className="p-3 font-medium">Details</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id} className="border-b border-border/50 align-top">
                    <td className="p-3">{r.job}</td>
                    <td className="p-3">
                      <Badge variant={statusVariant[r.status]}>{r.status}</Badge>
                    </td>
                    <td className="p-3 text-muted-foreground">{r.trigger}</td>
                    <td className="p-3" title={formatDateTime(r.startedAt)}>
                      {formatRelative(r.startedAt)}
                    </td>
                    <td className="p-3">{duration(r.startedAt, r.finishedAt)}</td>
                    <td className="p-3 text-xs text-muted-foreground">
                      {r.error ? (
                        <span className="text-destructive">{r.error}</span>
                      ) : (
                        <RunStats stats={r.stats} />
                      )}
                    </td>
                  </tr>
                ))}
                {runs.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-6 text-center text-muted-foreground">
                      No runs yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </Card>
        </div>
      </div>
    </div>
  );
}

function RunStats({ stats }: { stats: Record<string, unknown> | null }) {
  if (!stats) return null;
  const keys = ['matched', 'unmatched', 'ambiguous', 'arrOnly', 'removed'] as const;
  const warnings = Array.isArray(stats.warnings) ? (stats.warnings as string[]) : [];
  return (
    <div>
      {keys
        .filter((k) => typeof stats[k] === 'number')
        .map((k) => `${k}: ${stats[k] as number}`)
        .join(' · ')}
      {warnings.map((w) => (
        <div key={w} className="text-warning">
          {w}
        </div>
      ))}
    </div>
  );
}
