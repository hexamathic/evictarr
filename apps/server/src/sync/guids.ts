export interface ExternalIds {
  tmdbId: number | null;
  tvdbId: number | null;
  imdbId: string | null;
}

const toInt = (v: string | undefined): number | null => {
  if (!v) return null;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const imdbPattern = /^tt\d+$/;

/**
 * Extract tmdb/tvdb/imdb ids from Plex GUIDs.
 * - New agents: `Guid: [{ id: 'tmdb://27205' }, { id: 'tvdb://81189' }, { id: 'imdb://tt1375666' }]`
 * - Legacy agents (primary `guid` only): `com.plexapp.agents.imdb://tt0133093?lang=en`,
 *   `com.plexapp.agents.themoviedb://603?lang=en`, `com.plexapp.agents.thetvdb://81189/1/1?lang=en`
 *   and the HAMA/XBMCnfo variants that embed `tvdb-81189` or `tmdb-603`.
 */
export function parsePlexGuids(
  guid: string | undefined,
  guids: { id: string }[] = [],
): ExternalIds {
  const ids: ExternalIds = { tmdbId: null, tvdbId: null, imdbId: null };

  for (const { id } of guids) {
    const [scheme, rest] = id.split('://');
    if (!rest) continue;
    if (scheme === 'tmdb') ids.tmdbId ??= toInt(rest);
    else if (scheme === 'tvdb') ids.tvdbId ??= toInt(rest);
    else if (scheme === 'imdb' && imdbPattern.test(rest)) ids.imdbId ??= rest;
  }

  if (guid) {
    const m = /^([a-z0-9.]+):\/\/([^?/]+)/i.exec(guid);
    const agent = m?.[1]?.toLowerCase() ?? '';
    const value = m?.[2] ?? '';
    if (agent.endsWith('.imdb') && imdbPattern.test(value)) ids.imdbId ??= value;
    else if (agent.endsWith('.themoviedb')) ids.tmdbId ??= toInt(value);
    else if (agent.endsWith('.thetvdb')) ids.tvdbId ??= toInt(value);
    // HAMA / other agents: "com.plexapp.agents.hama://tvdb-81189" etc.
    const embedded = /\b(tvdb|tmdb|imdb)[-_](tt\d+|\d+)/i.exec(guid);
    if (embedded) {
      const kind = embedded[1]!.toLowerCase();
      const v = embedded[2]!;
      if (kind === 'tvdb') ids.tvdbId ??= toInt(v);
      else if (kind === 'tmdb') ids.tmdbId ??= toInt(v);
      else if (imdbPattern.test(v)) ids.imdbId ??= v;
    }
    // Anything else that embeds an IMDb id, e.g. "com.plexapp.agents.xbmcnfo://tt0133093".
    ids.imdbId ??= /\b(tt\d{5,})\b/.exec(guid)?.[1] ?? null;
  }
  return ids;
}
