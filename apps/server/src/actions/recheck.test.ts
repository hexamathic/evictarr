import { describe, expect, it } from 'vitest';
import { mergeWatch, plexWatch, tautulliWatch, watchChanged, type WatchData } from './recheck.js';

const T1 = 1_700_000_000;
const iso = (unix: number) => new Date(unix * 1000).toISOString();
const cached = (over: Partial<WatchData> = {}): WatchData => ({
  plexViewCount: null,
  plexLastViewedAt: null,
  tautulliPlayCount: null,
  tautulliLastPlayed: null,
  ...over,
});

describe('re-check of a fresh answer against the cache', () => {
  it.each([
    // [case, cached, Plex answer, Tautulli history, merged]
    [
      'never watched, unknown to Tautulli: stays empty',
      cached(),
      {},
      { plays: 0, lastPlayed: null },
      cached(),
    ],
    [
      'never watched, Tautulli knew it with 0 plays: stays 0',
      cached({ tautulliPlayCount: 0 }),
      { viewCount: null },
      { plays: 0, lastPlayed: null },
      cached({ tautulliPlayCount: 0 }),
    ],
    [
      'watched since the sync: counts and dates grow',
      cached({ plexViewCount: 1, tautulliPlayCount: 1 }),
      { viewCount: 2, lastViewedAt: T1 },
      { plays: 3, lastPlayed: T1 },
      cached({
        plexViewCount: 2,
        plexLastViewedAt: iso(T1),
        tautulliPlayCount: 3,
        tautulliLastPlayed: iso(T1),
      }),
    ],
    [
      'first play since the sync on an item that had no counts',
      cached(),
      { viewCount: 1, lastViewedAt: T1 },
      { plays: 1, lastPlayed: T1 },
      cached({
        plexViewCount: 1,
        plexLastViewedAt: iso(T1),
        tautulliPlayCount: 1,
        tautulliLastPlayed: iso(T1),
      }),
    ],
    [
      'a lagging answer never lowers the cache',
      cached({ plexViewCount: 5, tautulliPlayCount: 4, tautulliLastPlayed: iso(T1) }),
      { viewCount: 3 },
      { plays: 0, lastPlayed: null },
      cached({ plexViewCount: 5, tautulliPlayCount: 4, tautulliLastPlayed: iso(T1) }),
    ],
  ])('%s', (_case, before, plex, history, expected) => {
    const merged = mergeWatch(before, { ...plexWatch(plex), ...tautulliWatch(history) });
    expect(merged).toEqual(expected);
    expect(watchChanged(before, merged)).toBe(JSON.stringify(before) !== JSON.stringify(expected));
  });
});
