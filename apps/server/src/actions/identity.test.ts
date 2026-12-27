import { describe, expect, it } from 'vitest';
import { identityProblem } from './delete.js';

const movie = (
  facts: Record<string, unknown>,
  arrPath: string | null = '/movies/Inception (2010)',
) => ({
  type: 'movie' as const,
  arrId: 1,
  arrPath,
  facts,
});
const series = (facts: Record<string, unknown>) => ({
  type: 'series' as const,
  arrId: 2,
  arrPath: '/tv/The Wire',
  facts,
});
const inception = {
  title: 'Inception',
  tmdbId: 27205,
  imdbId: 'tt1375666',
  path: '/movies/Inception (2010)',
};

describe('identityProblem', () => {
  it.each([
    [
      'same tmdb id and path',
      movie({ arrIds: { tmdbId: 27205, imdbId: 'tt1375666' } }),
      inception,
      null,
    ],
    [
      'path differs only in slashes and case',
      movie({ arrIds: { tmdbId: 27205 } }, '/Movies/Inception (2010)/'),
      inception,
      null,
    ],
    [
      'imdb-only ids (e.g. matched through the imdb fallback)',
      movie({ arrIds: { tmdbId: null, imdbId: 'tt1375666' } }),
      { ...inception, tmdbId: undefined },
      null,
    ],
    [
      'different tmdb id',
      movie({ arrIds: { tmdbId: 27205 } }),
      { ...inception, title: 'Other', tmdbId: 1 },
      /is now "Other" \(tmdbId 1\), not tmdbId 27205/,
    ],
    ['no ids from the last sync (fails closed)', movie({}), inception, /no ids from the last sync/],
    [
      'no usable id at all (fails closed)',
      movie({ arrIds: { tmdbId: null, imdbId: null } }),
      inception,
      /no tmdb\/tvdb\/imdb id/,
    ],
    [
      'moved to another path',
      movie({ arrIds: { tmdbId: 27205 } }),
      { ...inception, path: '/movies-4k/Inception (2010)' },
      /has moved to/,
    ],
    [
      'series compared by tvdb id first',
      series({ arrIds: { tvdbId: 79126, tmdbId: 1438 } }),
      { title: 'The Wire', tvdbId: 79126, tmdbId: 9999, path: '/tv/The Wire' },
      null,
    ],
    [
      'series with tvdb id 0 (stored as null) falls back to tmdb',
      series({ arrIds: { tvdbId: null, tmdbId: 1438 } }),
      { title: 'The Wire', tvdbId: 0, tmdbId: 1438, path: '/tv/The Wire' },
      null,
    ],
  ])('%s', (_name, row, current, expected) => {
    const problem = identityProblem(row, current, 'Radarr');
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toMatch(expected);
  });
});
