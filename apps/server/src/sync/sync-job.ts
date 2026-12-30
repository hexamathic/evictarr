import { and, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm';
import { SyncSourceCounts, type SyncStats } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { actionLog, mediaItem } from '../db/schema.js';
import {
  PlexClient,
  RadarrClient,
  SeerrClient,
  SonarrClient,
  TautulliClient,
} from '../integrations/index.js';
import type { SeerrRequest } from '../integrations/seerr/client.js';
import type { TautulliMediaInfoRow } from '../integrations/tautulli/client.js';
import { mediaLock } from '../jobs/media-lock.js';
import { lastRun } from '../jobs/runner.js';
import { enabledServices, storePlexMachineId, type ServiceRow } from '../services/service-repo.js';
import {
  matchMedia,
  type ArrInstanceInput,
  type MediaRecord,
  type PlexSectionInput,
} from './match.js';
import { shrinkProblem, type SourceCounts } from './shrink.js';

export class SyncError extends Error {}

interface FetchedData {
  plex: PlexSectionInput[];
  tautulli: TautulliMediaInfoRow[];
  /** Rows per Tautulli library, for the shrink check. */
  tautulliLibraries: { sectionId: number; name: string; count: number }[];
  /** Per Tautulli service, for the gap lookups (fillAllTautulliGaps). */
  tautulliFetches: TautulliFetch[];
  arr: ArrInstanceInput[];
  /** Per Seerr service; empty when none is enabled (items then get no `facts.seerr`). */
  seerr: SeerrFetch[];
  warnings: string[];
}

interface SeerrFetch {
  serviceId: number;
  name: string;
  requests: SeerrRequest[];
}

const conn = (s: ServiceRow) => ({ url: s.url, apiKey: s.apiKey });

/** Called after each library or instance is fetched, so a long sync shows it is alive. */
type Progress = () => void;
const noProgress: Progress = () => {};

async function fetchPlex(
  db: Db,
  s: ServiceRow,
  progress: Progress,
  warnings: string[],
): Promise<PlexSectionInput[]> {
  const client = new PlexClient(conn(s));
  // Best effort: the machine id is only used for links into Plex Web (media/links.ts), so a
  // failure here must not abort the sync (which would also pause auto-delete).
  const [info, sections] = await Promise.all([
    client.serverInfo().catch(() => null),
    client.getSections(),
  ]);
  if (info) storePlexMachineId(db, s, info.machineIdentifier);
  else
    warnings.push(
      `Plex "${s.name}": could not read its server identity, so links into Plex may be missing`,
    );
  return Promise.all(
    sections.map(async (sec) => {
      const items = await client.getSectionItems(sec.key);
      progress();
      return { sectionId: sec.key, sectionTitle: sec.title, sectionType: sec.type, items };
    }),
  );
}

interface TautulliFetch {
  service: ServiceRow;
  client: TautulliClient;
  rows: TautulliMediaInfoRow[];
  libraries: FetchedData['tautulliLibraries'];
}

async function fetchTautulli(s: ServiceRow, progress: Progress): Promise<TautulliFetch> {
  const client = new TautulliClient(conn(s));
  const libs = (await client.getLibraries()).filter(
    (l) => (l.section_type === 'movie' || l.section_type === 'show') && l.is_active !== 0,
  );
  // Sequential: Tautulli is often on modest hardware and this query is the heaviest one.
  const rows: TautulliMediaInfoRow[] = [];
  const libraries: TautulliFetch['libraries'] = [];
  for (const lib of libs) {
    if (lib.section_id === null) continue;
    // Refresh: without it Tautulli answers from a cache that can be months old (see the client).
    const libRows = await client.getLibraryMediaInfo(lib.section_id, { refresh: true });
    progress();
    rows.push(...libRows);
    libraries.push({ sectionId: lib.section_id, name: lib.section_name, count: libRows.length });
  }
  return { service: s, client, rows, libraries };
}

/**
 * Plex items in a library this Tautulli tracks that have no row in its media info. Without a
 * row they would look never watched however often they are played, so their plays are read
 * from Tautulli's history instead. Pure.
 */
export function tautulliGaps(
  plex: PlexSectionInput[],
  fetched: Pick<TautulliFetch, 'rows' | 'libraries'>,
): { ratingKey: string; type: 'movie' | 'series' }[] {
  const tracked = new Set(fetched.libraries.map((l) => String(l.sectionId)));
  const known = new Set(fetched.rows.map((r) => r.rating_key));
  return plex.flatMap((sec) => {
    const type =
      sec.sectionType === 'movie' ? 'movie' : sec.sectionType === 'show' ? 'series' : null;
    if (!type || !tracked.has(sec.sectionId)) return [];
    return sec.items
      .filter((i) => !known.has(i.ratingKey))
      .map((i) => ({ ratingKey: i.ratingKey, type }));
  });
}

const GAP_CONCURRENCY = 4;

/** Fill the gaps with one get_history lookup per item. A failed lookup fails the sync. */
async function fillTautulliGaps(
  plex: PlexSectionInput[],
  fetched: TautulliFetch,
  progress: Progress,
  warnings: string[],
): Promise<TautulliMediaInfoRow[]> {
  const gaps = tautulliGaps(plex, fetched);
  if (gaps.length === 0) return [];
  const filled: TautulliMediaInfoRow[] = [];
  for (let i = 0; i < gaps.length; i += GAP_CONCURRENCY) {
    const batch = gaps.slice(i, i + GAP_CONCURRENCY);
    const histories = await Promise.all(
      batch.map((g) => fetched.client.getItemHistory(g.ratingKey, g.type)),
    );
    batch.forEach((g, j) => {
      const h = histories[j]!;
      filled.push({ rating_key: g.ratingKey, play_count: h.plays, last_played: h.lastPlayed });
    });
    progress();
  }
  warnings.push(
    `Tautulli "${fetched.service.name}" had no library entry for ${gaps.length} Plex item(s); ` +
      'their plays were read from its history instead',
  );
  return filled;
}

async function fetchArr(s: ServiceRow, progress: Progress): Promise<ArrInstanceInput> {
  const client = s.type === 'sonarr' ? new SonarrClient(conn(s)) : new RadarrClient(conn(s));
  const [tags, profiles] = await Promise.all([client.getTags(), client.getQualityProfiles()]);
  const base = {
    serviceId: s.id,
    serviceName: s.name,
    tags: new Map(tags.map((t) => [t.id, t.label])),
    qualityProfiles: new Map(profiles.map((p) => [p.id, p.name])),
  };
  const result: ArrInstanceInput =
    s.type === 'sonarr'
      ? { ...base, kind: 'sonarr', items: await (client as SonarrClient).getSeries() }
      : { ...base, kind: 'radarr', items: await (client as RadarrClient).getMovies() };
  progress();
  return result;
}

async function fetchSeerr(s: ServiceRow, progress: Progress): Promise<SeerrFetch> {
  const requests = await new SeerrClient(conn(s)).getRequests(progress);
  return { serviceId: s.id, name: s.name, requests };
}

/**
 * Fetch every enabled service. Any failure aborts the whole sync and keeps the previous cache:
 * a partial sync (e.g. Tautulli down) would make items look unwatched, which is exactly the kind
 * of wrong data that must never feed deletion rules.
 */
export async function fetchAll(db: Db, progress: Progress = noProgress): Promise<FetchedData> {
  const services = enabledServices(db);
  if (services.length === 0) throw new SyncError('No services are configured or enabled');

  const plex = services.filter((s) => s.type === 'plex');
  const tautulli = services.filter((s) => s.type === 'tautulli');
  const arrs = services.filter((s) => s.type === 'sonarr' || s.type === 'radarr');
  const seerr = services.filter((s) => s.type === 'seerr');
  const warnings: string[] = [];
  if (plex.length === 0)
    warnings.push('Plex is not configured: every arr item is treated as arr_only');
  if (tautulli.length === 0)
    warnings.push('Tautulli is not configured: watch stats come from Plex only');

  const results = await Promise.allSettled([
    Promise.all(plex.map((s) => fetchPlex(db, s, progress, warnings))).then((r) => r.flat()),
    Promise.all(tautulli.map((s) => fetchTautulli(s, progress))),
    Promise.all(arrs.map((s) => fetchArr(s, progress))),
    // Also all-or-nothing: without its requests every item would look never requested.
    Promise.all(seerr.map((s) => fetchSeerr(s, progress))),
  ]);
  const errors = results.flatMap((r) =>
    r.status === 'rejected' ? [String((r.reason as Error)?.message ?? r.reason)] : [],
  );
  if (errors.length)
    throw new SyncError(`Sync aborted, the cache was not changed: ${errors.join('; ')}`);

  const [p, t, a, o] = results as [
    PromiseFulfilledResult<PlexSectionInput[]>,
    PromiseFulfilledResult<TautulliFetch[]>,
    PromiseFulfilledResult<ArrInstanceInput[]>,
    PromiseFulfilledResult<SeerrFetch[]>,
  ];
  return {
    plex: p.value,
    tautulli: t.value.flatMap((r) => r.rows),
    tautulliFetches: t.value,
    tautulliLibraries: t.value.flatMap((r) => r.libraries),
    arr: a.value,
    seerr: o.value,
    warnings,
  };
}

/**
 * Add the gap rows (see tautulliGaps) to `data`. Needs Plex's items, so it runs after the fetch,
 * and after the shrink check: a library Tautulli suddenly returns (nearly) empty would otherwise
 * mean one lookup per item, under the media lock, for a sync that is then refused anyway. A
 * failed lookup aborts the sync like any other fetch error.
 */
export async function fillAllTautulliGaps(data: FetchedData, progress: Progress = noProgress) {
  try {
    for (const fetched of data.tautulliFetches) {
      data.tautulli.push(...(await fillTautulliGaps(data.plex, fetched, progress, data.warnings)));
    }
  } catch (err) {
    throw new SyncError(
      `Sync aborted, the cache was not changed: ${String((err as Error)?.message ?? err)}`,
    );
  }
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
  /** Progress callback (the job heartbeat). */
  onProgress?: () => void;
}

export async function runSync(db: Db, opts: SyncOptions = {}): Promise<SyncStats> {
  // Fetch and write under the media lock, so a delete can't happen between the two and be undone.
  return mediaLock.run(() => syncLocked(db, opts), opts.onProgress);
}

/**
 * The same, for a caller that already holds the media lock for a longer run: the sync job holds
 * it until its evaluation and job_run result are recorded (decision 53).
 */
export async function runSyncLocked(db: Db, opts: SyncOptions = {}): Promise<SyncStats> {
  if (!mediaLock.busy) throw new Error('runSyncLocked needs the media lock');
  return syncLocked(db, opts);
}

/** Counts per Plex library, Sonarr/Radarr instance and Tautulli library (see shrink.ts). */
export function sourceCounts(data: FetchedData): SourceCounts {
  const counts: SourceCounts = {};
  for (const sec of data.plex) {
    counts[`plex:${sec.sectionId}`] = {
      label: `Plex library "${sec.sectionTitle}"`,
      count: sec.items.length,
    };
  }
  for (const a of data.arr) {
    counts[`arr:${a.serviceId}`] = { label: a.serviceName, count: a.items.length };
  }
  for (const lib of data.tautulliLibraries) {
    counts[`tautulli:${lib.sectionId}`] = {
      label: `Tautulli library "${lib.name}"`,
      count: lib.count,
    };
  }
  for (const o of data.seerr) {
    // Titles (media entries), not requests: clearing one after a delete removes all its
    // requests, declined ones included, so deletedSince can credit exactly one per clear.
    counts[`seerr:${o.serviceId}`] = {
      label: `${o.name} requested titles`,
      count: new Set(o.requests.map((r) => r.media.id)).size,
    };
  }
  return counts;
}

/** Successful real deletes since `since`, counted against the source keys they belonged to. */
function deletedSince(db: Db, since: string): Record<string, number> {
  const rows = db
    .select({ arrServiceId: actionLog.arrServiceId, plexSectionId: mediaItem.plexSectionId })
    .from(actionLog)
    .leftJoin(mediaItem, eq(actionLog.mediaItemId, mediaItem.id))
    .where(
      and(
        eq(actionLog.action, 'delete'),
        eq(actionLog.success, true),
        eq(actionLog.dryRun, false),
        gt(actionLog.ts, since),
      ),
    )
    .all();
  const out: Record<string, number> = {};
  const bump = (k: string) => (out[k] = (out[k] ?? 0) + 1);
  for (const r of rows) {
    if (r.arrServiceId !== null) bump(`arr:${r.arrServiceId}`);
    if (r.plexSectionId) {
      bump(`plex:${r.plexSectionId}`);
      // Tautulli section ids are Plex's.
      bump(`tautulli:${r.plexSectionId}`);
    }
  }
  // Clearing a title from Seerr after a delete removes its media entry (one title in the count).
  const clears = db
    .select({ details: actionLog.details })
    .from(actionLog)
    .where(
      and(
        eq(actionLog.action, 'seerr_clear'),
        eq(actionLog.success, true),
        eq(actionLog.dryRun, false),
        gt(actionLog.ts, since),
      ),
    )
    .all();
  for (const { details } of clears) {
    const serviceId = details?.serviceId;
    if (typeof serviceId === 'number') bump(`seerr:${serviceId}`);
  }
  return out;
}

/**
 * When the last successful sync started fetching, or null if none ran. The sync fetched under
 * the media lock, so every delete logged up to this moment had landed before it fetched, and
 * whatever it saw already reflects them. Not the run's `startedAt`: a sync job's run starts
 * before it waits for the lock, possibly behind a delete (decision 55). Stats from before the
 * field fall back to `startedAt`.
 */
export function lastSyncCutoff(db: Db): string | null {
  const last = lastRun(db, 'sync', 'success');
  if (!last) return null;
  const at = (last.stats as Partial<SyncStats> | null)?.fetchStartedAt;
  return typeof at === 'string' ? at : last.startedAt;
}

function guardAgainstShrink(db: Db, current: SourceCounts) {
  const last = lastRun(db, 'sync', 'success');
  const previous = SyncSourceCounts.safeParse(
    (last?.stats as Record<string, unknown> | null | undefined)?.sources,
  );
  if (!last || !previous.success) return; // first sync, or stats from before per-source counts
  const services = enabledServices(db);
  const hasType = (t: string) => services.some((s) => s.type === t);
  const problem = shrinkProblem(previous.data, current, {
    deletedSince: deletedSince(db, lastSyncCutoff(db) ?? last.startedAt),
    serviceActive: (key) => {
      const [kind, id] = key.split(':');
      if (kind === 'arr' || kind === 'seerr') return services.some((s) => String(s.id) === id);
      return kind === 'plex' || kind === 'tautulli' ? hasType(kind) : false;
    },
  });
  if (problem) throw new SyncError(problem);
}

async function syncLocked(db: Db, opts: SyncOptions): Promise<SyncStats> {
  // The caller holds the media lock: no delete can land from here until the result is recorded.
  const started = Date.now();
  const data = await fetchAll(db, opts.onProgress);
  const sources = sourceCounts(data);
  if (!opts.force) guardAgainstShrink(db, sources);
  await fillAllTautulliGaps(data, opts.onProgress);
  const records = matchMedia({
    ...data,
    seerr: data.seerr.length ? data.seerr.flatMap((o) => o.requests) : null,
  });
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
    sources,
    forced: !!opts.force,
    fetchStartedAt: new Date(started).toISOString(),
    warnings: data.warnings,
  };
}

/**
 * True when deletable items in the cache predate `facts.arrIds` (added for the delete identity
 * check). Those items are refused until the next sync, so a sync runs on start after upgrading.
 */
export function cacheNeedsResync(db: Db): boolean {
  return !!db
    .select({ id: mediaItem.id })
    .from(mediaItem)
    .where(
      and(
        isNull(mediaItem.removedAt),
        isNotNull(mediaItem.arrId),
        sql`json_extract(${mediaItem.facts}, '$.arrIds') IS NULL`,
      ),
    )
    .limit(1)
    .get();
}
