import type { DisksResponse, DiskServiceError } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { IntegrationError, RadarrClient, SonarrClient } from '../integrations/index.js';
import { enabledServices, type ServiceRow } from '../services/service-repo.js';
import { getSetting } from '../settings.js';
import { mergeDisks, type ServiceDisks } from './merge.js';

export const DISK_USAGE_TTL_MS = 60_000;

/** What the instances answered. Pins are applied per request, so a pin shows at once. */
interface Fetched {
  inputs: ServiceDisks[];
  errors: DiskServiceError[];
  fetchedAt: string;
}

interface CacheEntry {
  at: number;
  result: Promise<Fetched>;
}

/** Per database, so each test context (and the app) has its own. */
const cache = new WeakMap<Db, CacheEntry>();

/** Forget the cached answer, e.g. after a service was added, changed or removed. */
export function clearDiskUsageCache(db: Db): void {
  cache.delete(db);
}

async function fetchService(s: ServiceRow): Promise<ServiceDisks> {
  const conn = { url: s.url, apiKey: s.apiKey };
  const client = s.type === 'sonarr' ? new SonarrClient(conn) : new RadarrClient(conn);
  const [diskSpace, rootFolders] = await Promise.all([
    client.getDiskSpace(),
    client.getRootFolders(),
  ]);
  return {
    service: { id: s.id, name: s.name, type: s.type as 'sonarr' | 'radarr' },
    diskSpace,
    rootFolders,
  };
}

async function fetchDiskUsage(db: Db): Promise<Fetched> {
  const services = [...enabledServices(db, 'sonarr'), ...enabledServices(db, 'radarr')];
  const settled = await Promise.allSettled(services.map(fetchService));
  const inputs: ServiceDisks[] = [];
  const errors: DiskServiceError[] = [];
  settled.forEach((r, i) => {
    const s = services[i]!;
    if (r.status === 'fulfilled') inputs.push(r.value);
    else
      errors.push({
        serviceId: s.id,
        serviceName: s.name,
        // IntegrationError messages never include keys; anything else is not shown as is.
        message:
          r.reason instanceof IntegrationError
            ? r.reason.message
            : 'Unexpected error reading disks',
      });
  });
  return { inputs, errors, fetchedAt: new Date().toISOString() };
}

function fetchCached(db: Db, maxAgeMs: number): Promise<Fetched> {
  const hit = cache.get(db);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.result;
  const result = fetchDiskUsage(db);
  const entry = { at: Date.now(), result };
  cache.set(db, entry);
  // Never cache a failure (fetchDiskUsage only rejects on a programming or DB error).
  result.catch(() => {
    if (cache.get(db) === entry) cache.delete(db);
  });
  return result;
}

/**
 * Disks seen by every enabled Sonarr/Radarr instance, grouped into physical disks (see merge.ts),
 * with `pinned` from the `disks.pinned` setting. A failing instance becomes an entry in `errors`;
 * the others are still shown. The instances' answers are cached for `maxAgeMs`, and concurrent
 * callers share one fetch.
 */
export async function getDiskUsage(
  db: Db,
  { maxAgeMs = DISK_USAGE_TTL_MS }: { maxAgeMs?: number } = {},
): Promise<DisksResponse> {
  const { inputs, errors, fetchedAt } = await fetchCached(db, maxAgeMs);
  const { disks, unplacedRootFolders } = mergeDisks(
    inputs,
    new Set(getSetting(db, 'disks.pinned')),
  );
  return { disks, unplacedRootFolders, errors, fetchedAt };
}
