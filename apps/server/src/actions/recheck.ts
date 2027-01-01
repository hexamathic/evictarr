import { eq } from 'drizzle-orm';
import {
  evaluate,
  listRefIssues,
  referencedListIds,
  ruleSources,
  type FieldSource,
} from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { mediaItem, type list } from '../db/schema.js';
import { IntegrationError, PlexClient, TautulliClient } from '../integrations/index.js';
import { unixToIso } from '../integrations/http.js';
import { inListScope } from '../lists/evaluate-list.js';
import { listResolver } from '../lists/refs.js';
import { toRuleSubject } from '../media/subject.js';
import { enabledServices } from '../services/service-repo.js';

type MediaRow = typeof mediaItem.$inferSelect;
type ListRow = typeof list.$inferSelect;

/** The watch columns the fresh re-check can update. */
export interface WatchData {
  plexViewCount: number | null;
  plexLastViewedAt: string | null;
  tautulliPlayCount: number | null;
  tautulliLastPlayed: string | null;
}

/**
 * Fresh values; undefined = that source was not asked, null = it has no value (never watched).
 * Either way the cached value is kept (see mergeWatch).
 */
export type FreshWatch = Partial<WatchData>;

/**
 * Plex's answer as watch data. Plex leaves viewCount out for unwatched items; that stays null
 * (as the sync stores it), so an `isEmpty` rule still matches. Pure.
 */
export function plexWatch(meta: {
  viewCount?: number | null;
  lastViewedAt?: number | null;
}): FreshWatch {
  return {
    plexViewCount: meta.viewCount ?? null,
    plexLastViewedAt: unixToIso(meta.lastViewedAt),
  };
}

/**
 * Tautulli's history as watch data. No rows means no plays to report: the count stays as cached
 * (null if Tautulli did not know the item at the last sync, 0 if it did), never turned into a
 * new 0. Pure.
 */
export function tautulliWatch(history: { plays: number; lastPlayed: number | null }): FreshWatch {
  return {
    tautulliPlayCount: history.plays > 0 ? history.plays : null,
    tautulliLastPlayed: unixToIso(history.lastPlayed),
  };
}

/** The higher play count and the later play of two Tautulli lookups. Pure. */
export function combineHistory(
  a: { plays: number; lastPlayed: number | null },
  b: { plays: number; lastPlayed: number | null },
): { plays: number; lastPlayed: number | null } {
  const dates = [a.lastPlayed, b.lastPlayed].filter((d): d is number => d !== null);
  return {
    plays: Math.max(a.plays, b.plays),
    lastPlayed: dates.length ? Math.max(...dates) : null,
  };
}

const laterIso = (a: string | null, b: string | null | undefined) =>
  b === undefined || b === null ? a : a === null || b > a ? b : a;
const higher = (a: number | null, b: number | null | undefined) =>
  b === undefined || b === null ? a : a === null ? b : Math.max(a, b);

/**
 * Combine cached and fresh watch data. Plays and dates only ever grow, so each field takes the
 * later date / higher count: a play the cache missed is never hidden by an older or partial
 * fresh value (which would make the item look less watched). Pure.
 */
export function mergeWatch(cached: WatchData, fresh: FreshWatch): WatchData {
  return {
    plexViewCount: higher(cached.plexViewCount, fresh.plexViewCount),
    plexLastViewedAt: laterIso(cached.plexLastViewedAt, fresh.plexLastViewedAt),
    tautulliPlayCount: higher(cached.tautulliPlayCount, fresh.tautulliPlayCount),
    tautulliLastPlayed: laterIso(cached.tautulliLastPlayed, fresh.tautulliLastPlayed),
  };
}

const watchKeys = [
  'plexViewCount',
  'plexLastViewedAt',
  'tautulliPlayCount',
  'tautulliLastPlayed',
] as const satisfies readonly (keyof WatchData)[];

export const watchChanged = (a: WatchData, b: WatchData) => watchKeys.some((k) => a[k] !== b[k]);

export class RecheckError extends Error {}

/**
 * Ask Plex and Tautulli about one item right now (Plex once; Tautulli by ratingKey and by title). Items without a Plex
 * ratingKey (only in Sonarr/Radarr) have no watch data anywhere, so nothing is fetched. Any error
 * is thrown: the caller skips the item rather than delete on old data. An item that is in Plex
 * but has neither Plex nor Tautulli enabled to ask is refused too (fail closed): its watch data
 * could only come from the cache.
 */
export async function fetchFreshWatch(db: Db, row: MediaRow): Promise<FreshWatch> {
  const key = row.plexRatingKey;
  if (!key) return {};
  const [plex] = enabledServices(db, 'plex');
  const [tautulli] = enabledServices(db, 'tautulli');
  if (!plex && !tautulli) {
    throw new RecheckError(
      'Plex and Tautulli are both disabled, so the watch history cannot be re-checked; it was skipped',
    );
  }
  const fresh: FreshWatch = {};
  try {
    if (plex) {
      const meta = await new PlexClient({ url: plex.url, apiKey: plex.apiKey }).getMetadata(key);
      if (!meta) throw new RecheckError('Plex no longer has this item; run a sync first');
      Object.assign(fresh, plexWatch(meta));
    }
    if (tautulli) {
      const client = new TautulliClient({ url: tautulli.url, apiKey: tautulli.apiKey });
      // By ratingKey, and by title for plays recorded under an older ratingKey (decision 63).
      const byKey = await client.getItemHistory(key, row.type);
      const byTitle = await client.getTitleHistory(row.title, row.type, row.year);
      Object.assign(fresh, tautulliWatch(combineHistory(byKey, byTitle)));
    }
  } catch (err) {
    if (err instanceof RecheckError) throw err;
    // IntegrationError messages never contain keys or URLs with keys.
    const reason = err instanceof IntegrationError ? err.message : 'unexpected error';
    throw new RecheckError(`Could not re-check the watch history (${reason}), so it was skipped`);
  }
  return fresh;
}

/**
 * Why the list's rules cannot be re-checked with the sources that are enabled, or null. Pure.
 * Whatever a rule reads from a disabled source can only come from the cache (or be empty, and
 * `isEmpty` would then match everything), so the item is refused (fail closed):
 * - `plex.*` fields need Plex, `tautulli.*` fields need Tautulli, whether or not the item is in
 *   Plex (with Plex disabled, a sync makes every item arr_only and its Plex fields empty);
 * - `tautulli.*` and `watch.*` fields also need Plex: Tautulli rows are matched to items through
 *   their Plex ratingKey, so with Plex disabled a sync leaves every item without a ratingKey and
 *   without Tautulli data, and the re-check has nothing to ask Tautulli about (decision 54);
 * - `watch.*` fields also need Tautulli when the item has Tautulli data from an earlier sync:
 *   Tautulli sees every user, while Plex only sees the token owner's plays, so Plex alone could
 *   miss a play the rules rely on. A setup that never had Tautulli (no Tautulli data) is judged
 *   on Plex alone, as its syncs are.
 * - `seerr.*` fields need Seerr. Requests are not re-fetched per item (watching never changes
 *   them), but with Seerr disabled the cached ones may be out of date.
 * - a list the rules refer to ("in list", recursively) that is limited to Plex libraries needs
 *   Plex: with Plex disabled, a sync leaves every item without a Plex section, so the item looks
 *   outside that list, and "not in list" would match everything in it (decision 69).
 */
export function sourceCoverageProblem(input: {
  sources: ReadonlySet<FieldSource>;
  plex: boolean;
  tautulli: boolean;
  seerr: boolean;
  /** The item has Tautulli watch data in the cache (a play count, even 0, or a date). */
  cachedTautulli: boolean;
  /** A list the rules refer to (recursively) is limited to Plex libraries. */
  refersToPlexScope?: boolean;
}): string | null {
  const { sources, plex, tautulli } = input;
  const skipped = 'so it cannot be re-checked with fresh data; it was skipped';
  if (input.refersToPlexScope && !plex) {
    return `A list the rules refer to is limited to Plex libraries but Plex is disabled, so it cannot be re-checked; it was skipped`;
  }
  if (sources.has('plex') && !plex)
    return `The list's rules use Plex fields but Plex is disabled, ${skipped}`;
  if ((sources.has('tautulli') || sources.has('watch')) && !plex) {
    return `The list's rules use watch history, which Tautulli can only match through Plex, but Plex is disabled, ${skipped}`;
  }
  if (sources.has('tautulli') && !tautulli) {
    return `The list's rules use Tautulli fields but Tautulli is disabled, ${skipped}`;
  }
  if (sources.has('seerr') && !input.seerr) {
    return `The list's rules use Seerr requests but Seerr is disabled, so they may be out of date; it was skipped`;
  }
  if (sources.has('watch') && !tautulli && input.cachedTautulli) {
    return `The list's rules use watch history, which came from Tautulli at the last sync, but Tautulli is disabled (Plex only sees its own account's plays), ${skipped}`;
  }
  return null;
}

export interface RecheckOutcome {
  /** Why the item must not be deleted, or null if it still matches. */
  problem: string | null;
  /** True when the fresh data differed from the cache (and the cache was updated). */
  updated: boolean;
}

/**
 * The fresh re-check before an automatic delete: fetch the item's watch data now, store it in
 * the cache if it changed (so the list's next evaluation sees it too), and evaluate the list's
 * rules against the updated item. "In list" conditions are evaluated with the referenced lists'
 * current scope and rules (read now), and their fields count for the source coverage; a broken
 * reference (missing list, other media type, loop, too deep) refuses the item (decision 69).
 */
export async function recheckItem(
  db: Db,
  listRow: ListRow,
  row: MediaRow,
  now = Date.now(),
): Promise<RecheckOutcome> {
  const resolve = listResolver(db);
  const [refIssue] = listRefIssues(listRow.rules, {
    selfId: listRow.id,
    mediaType: listRow.mediaType,
    resolve,
  });
  if (refIssue) {
    return {
      problem: `The list's rules refer to other lists that cannot be used (${refIssue}), so it was skipped`,
      updated: false,
    };
  }
  const coverage = sourceCoverageProblem({
    sources: ruleSources(listRow.rules, resolve),
    plex: enabledServices(db, 'plex').length > 0,
    tautulli: enabledServices(db, 'tautulli').length > 0,
    seerr: enabledServices(db, 'seerr').length > 0,
    cachedTautulli: row.tautulliPlayCount !== null || row.tautulliLastPlayed !== null,
    refersToPlexScope: [...referencedListIds(listRow.rules, resolve)].some(
      (id) => (resolve(id)?.scope.plexSectionIds ?? []).length > 0,
    ),
  });
  if (coverage) return { problem: coverage, updated: false };
  let fresh: FreshWatch;
  try {
    fresh = await fetchFreshWatch(db, row);
  } catch (err) {
    return { problem: (err as Error).message, updated: false };
  }
  const merged = mergeWatch(row, fresh);
  const updated = watchChanged(row, merged);
  if (updated) db.update(mediaItem).set(merged).where(eq(mediaItem.id, row.id)).run();
  const current = { ...row, ...merged };
  if (!inListScope(listRow, current)) {
    return { problem: 'No longer within the list’s libraries or instances', updated };
  }
  const opts = { resolve, mediaType: listRow.mediaType, listId: listRow.id };
  if (!evaluate(listRow.rules, toRuleSubject(current), now, opts)) {
    return {
      problem: updated
        ? 'No longer matches the list rules with fresh Tautulli/Plex data (watched since the last sync)'
        : 'No longer matches the list rules',
      updated,
    };
  }
  return { problem: null, updated };
}
