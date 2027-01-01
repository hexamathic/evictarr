import { Link } from '@tanstack/react-router';
import { HardDrive } from 'lucide-react';
import { useDisks } from '@/hooks/disks';
import { formatBytes } from '@/lib/format';
import { UsageBar, diskPaths, widgetDisks } from './disk-usage';

/**
 * The pinned disks at the bottom of the sidebar, or the media disks (those holding a Sonarr/Radarr
 * root folder) when none is pinned. Renders nothing while loading, on error, or when there are
 * none.
 */
export function DiskWidget() {
  const { data } = useDisks();
  const disks = widgetDisks(data?.disks ?? []);
  if (disks.length === 0) return null;
  return (
    <Link
      to="/system/disks"
      aria-label="Disks: open System > Disks"
      className="mx-2 mb-3 flex flex-col gap-2 rounded-md px-3 py-2 text-xs text-muted-foreground hover:bg-accent"
    >
      <div className="flex items-center gap-2 font-medium [&_svg]:size-3.5">
        <HardDrive /> Disks
      </div>
      {disks.map((d) => (
        <div key={d.key} className="flex flex-col gap-1" data-testid="disk-widget-row">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-foreground" title={diskPaths(d)}>
              {d.name}
            </span>
            <span className="shrink-0 tabular-nums">{formatBytes(d.freeBytes)} free</span>
          </div>
          <UsageBar disk={d} className="h-1.5" />
        </div>
      ))}
    </Link>
  );
}
