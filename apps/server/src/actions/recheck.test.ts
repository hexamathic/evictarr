import { describe, expect, it } from 'vitest';
import type { FieldSource } from '@evictarr/shared';
import {
  mergeWatch,
  plexWatch,
  sourceCoverageProblem,
  tautulliWatch,
  watchChanged,
  type WatchData,
} from './recheck.js';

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

describe('sourceCoverageProblem: rules that read a disabled source are refused', () => {
  const P = true;
  const T = true;
  it.each<[string, FieldSource[], boolean, boolean, boolean, RegExp | null]>([
    // [case, rule sources, Plex on, Tautulli on, cached Tautulli data, problem]
    ['arr-only rules, both disabled', ['arr', 'media'], !P, !T, false, null],
    ['plex field, Plex on', ['plex'], P, !T, false, null],
    ['plex field, Plex off', ['plex'], !P, T, true, /Plex fields but Plex is disabled/],
    ['tautulli field, both on', ['tautulli'], P, T, true, null],
    ['tautulli field, Plex off, Tautulli on', ['tautulli'], !P, T, true, /only match through Plex/],
    ['tautulli field, Tautulli off', ['tautulli'], P, !T, false, /Tautulli fields but Tautulli/],
    ['watch, both on', ['watch'], P, T, true, null],
    ['watch, both off', ['watch'], !P, !T, false, /Plex is disabled/],
    ['watch, Plex off, Tautulli on', ['watch'], !P, T, true, /only match through Plex/],
    ['watch, Plex off, Tautulli on, no cached data', ['watch'], !P, T, false, /through Plex/],
    ['arr-only rules, Plex off, Tautulli on', ['arr', 'media'], !P, T, false, null],
    ['watch, Tautulli off, never had Tautulli data', ['watch'], P, !T, false, null],
    ['watch, Tautulli off, item has Tautulli data', ['watch'], P, !T, true, /came from Tautulli/],
    ['watch + plex, Plex off', ['watch', 'plex'], !P, T, true, /Plex fields/],
  ])('%s', (_case, sources, plex, tautulli, cachedTautulli, problem) => {
    const got = sourceCoverageProblem({
      sources: new Set(sources),
      plex,
      tautulli,
      seerr: true,
      cachedTautulli,
    });
    if (problem === null) expect(got).toBeNull();
    else expect(got).toMatch(problem);
  });
});

describe('sourceCoverageProblem: Seerr', () => {
  it.each<[string, FieldSource[], boolean, RegExp | null]>([
    ['seerr field, Seerr on', ['seerr'], true, null],
    ['seerr field, Seerr off', ['seerr', 'arr'], false, /Seerr requests but Seerr is disabled/],
    ['no seerr field, Seerr off', ['arr'], false, null],
  ])('%s', (_case, sources, seerr, problem) => {
    const got = sourceCoverageProblem({
      sources: new Set(sources),
      plex: true,
      tautulli: true,
      seerr,
      cachedTautulli: true,
    });
    if (problem === null) expect(got).toBeNull();
    else expect(got).toMatch(problem);
  });
});

describe('sourceCoverageProblem: referenced lists limited to Plex libraries', () => {
  const base = {
    sources: new Set<FieldSource>(['arr']),
    tautulli: true,
    seerr: true,
    cachedTautulli: false,
  };
  it.each([
    ['Plex on', true, true, null],
    [
      'Plex off',
      true,
      false,
      /A list the rules refer to is limited to Plex libraries but Plex is disabled/,
    ],
    ['no Plex scope, Plex off', false, false, null],
  ])('%s', (_name, refersToPlexScope, plex, problem) => {
    const got = sourceCoverageProblem({ ...base, plex, refersToPlexScope });
    if (problem === null) expect(got).toBeNull();
    else expect(got).toMatch(problem);
  });
});
