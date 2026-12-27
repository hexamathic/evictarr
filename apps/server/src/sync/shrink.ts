import { SYNC_SHRINK_ERROR_PREFIX, type SyncSourceCounts } from '@evictarr/shared';

/**
 * Item counts per source, keyed so that each Plex library, Sonarr/Radarr instance and Tautulli
 * library is compared on its own: losing one library must not hide behind the others' totals.
 *   plex:<sectionId>      tautulli:<sectionId>      arr:<serviceId>
 */
export type SourceCounts = SyncSourceCounts;

export interface ShrinkContext {
  /**
   * Items deleted through Evictarr since the last successful sync, per source key. They are
   * expected to be gone, so the user's own cleanup does not trip the check.
   */
  deletedSince?: Record<string, number>;
  /**
   * Whether a key's service is still configured and enabled. A key whose service was removed or
   * disabled on purpose is not compared.
   */
  serviceActive: (key: string) => boolean;
}

const MIN_FOR_HALF_RULE = 10;

/**
 * A source that suddenly returns nothing, or under half of what it returned last time, is far
 * more likely broken (a token that lost library access, an unmounted disk) than right. Writing
 * it would mark those items as removed or unwatched, which then feeds deletion rules.
 * Returns a message for the user, or null when nothing looks wrong.
 */
export function shrinkProblem(
  previous: SourceCounts | null | undefined,
  current: SourceCounts,
  ctx: ShrinkContext,
): string | null {
  if (!previous) return null;
  const problems: string[] = [];
  for (const [key, before] of Object.entries(previous)) {
    if (!ctx.serviceActive(key)) continue;
    const expected = Math.max(0, before.count - (ctx.deletedSince?.[key] ?? 0));
    if (expected === 0) continue;
    const now = current[key]?.count ?? 0;
    if (now === 0 || (expected >= MIN_FOR_HALF_RULE && now < expected / 2)) {
      const what = current[key]?.label ?? before.label;
      problems.push(
        now === 0 && !current[key]
          ? `${what} is missing (${before.count} items last time)`
          : `${what} returned ${now} items, ${before.count} last time`,
      );
    }
  }
  return problems.length
    ? `${SYNC_SHRINK_ERROR_PREFIX}${problems.join('; ')}. The cache was not changed. Check the services, or run the sync anyway if this is expected.`
    : null;
}
