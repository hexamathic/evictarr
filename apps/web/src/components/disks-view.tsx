import { useState } from 'react';
import { AlertTriangle, ChevronRight, HardDrive, Pin, PinOff } from 'lucide-react';
import type { DiskDto, DiskHistoryResponse, DisksResponse } from '@evictarr/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { UsageBar, UsageSparkline, usageLevel, usedPercent } from '@/components/disk-usage';
import { formatBytes } from '@/lib/format';

export const HISTORY_DAYS = 30;

type OnPin = (disk: DiskDto, pinned: boolean) => void;

/**
 * System > Disks: media disks first, other disks collapsed (unless one is pinned), root folders no
 * disk could be matched to, and per-instance errors on top.
 */
export function DisksView({
  data,
  history,
  onPin,
  pinning = false,
}: {
  data: Pick<DisksResponse, 'disks' | 'errors' | 'unplacedRootFolders'>;
  history: DiskHistoryResponse;
  onPin?: OnPin;
  /** A pin change is being saved. */
  pinning?: boolean;
}) {
  const media = data.disks.filter((d) => d.isMedia);
  const other = data.disks.filter((d) => !d.isMedia);
  const points = new Map(history.map((h) => [h.key, h.points]));
  // Open at first when it holds a pinned disk; after that it is the user's to toggle.
  const [otherOpen, setOtherOpen] = useState(() => other.some((d) => d.pinned));
  const row = (d: DiskDto) => (
    <DiskRow
      key={d.key}
      disk={d}
      points={d.isMedia || d.pinned ? (points.get(d.key) ?? []) : undefined}
      onPin={onPin}
      pinning={pinning}
    />
  );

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
          <Card className="divide-y">{media.map(row)}</Card>
        )}
        {data.unplacedRootFolders.length > 0 && (
          <p className="mt-2 text-sm text-muted-foreground" data-testid="unplaced-root-folders">
            Couldn&apos;t tell which disk holds:{' '}
            {data.unplacedRootFolders.map((u) => `${u.path} (${u.service.name})`).join(', ')}
          </p>
        )}
      </section>

      {other.length > 0 && (
        <details
          className="group"
          open={otherOpen}
          onToggle={(e) => setOtherOpen(e.currentTarget.open)}
        >
          <summary className="flex cursor-pointer list-none items-center gap-2 text-lg font-semibold [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 transition-transform group-open:rotate-90" />
            Other disks
            <span className="text-sm font-normal text-muted-foreground">({other.length})</span>
          </summary>
          <p className="mt-1 mb-2 text-sm text-muted-foreground">
            Disks Sonarr or Radarr can see that hold none of their root folders.
          </p>
          <Card className="divide-y">{other.map(row)}</Card>
        </details>
      )}
    </div>
  );
}

function DiskRow({
  disk,
  points,
  onPin,
  pinning,
}: {
  disk: DiskDto;
  points?: DiskHistoryResponse[number]['points'];
  onPin?: OnPin;
  pinning: boolean;
}) {
  const pct = usedPercent(disk);
  const level = usageLevel(pct);
  const otherPaths = disk.label ? disk.paths : disk.paths.filter((p) => p !== disk.name);
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 p-4" data-testid="disk-row">
      <div className="min-w-0 flex-1 basis-72">
        <div className="flex flex-wrap items-center gap-2">
          <HardDrive className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate font-medium">{disk.name}</span>
          {level !== 'normal' && (
            <Badge variant={level === 'critical' ? 'destructive' : 'warning'}>
              <AlertTriangle /> {level === 'critical' ? 'Almost full' : 'Filling up'}
            </Badge>
          )}
          {disk.pinned && (
            <Badge variant="outline">
              <Pin /> Pinned
            </Badge>
          )}
        </div>
        {otherPaths.length > 0 && (
          <div className="mt-1 truncate text-xs text-muted-foreground">
            {disk.label ? 'At' : 'Also at'} {otherPaths.join(', ')}
          </div>
        )}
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
      <div className="w-40">{points && <UsageSparkline points={points} days={HISTORY_DAYS} />}</div>
      {onPin && (
        <Button
          size="icon"
          variant="ghost"
          aria-pressed={disk.pinned}
          aria-label={disk.pinned ? 'Unpin from sidebar' : 'Pin to sidebar'}
          title={disk.pinned ? 'Unpin from sidebar' : 'Pin to sidebar'}
          disabled={pinning}
          onClick={() => onPin(disk, !disk.pinned)}
        >
          {disk.pinned ? <PinOff /> : <Pin />}
        </Button>
      )}
    </div>
  );
}
