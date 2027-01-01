import type { DiskDto } from '@evictarr/shared';

export interface DiskService {
  id: number;
  name: string;
  type: 'sonarr' | 'radarr';
}

/** What one Sonarr/Radarr instance reported: its mounts and its root folders. */
export interface ServiceDisks {
  service: DiskService;
  diskSpace: { path: string; label?: string | null; freeSpace: number; totalSpace: number }[];
  rootFolders: { path: string }[];
}

/** Drops trailing `/` and `\` (a filesystem root keeps its own: `/`, `C:\`). */
export function normalisePath(path: string): string {
  const raw = path.trim();
  const trimmed = raw.replace(/[\\/]+$/, '');
  if (trimmed === '') return raw.startsWith('/') ? '/' : raw.startsWith('\\') ? '\\' : '';
  return /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed;
}

/** Whether `path` is `mount` or inside it (on a path-segment boundary: `/data` ≠ `/database`). */
export function isUnder(path: string, mount: string): boolean {
  // A root (`/`, `C:\`) already ends on a boundary.
  if (/[\\/]$/.test(mount)) return path.startsWith(mount);
  return path === mount || path.startsWith(`${mount}/`) || path.startsWith(`${mount}\\`);
}

/** The mount holding `path`: the longest one it is under, or null. */
export function mountFor(path: string, mounts: string[]): string | null {
  let best: string | null = null;
  for (const m of mounts) {
    if (isUnder(path, m) && (best === null || m.length > best.length)) best = m;
  }
  return best;
}

export const diskKey = (path: string, totalBytes: number) => `${path}|${totalBytes}`;

/**
 * Merge the mounts seen by several instances into one list of disks. The same disk is the same
 * path with the same total size; when instances disagree on free space, the lowest wins (the
 * cautious reading). A disk holding a root folder of any instance is a media disk. Mounts with no
 * size are dropped (after root folders were matched to them). Media disks first, then by path.
 */
export function mergeDisks(inputs: ServiceDisks[]): DiskDto[] {
  const disks = new Map<string, DiskDto>();
  for (const { service, diskSpace, rootFolders } of inputs) {
    // An empty path would be a prefix of every root folder.
    const all = diskSpace
      .map((d) => ({ ...d, path: normalisePath(d.path) }))
      .filter((d) => d.path !== '');
    // Root folders are matched against every mount, sizeless ones included: a root folder on a
    // stale mount must not fall through to the one above it (often the OS disk).
    const mounts = all.map((d) => d.path);
    const foldersByMount = new Map<string, string[]>();
    for (const rf of rootFolders) {
      const folder = normalisePath(rf.path);
      if (folder === '') continue;
      const mount = mountFor(folder, mounts);
      if (mount === null) continue;
      foldersByMount.set(mount, [...(foldersByMount.get(mount) ?? []), folder]);
    }
    for (const d of all.filter((e) => e.totalSpace > 0)) {
      const key = diskKey(d.path, d.totalSpace);
      const folders = foldersByMount.get(d.path) ?? [];
      const disk = disks.get(key) ?? {
        key,
        path: d.path,
        label: null,
        totalBytes: d.totalSpace,
        freeBytes: d.freeSpace,
        usedBytes: 0,
        isMedia: false,
        rootFolders: [],
        services: [],
      };
      disk.freeBytes = Math.min(disk.freeBytes, d.freeSpace);
      disk.label ??= d.label ? d.label : null;
      disk.isMedia ||= folders.length > 0;
      for (const f of folders) if (!disk.rootFolders.includes(f)) disk.rootFolders.push(f);
      if (!disk.services.some((s) => s.id === service.id)) disk.services.push({ ...service });
      disks.set(key, disk);
    }
  }
  return [...disks.values()]
    .map((d) => ({
      ...d,
      freeBytes: Math.max(0, d.freeBytes),
      usedBytes: Math.max(0, d.totalBytes - Math.max(0, d.freeBytes)),
      rootFolders: [...d.rootFolders].sort(),
    }))
    .sort(
      (a, b) =>
        Number(b.isMedia) - Number(a.isMedia) ||
        (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
        a.totalBytes - b.totalBytes,
    );
}
