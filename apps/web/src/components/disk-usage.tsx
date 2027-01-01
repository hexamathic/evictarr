import { useState, type MouseEvent } from 'react';
import type { DiskDto, DiskHistoryPoint } from '@evictarr/shared';
import { formatBytes, formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

export type UsageLevel = 'normal' | 'warning' | 'critical';

/** Share of the disk in use, 0–100. */
export const usedPercent = (d: Pick<DiskDto, 'usedBytes' | 'totalBytes'>) =>
  d.totalBytes > 0 ? Math.min(100, Math.max(0, (d.usedBytes / d.totalBytes) * 100)) : 0;

export function usageLevel(percent: number): UsageLevel {
  if (percent >= 95) return 'critical';
  if (percent >= 85) return 'warning';
  return 'normal';
}

const fill: Record<UsageLevel, string> = {
  normal: 'bg-info',
  warning: 'bg-warning',
  critical: 'bg-destructive',
};

/** The disks the sidebar widget shows: the pinned ones, or the media disks when none is pinned. */
export function widgetDisks(disks: DiskDto[]): DiskDto[] {
  const pinned = disks.filter((d) => d.pinned);
  return pinned.length > 0 ? pinned : disks.filter((d) => d.isMedia);
}

/** Every path a disk was seen at, for a tooltip. */
export const diskPaths = (d: Pick<DiskDto, 'name' | 'paths'>) =>
  d.paths.length === 1 && d.paths[0] === d.name ? d.name : `${d.name}: ${d.paths.join(', ')}`;

/** Used / total as a thin meter. Colour follows the level; the level is also written out. */
export function UsageBar({
  disk,
  className,
}: {
  disk: Pick<DiskDto, 'usedBytes' | 'totalBytes' | 'name'>;
  className?: string;
}) {
  const pct = usedPercent(disk);
  const level = usageLevel(pct);
  return (
    <div
      role="meter"
      aria-label={`${disk.name} used space`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      aria-valuetext={`${Math.round(pct)}% used, ${formatBytes(disk.usedBytes)} of ${formatBytes(disk.totalBytes)}`}
      data-level={level}
      className={cn('h-2 w-full overflow-hidden rounded-full bg-muted', className)}
    >
      <div
        className={cn('h-full rounded-full', fill[level])}
        style={{ width: `${Math.max(pct, pct > 0 ? 1 : 0)}%` }}
      />
    </div>
  );
}

const W = 160;
const H = 36;
const PAD = 3;

/**
 * Used space over time as a tiny line. The y range is the data's own (a trend, not a level: the
 * bar shows the level). Hover shows the nearest reading.
 */
export function UsageSparkline({
  points,
  days,
  className,
}: {
  points: DiskHistoryPoint[];
  days: number;
  className?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (points.length < 2) {
    return (
      <div className={cn('text-xs text-muted-foreground', className)}>Not enough history yet</div>
    );
  }
  const used = points.map((p) => Math.max(0, p.totalBytes - p.freeBytes));
  const times = points.map((p) => Date.parse(p.at));
  const [t0, t1] = [times[0]!, times[times.length - 1]!];
  const [lo, hi] = [Math.min(...used), Math.max(...used)];
  const x = (t: number) => PAD + ((t - t0) / Math.max(1, t1 - t0)) * (W - 2 * PAD);
  // A flat line sits in the middle.
  const y = (v: number) => (hi === lo ? H / 2 : PAD + (1 - (v - lo) / (hi - lo)) * (H - 2 * PAD));
  const d = used.map((v, i) => `${i ? 'L' : 'M'}${x(times[i]!).toFixed(1)},${y(v).toFixed(1)}`);
  const first = used[0]!;
  const last = used[used.length - 1]!;
  const label =
    `Used space over the last ${days} days: ${formatBytes(first)} on ` +
    `${formatDateTime(points[0]!.at)}, ${formatBytes(last)} now ` +
    `(low ${formatBytes(lo)}, high ${formatBytes(hi)})`;

  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = t0 + ((e.clientX - box.left) / box.width) * (t1 - t0);
    let best = 0;
    times.forEach((ti, i) => {
      if (Math.abs(ti - t) < Math.abs(times[best]! - t)) best = i;
    });
    setHover(best);
  };
  const shown = hover ?? used.length - 1;

  return (
    <div className={cn('flex flex-col gap-0.5', className)}>
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        className="overflow-visible text-muted-foreground"
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        <path
          d={d.join('')}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
        {hover !== null && (
          <line
            x1={x(times[hover]!)}
            x2={x(times[hover]!)}
            y1={0}
            y2={H}
            className="stroke-border"
            strokeWidth={1}
          />
        )}
        <circle
          cx={x(times[shown]!)}
          cy={y(used[shown]!)}
          r={3}
          className="fill-foreground stroke-card"
          strokeWidth={2}
        />
      </svg>
      <div className="text-[11px] text-muted-foreground tabular-nums" aria-hidden>
        {hover === null
          ? `${days} d: ${signed(last - first)}`
          : `${formatBytes(used[hover]!)} used · ${formatDateTime(points[hover]!.at)}`}
      </div>
    </div>
  );
}

const signed = (delta: number) =>
  delta === 0 ? 'no change' : `${delta > 0 ? '+' : '−'}${formatBytes(Math.abs(delta))}`;
