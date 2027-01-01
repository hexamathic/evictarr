import { asc, desc, gte, inArray, lt } from 'drizzle-orm';
import type { DiskHistoryResponse } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { diskSnapshot } from '../db/schema.js';
import { getDiskUsage } from './disk-usage.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** A snapshot is taken at most this often (the scheduler ticks every 5 minutes). */
export const SNAPSHOT_MIN_GAP_MS = 55 * 60 * 1000;
/** Snapshots newer than this stay hourly; older ones are thinned to one per disk per UTC day. */
export const HOURLY_RETENTION_MS = 30 * DAY;

export interface SnapshotRow {
  id: number;
  diskKey: string;
  takenAt: string;
}

/**
 * The snapshots to delete: of those older than 30 days, all but the last one of each disk on each
 * UTC day. Newer ones are all kept.
 */
export function rowsToPrune(rows: SnapshotRow[], now: Date): number[] {
  const cutoff = now.getTime() - HOURLY_RETENTION_MS;
  const keep = new Map<string, SnapshotRow>();
  const old = rows.filter((r) => Date.parse(r.takenAt) < cutoff);
  for (const r of old) {
    const group = `${r.diskKey}\n${new Date(r.takenAt).toISOString().slice(0, 10)}`;
    const kept = keep.get(group);
    const later =
      !kept ||
      Date.parse(r.takenAt) > Date.parse(kept.takenAt) ||
      (Date.parse(r.takenAt) === Date.parse(kept.takenAt) && r.id > kept.id);
    if (later) keep.set(group, r);
  }
  const kept = new Set([...keep.values()].map((r) => r.id));
  return old.filter((r) => !kept.has(r.id)).map((r) => r.id);
}

export type SnapshotResult =
  { recorded: number; pruned: number } | { skipped: 'recent' | 'no-media-disks' };

/**
 * Record the usage of every media or pinned disk (other disks are never stored), at most once per
 * `SNAPSHOT_MIN_GAP_MS`, then thin old rows. Not a job: no job_run row, nothing in action_log.
 */
export async function recordDiskSnapshot(db: Db, now = new Date()): Promise<SnapshotResult> {
  const newest = db
    .select({ takenAt: diskSnapshot.takenAt })
    .from(diskSnapshot)
    .orderBy(desc(diskSnapshot.takenAt))
    .limit(1)
    .get();
  if (newest && now.getTime() - Date.parse(newest.takenAt) < SNAPSHOT_MIN_GAP_MS) {
    return { skipped: 'recent' };
  }
  const { disks } = await getDiskUsage(db);
  const media = disks.filter((d) => d.isMedia || d.pinned);
  if (media.length === 0) return { skipped: 'no-disks' };

  const takenAt = now.toISOString();
  return db.transaction((tx) => {
    tx.insert(diskSnapshot)
      .values(
        media.map((d) => ({
          takenAt,
          diskKey: d.key,
          // The column keeps the display name.
          path: d.name,
          totalBytes: d.totalBytes,
          freeBytes: d.freeBytes,
        })),
      )
      .run();
    const cutoff = new Date(now.getTime() - HOURLY_RETENTION_MS).toISOString();
    const old = tx
      .select({ id: diskSnapshot.id, diskKey: diskSnapshot.diskKey, takenAt: diskSnapshot.takenAt })
      .from(diskSnapshot)
      .where(lt(diskSnapshot.takenAt, cutoff))
      .all();
    const prune = rowsToPrune(old, now);
    for (let i = 0; i < prune.length; i += 500) {
      tx.delete(diskSnapshot)
        .where(inArray(diskSnapshot.id, prune.slice(i, i + 500)))
        .run();
    }
    return { recorded: media.length, pruned: prune.length };
  });
}

/** Stored usage of each disk over the last `days`, oldest point first. */
export function diskHistory(db: Db, days: number, now = new Date()): DiskHistoryResponse {
  const since = new Date(now.getTime() - days * DAY).toISOString();
  const rows = db
    .select()
    .from(diskSnapshot)
    .where(gte(diskSnapshot.takenAt, since))
    .orderBy(asc(diskSnapshot.takenAt), asc(diskSnapshot.id))
    .all();
  const byDisk = new Map<string, DiskHistoryResponse[number]>();
  for (const r of rows) {
    const entry = byDisk.get(r.diskKey) ?? { key: r.diskKey, name: r.path, points: [] };
    entry.name = r.path;
    entry.points.push({ at: r.takenAt, totalBytes: r.totalBytes, freeBytes: r.freeBytes });
    byDisk.set(r.diskKey, entry);
  }
  return [...byDisk.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
