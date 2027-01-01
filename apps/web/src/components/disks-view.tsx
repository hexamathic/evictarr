import { AlertTriangle, ChevronRight, HardDrive } from 'lucide-react';
import type { DiskDto, DiskHistoryResponse, DisksResponse } from '@evictarr/shared';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { UsageBar, UsageSparkline, usageLevel, usedPercent } from '@/components/disk-usage';
import { formatBytes } from '@/lib/format';

export const HISTORY_DAYS = 30;

/** System > Disks: media disks first, other mounts collapsed, per-instance errors on top. */
export function DisksView({
  data,
  history,
}: {
  data: Pick<DisksResponse, 'disks' | 'errors'>;
  history: DiskHistoryResponse;
}) {
  const media = data.disks.filter((d) => d.isMedia);
  const other = data.disks.filter((d) => !d.isMedia);
  const points = new Map(history.map((h) => [h.key, h.points]));

  return (
    <div className="grid gap-6">
      {data.errors.length > 0 && (
        <div role="alert" className="flex flex-col gap-1 text-sm text-warning">
          {data.errors.map((e) => (
            <div key={e.serviceId} className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                Could not read disks from {e.serviceName}: {e.message}
              </span>
            </div>
          ))}
        </div>
      )}

      <section aria-labelledby="media-disks">
        <h2 id="media-disks" className="mb-2 text-lg font-semibold">
          Media disks
        </h2>
        {media.length === 0 ? (
          <Card className="p-4 text-sm text-muted-foreground">
            No disk holds a Sonarr or Radarr root folder.
          </Card>
        ) : (
          <Card className="divide-y">
            {media.map((d) => (
              <DiskRow key={d.key} disk={d} points={points.get(d.key) ?? []} />
            ))}
          </Card>
        )}
      </section>

      {other.length > 0 && (
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-lg font-semibold [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 transition-transform group-open:rotate-90" />
            Other mounts
            <span className="text-sm font-normal text-muted-foreground">({other.length})</span>
          </summary>
          <p className="mt-1 mb-2 text-sm text-muted-foreground">
            Mounts Sonarr or Radarr can see that hold none of their root folders.
          </p>
          <Card className="divide-y">
            {other.map((d) => (
              <DiskRow key={d.key} disk={d} />
            ))}
          </Card>
        </details>
      )}
    </div>
  );
}

function DiskRow({
  disk,
  points,
}: {
  disk: DiskDto;
  points?: DiskHistoryResponse[number]['points'];
}) {
  const pct = usedPercent(disk);
  const level = usageLevel(pct);
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 p-4" data-testid="disk-row">
      <div className="min-w-0 flex-1 basis-72">
        <div className="flex flex-wrap items-center gap-2">
          <HardDrive className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate font-medium" title={disk.path}>
            {disk.label && disk.label !== disk.path ? disk.label : disk.path}
          </span>
          {disk.label && disk.label !== disk.path && (
            <span className="truncate text-sm text-muted-foreground">{disk.path}</span>
          )}
          {level !== 'normal' && (
            <Badge variant={level === 'critical' ? 'destructive' : 'warning'}>
              <AlertTriangle /> {level === 'critical' ? 'Almost full' : 'Filling up'}
            </Badge>
          )}
        </div>
        <div className="mt-1 flex flex-wrap gap-1">
          {disk.services.map((s) => (
            <Badge key={s.id} variant="secondary">
              {s.name}
            </Badge>
          ))}
        </div>
        {disk.rootFolders.length > 0 && (
          <div className="mt-1 truncate text-xs text-muted-foreground">
            Root folders: {disk.rootFolders.join(', ')}
          </div>
        )}
      </div>
      <div className="flex w-64 max-w-full flex-col gap-1">
        <UsageBar disk={disk} />
        <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
          <span>
            {formatBytes(disk.freeBytes)} free of {formatBytes(disk.totalBytes)}
          </span>
          <span>{Math.round(pct)}% used</span>
        </div>
      </div>
      {points && <UsageSparkline points={points} days={HISTORY_DAYS} className="w-40" />}
    </div>
  );
}
