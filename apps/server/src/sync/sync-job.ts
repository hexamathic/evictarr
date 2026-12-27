import { eq } from 'drizzle-orm';
import { SYNC_SHRINK_ERROR_PREFIX, type SyncStats } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { mediaItem } from '../db/schema.js';
import { PlexClient, RadarrClient, SonarrClient, TautulliClient } from '../integrations/index.js';
import type { TautulliMediaInfoRow } from '../integrations/tautulli/client.js';
import { mediaLock } from '../jobs/media-lock.js';
import { lastRun } from '../jobs/runner.js';
import { enabledServices, type ServiceRow } from '../services/service-repo.js';
import {
  matchMedia,
  type ArrInstanceInput,
  type MediaRecord,
  type PlexSectionInput,
} from './match.js';

export class SyncError extends Error {}

interface FetchedData {
  plex: PlexSectionInput[];
  tautulli: TautulliMediaInfoRow[];
  arr: ArrInstanceInput[];
  warnings: string[];
}

const conn = (s: ServiceRow) => ({ url: s.url, apiKey: s.apiKey });

async function fetchPlex(s: ServiceRow): Promise<PlexSectionInput[]> {
  const client = new PlexClient(conn(s));
  const sections = await client.getSections();
  return Promise.all(
    sections.map(async (sec) => ({
      sectionId: sec.key,
      sectionTitle: sec.title,
      sectionType: sec.type,
      items: await client.getSectionItems(sec.key),
    })),
  );
}

async function fetchTautulli(s: ServiceRow): Promise<TautulliMediaInfoRow[]> {
  const client = new TautulliClient(conn(s));
  const libs = (await client.getLibraries()).filter(
    (l) => (l.section_type === 'movie' || l.section_type === 'show') && l.is_active !== 0,
  );
  // Sequential: Tautulli is often on modest hardware and this query is the heaviest one.
  const rows: TautulliMediaInfoRow[] = [];
  for (const lib of libs) {
    if (lib.section_id === null) continue;
    rows.push(...(await client.getLibraryMediaInfo(lib.section_id)));
  }
  return rows;
}

async function fetchArr(s: ServiceRow): Promise<ArrInstanceInput> {
  const client = s.type === 'sonarr' ? new SonarrClient(conn(s)) : new RadarrClient(conn(s));
  const [tags, profiles] = await Promise.all([client.getTags(), client.getQualityProfiles()]);
  const base = {
    serviceId: s.id,
    serviceName: s.name,
    tags: new Map(tags.map((t) => [t.id, t.label])),
    qualityProfiles: new Map(profiles.map((p) => [p.id, p.name])),
  };
  return s.type === 'sonarr'
    ? { ...base, kind: 'sonarr', items: await (client as SonarrClient).getSeries() }
    : { ...base, kind: 'radarr', items: await (client as RadarrClient).getMovies() };
}

/**
 * Fetch every enabled service. Any failure aborts the whole sync and keeps the previous cache:
 * a partial sync (e.g. Tautulli down) would make items look unwatched, which is exactly the kind
 * of wrong data that must never feed deletion rules.
 */
export async function fetchAll(db: Db): Promise<FetchedData> {
  const services = enabledServices(db);
  if (services.length === 0) throw new SyncError('No services are configured or enabled');

  const plex = services.filter((s) => s.type === 'plex');
  const tautulli = services.filter((s) => s.type === 'tautulli');
  const arrs = services.filter((s) => s.type === 'sonarr' || s.type === 'radarr');
  const warnings: string[] = [];
  if (plex.length === 0)
    warnings.push('Plex is not configured: every arr item is treated as arr_only');
  if (tautulli.length === 0)
    warnings.push('Tautulli is not configured: watch stats come from Plex only');

  const results = await Promise.allSettled([
    Promise.all(plex.map(fetchPlex)).then((r) => r.flat()),
    Promise.all(tautulli.map(fetchTautulli)).then((r) => r.flat()),
    Promise.all(arrs.map(fetchArr)),
  ]);
  const errors = results.flatMap((r) =>
    r.status === 'rejected' ? [String((r.reason as Error)?.message ?? r.reason)] : [],
  );
  if (errors.length)
    throw new SyncError(`Sync aborted, the cache was not changed: ${errors.join('; ')}`);

  const [p, t, a] = results as [
    PromiseFulfilledResult<PlexSectionInput[]>,
    PromiseFulfilledResult<TautulliMediaInfoRow[]>,
    PromiseFulfilledResult<ArrInstanceInput[]>,
  ];
  return { plex: p.value, tautulli: t.value, arr: a.value, warnings };
}

const eqId = (id: number) => eq(mediaItem.id, id);

const arrKeyOf = (r: { arrServiceId: number | null; arrId: number | null }) =>
  r.arrServiceId !== null && r.arrId !== null ? `${r.arrServiceId}:${r.arrId}` : null;

/**
 * Upsert records into media_item in one transaction.
 * Identity: Plex ratingKey first, then the arr item (so an item keeps its id, list memberships
 * and history when it moves between "arr_only" and "in Plex", or Plex re-keys it).
 * Rows not seen in this sync get `removedAt`; rows that come back have it cleared.
 */
export function upsertMedia(db: Db, records: MediaRecord[], now = new Date().toISOString()) {
  return db.transaction((tx) => {
    const existing = tx.select().from(mediaItem).all();
    const byRating = new Map(
      existing.filter((r) => r.plexRatingKey).map((r) => [r.plexRatingKey!, r]),
    );
    const byArr = new Map<string, (typeof existing)[number][]>();
    for (const r of existing) {
      const k = arrKeyOf(r);
      if (k) byArr.set(k, [...(byArr.get(k) ?? []), r]);
    }

    const seen = new Set<number>();
    let inserted = 0;
    let updated = 0;

    // Plex-keyed records first so they claim their rows before arr-only records look by arr key.
    const ordered = [...records].sort(
      (a, b) => Number(!a.plexRatingKey) - Number(!b.plexRatingKey),
    );
    const ratingKeysInSync = new Set(records.map((r) => r.plexRatingKey).filter(Boolean));
    for (const rec of ordered) {
      let row = rec.plexRatingKey ? byRating.get(rec.plexRatingKey) : undefined;
      if (row && seen.has(row.id)) row = undefined;
      if (!row) {
        const k = arrKeyOf(rec);
        row = k
          ? byArr.get(k)?.find(
              (r) =>
                !seen.has(r.id) &&
                // Don't take over a row that is still a (different) Plex item in this sync.
                (r.plexRatingKey === null || !ratingKeysInSync.has(r.plexRatingKey)),
            )
          : undefined;
      }
      const values = { ...rec, lastSyncedAt: now, removedAt: null };
      if (row) {
        tx.update(mediaItem).set(values).where(eqId(row.id)).run();
        seen.add(row.id);
        updated++;
      } else {
        const ins = tx
          .insert(mediaItem)
          .values({ ...values, firstSeenAt: now })
          .returning({ id: mediaItem.id })
          .get();
        seen.add(ins.id);
        inserted++;
      }
    }

    let removed = 0;
    for (const r of existing) {
      if (seen.has(r.id) || r.removedAt) continue;
      tx.update(mediaItem)
        // Clear the ratingKey so a future item with the same key cannot collide with it.
        .set({ removedAt: now, plexRatingKey: null })
        .where(eqId(r.id))
        .run();
      removed++;
    }
    return { inserted, updated, removed };
  });
}

export interface SyncOptions {
  /** Accept sources that returned far fewer items than the last successful sync. */
  force?: boolean;
}

export async function runSync(db: Db, opts: SyncOptions = {}): Promise<SyncStats> {
  // Fetch and write under the media lock, so a delete can't happen between the two and be undone.
  return mediaLock.run(() => syncLocked(db, opts));
}

/** Counts per source that are compared with the last successful sync. */
const sourceCounts = (data: FetchedData) => ({
  plexItems: data.plex.reduce((n, s) => n + s.items.length, 0),
  arrItems: data.arr.reduce((n, a) => n + a.items.length, 0),
  tautulliRows: data.tautulli.length,
});
const sourceLabels: Record<keyof ReturnType<typeof sourceCounts>, string> = {
  plexItems: 'Plex',
  arrItems: 'Sonarr/Radarr',
  tautulliRows: 'Tautulli',
};

/**
 * A source that suddenly returns nothing or under half of what it returned last time is far more
 * likely broken (a token that lost library access, an unmounted disk) than right. Writing it
 * would mark most of the library as removed or unwatched, which then feeds deletion rules.
 */
export function shrinkProblem(
  previous: Partial<Record<string, unknown>> | null | undefined,
  current: ReturnType<typeof sourceCounts>,
): string | null {
  if (!previous) return null;
  const problems: string[] = [];
  for (const key of Object.keys(current) as (keyof typeof current)[]) {
    const before = typeof previous[key] === 'number' ? (previous[key] as number) : null;
    const now = current[key];
    if (before === null || before === 0) continue;
    if (now === 0 || (before >= 10 && now < before / 2)) {
      problems.push(`${sourceLabels[key]} returned ${now} items, ${before} last time`);
    }
  }
  return problems.length
    ? `${SYNC_SHRINK_ERROR_PREFIX}${problems.join('; ')}. The cache was not changed. Check the services, or run the sync anyway if this is expected.`
    : null;
}

async function syncLocked(db: Db, opts: SyncOptions): Promise<SyncStats> {
  const started = Date.now();
  const data = await fetchAll(db);
  if (!opts.force) {
    const problem = shrinkProblem(lastRun(db, 'sync', 'success')?.stats, sourceCounts(data));
    if (problem) throw new SyncError(problem);
  }
  const records = matchMedia(data);
  const { removed } = upsertMedia(db, records);
  const count = (s: MediaRecord['matchStatus']) =>
    records.filter((r) => r.matchStatus === s).length;
  return {
    durationMs: Date.now() - started,
    plexItems: data.plex.reduce((n, s) => n + s.items.length, 0),
    arrItems: data.arr.reduce((n, a) => n + a.items.length, 0),
    tautulliRows: data.tautulli.length,
    matched: count('matched'),
    unmatched: count('unmatched'),
    ambiguous: count('ambiguous'),
    arrOnly: count('arr_only'),
    removed,
    warnings: data.warnings,
  };
}
