import type { DiskDto, DiskService, UnplacedRootFolder } from '@evictarr/shared';

export type { DiskService };

/** What one Sonarr/Radarr instance reported: its mounts and its root folders. */
export interface ServiceDisks {
  service: DiskService;
  diskSpace: { path: string; label?: string | null; freeSpace: number; totalSpace: number }[];
  /** `freeSpace` is measured on the folder itself; only Sonarr sends `totalSpace`. */
  rootFolders: { path: string; freeSpace?: number | null; totalSpace?: number | null }[];
}

export interface DiskGrouping {
  disks: DiskDto[];
  unplacedRootFolders: UnplacedRootFolder[];
}

const GiB = 1024 ** 3;

/**
 * How far apart two free-space readings of one disk may be: 0.1 % of the total, at least 1 GiB
 * and at most 10 GiB. The readings come from one parallel fetch, so they are seconds apart; a
 * wider margin (1 % is 450 GB on 45 TB) would merge separate same-size drives and place root
 * folders on the wrong disk.
 */
export const freeTolerance = (totalBytes: number) =>
  Math.min(10 * GiB, Math.max(GiB, totalBytes * 0.001));

/** Same disk: the same total size exactly, and free space within `freeTolerance`. */
export function sameDisk(
  a: { total: number; free: number },
  b: { total: number; free: number },
): boolean {
  return a.total === b.total && Math.abs(a.free - b.free) <= freeTolerance(a.total);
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
  if (mount === '') return false;
  // A root (`/`, `C:\`) already ends on a boundary.
  if (/[\\/]$/.test(mount)) return path.startsWith(mount);
  return path === mount || path.startsWith(`${mount}/`) || path.startsWith(`${mount}\\`);
}

/** The mount holding `path`: the longest one it is under, or null. */
export function mountFor(path: string, mounts: Iterable<string>): string | null {
  let best: string | null = null;
  for (const m of mounts) {
    if (isUnder(path, m) && (best === null || m.length > best.length)) best = m;
  }
  return best;
}

interface Reading {
  path: string;
  total: number;
  free: number;
  label: string | null;
  /** Index of the service in the input, for a stable order. */
  si: number;
  /** Order of the reading in the input, for "first" label. */
  order: number;
}

interface Cluster {
  readings: Reading[];
  folders: { path: string; si: number }[];
}

/** Greedy clustering: sorted by total then free, each reading joins the last cluster or starts one. */
function cluster(readings: Reading[]): Cluster[] {
  const sorted = [...readings].sort(
    (a, b) => a.total - b.total || a.free - b.free || a.order - b.order,
  );
  const clusters: Cluster[] = [];
  for (const r of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && sameDisk(last.readings[0]!, r)) last.readings.push(r);
    else clusters.push({ readings: [r], folders: [] });
  }
  return clusters;
}

const byLengthThenText = (a: string, b: string) =>
  a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/**
 * Group what several instances report into physical disks, and place their root folders.
 *
 * Sonarr and Radarr list mount roots in `/diskspace`, found by a lookup that can fail (in a
 * container it often returns `/` for a network share), and they list the same disk under many
 * paths (`/`, `/config`, `/downloads`). So a disk is the readings with the same total size and
 * nearly the same free space (`sameDisk`), wherever they were seen, and a root folder is placed
 * by its own figures from `/rootfolder` (free space, and on Sonarr the total), never by its path
 * alone: the path only breaks a tie between disks with matching figures. Folders with a total
 * (Sonarr) are placed first, and one no disk matches becomes a disk of its own; folders with free
 * space only (Radarr) are placed after that, so they can land on such a disk too. A folder that
 * matches nothing, or whose tie stays, is returned as unplaced. Free space is the lowest reading (the cautious one).
 */
export function mergeDisks(
  inputs: ServiceDisks[],
  pinned: ReadonlySet<string> = new Set(),
): DiskGrouping {
  let order = 0;
  const readings: Reading[] = inputs.flatMap(({ diskSpace }, si) =>
    diskSpace
      .map((d) => ({
        path: normalisePath(d.path),
        total: d.totalSpace,
        free: Math.max(0, d.freeSpace),
        label: d.label?.trim() ? d.label.trim() : null,
        si,
        order: order++,
      }))
      .filter((r) => r.path !== '' && r.total > 0),
  );
  const clusters = cluster(readings);

  const unplaced: UnplacedRootFolder[] = [];
  const folders = inputs.flatMap(({ service, rootFolders }, si) =>
    rootFolders
      .map((rf) => ({
        path: normalisePath(rf.path),
        free: rf.freeSpace ?? null,
        total: rf.totalSpace ?? null,
        service,
        si,
      }))
      .filter((f) => f.path !== ''),
  );
  type Folder = (typeof folders)[number];

  /** The one disk whose readings match the folder's figures (the path only breaks a tie). */
  const place = (f: Folder & { free: number }): { target: Cluster | null; candidates: number } => {
    const candidates = clusters.filter((c) =>
      c.readings.some(
        (r) =>
          (f.total === null || r.total === f.total) &&
          Math.abs(r.free - f.free) <= freeTolerance(r.total),
      ),
    );
    if (candidates.length <= 1)
      return { target: candidates[0] ?? null, candidates: candidates.length };
    // The tie-break, and only that: the candidate holding the folder's longest-prefix mount.
    const mount = mountFor(
      f.path,
      candidates.flatMap((c) => c.readings.map((r) => r.path)),
    );
    const hits = candidates.filter((c) => c.readings.some((r) => r.path === mount));
    return { target: hits.length === 1 ? hits[0]! : null, candidates: candidates.length };
  };
  const leave = (f: Folder) =>
    unplaced.push({ path: f.path, service: { ...f.service }, freeBytes: f.free });

  // First pass: folders with their own total (Sonarr). One that no disk matches is a disk of its
  // own, so the second pass can place free-only folders (Radarr) on the same volume there.
  const own: Reading[] = [];
  const ownFolders = new Map<Reading, Folder>();
  for (const f of folders) {
    if (f.free === null || f.total === null) continue;
    const { target, candidates } = place({ ...f, free: f.free });
    if (target) target.folders.push({ path: f.path, si: f.si });
    else if (candidates === 0 && f.total > 0) {
      const r: Reading = {
        path: f.path,
        total: f.total,
        free: Math.max(0, f.free),
        label: null,
        si: f.si,
        order: order++,
      };
      own.push(r);
      ownFolders.set(r, f);
    } else leave(f);
  }
  for (const c of cluster(own)) {
    c.folders = c.readings.map((r) => ({ path: ownFolders.get(r)!.path, si: r.si }));
    clusters.push(c);
  }

  // Second pass: folders with free space only, against every disk; missing ones are unplaced.
  for (const f of folders) {
    if (f.free !== null && f.total !== null) continue;
    const target = f.free === null ? null : place({ ...f, free: f.free }).target;
    if (target) target.folders.push({ path: f.path, si: f.si });
    else leave(f);
  }

  const built = clusters.map((c) => {
    const paths = [...new Set(c.readings.map((r) => r.path))].sort();
    const rootFolders = [...new Set(c.folders.map((f) => f.path))].sort();
    const sis = [...new Set([...c.readings.map((r) => r.si), ...c.folders.map((f) => f.si)])].sort(
      (a, b) => a - b,
    );
    const services: DiskService[] = [];
    for (const si of sis) {
      const s = inputs[si]!.service;
      if (!services.some((x) => x.id === s.id)) services.push({ ...s });
    }
    const label =
      [...c.readings].sort((a, b) => a.order - b.order).find((r) => r.label)?.label ?? null;
    // The path each root folder sits under most closely (`/mnt/media` rather than `/`).
    const holding = rootFolders
      .map((f) => mountFor(f, paths))
      .filter((p): p is string => p !== null);
    const name = label ?? [...(holding.length ? holding : paths)].sort(byLengthThenText)[0]!;
    const totalBytes = c.readings[0]!.total;
    const freeBytes = Math.min(...c.readings.map((r) => r.free));
    return {
      name,
      label,
      paths,
      totalBytes,
      freeBytes,
      usedBytes: Math.max(0, totalBytes - freeBytes),
      isMedia: rootFolders.length > 0,
      rootFolders,
      services,
    };
  });

  const sizeCount = new Map<number, number>();
  for (const d of built) sizeCount.set(d.totalBytes, (sizeCount.get(d.totalBytes) ?? 0) + 1);
  // Suffixes follow a stable order, not free space: two same-size, same-name disks must keep
  // their keys (and with them pins and history) when their free space crosses over.
  const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const stable = [...built].sort(
    (a, b) =>
      a.totalBytes - b.totalBytes ||
      text(a.name, b.name) ||
      text(a.paths.join('\0'), b.paths.join('\0')) ||
      text(a.services.map((x) => x.id).join(','), b.services.map((x) => x.id).join(',')),
  );
  const used = new Set<string>();
  const disks: DiskDto[] = stable.map((d) => {
    let key =
      sizeCount.get(d.totalBytes)! > 1 ? `disk:${d.totalBytes}:${d.name}` : `disk:${d.totalBytes}`;
    for (let n = 2; used.has(key); n++) key = `disk:${d.totalBytes}:${d.name}:${n}`;
    used.add(key);
    return { key, ...d, pinned: pinned.has(key) };
  });

  disks.sort(
    (a, b) =>
      Number(b.isMedia) - Number(a.isMedia) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
      (a.key < b.key ? -1 : 1),
  );
  return { disks, unplacedRootFolders: unplaced };
}
