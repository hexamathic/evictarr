import { Link } from '@tanstack/react-router';
import { HardDrive } from 'lucide-react';
import { useDisks } from '@/hooks/disks';
import { formatBytes } from '@/lib/format';
import { UsageBar, diskName } from './disk-usage';

/**
 * Media disks (those holding a Sonarr/Radarr root folder) at the bottom of the sidebar. Renders
 * nothing while loading, on error, or when there are none.
 */
export function DiskWidget() {
  const { data } = useDisks();
  const media = data?.disks.filter((d) => d.isMedia) ?? [];
  if (media.length === 0) return null;
  return (
    <Link
      to="/system/disks"
      aria-label="Media disks: open System > Disks"
      className="mx-2 mb-3 flex flex-col gap-2 rounded-md px-3 py-2 text-xs text-muted-foreground hover:bg-accent"
    >
      <div className="flex items-center gap-2 font-medium [&_svg]:size-3.5">
        <HardDrive /> Disks
      </div>
      {media.map((d) => (
        <div key={d.key} className="flex flex-col gap-1" data-testid="disk-widget-row">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-foreground" title={diskName(d)}>
              {d.label || d.path}
            </span>
            <span className="shrink-0 tabular-nums">{formatBytes(d.freeBytes)} free</span>
          </div>
          <UsageBar disk={d} className="h-1.5" />
        </div>
      ))}
    </Link>
  );
}
