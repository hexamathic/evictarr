import { describe, expect, it } from 'vitest';
import type { mediaItem } from '../db/schema.js';
import type { MediaDtoContext } from './links.js';
import { maxCount, toMediaDto, toRuleSubject } from './subject.js';

describe('maxCount', () => {
  it.each([
    [null, null, null],
    [3, null, 3],
    [null, 5, 5],
    // Tautulli installed after years of Plex use: it says 0, Plex says 5.
    [0, 5, 5],
    [7, 2, 7],
  ])('max(%s, %s) = %s', (a, b, expected) => {
    expect(maxCount(a, b)).toBe(expected);
  });
});

describe('toRuleSubject: Seerr fields', () => {
  const row = (facts: Record<string, unknown>) =>
    ({ type: 'movie', title: 'X', matchStatus: 'matched', facts }) as typeof mediaItem.$inferSelect;
  const seerrFields = (facts: Record<string, unknown>) => {
    const s = toRuleSubject(row(facts));
    return [s.seerrRequested, s.seerrRequestedBy, s.seerrRequestedAt, s.seerrRequestCount];
  };
  const req = (user: string, requestedAt: string) => ({ id: 1, user, requestedAt, status: 2 });

  it.each<[string, Record<string, unknown>, unknown[]]>([
    ['no Seerr data', {}, [null, null, null, null]],
    ['malformed Seerr data', { seerr: { requests: 'nope' } }, [null, null, null, null]],
    [
      'never requested',
      { seerr: { mediaId: null, tmdbId: null, requests: [] } },
      [false, [], null, 0],
    ],
    [
      'requested twice by one user and once by another: the latest date, names once',
      {
        seerr: {
          mediaId: 1,
          tmdbId: 2,
          requests: [
            req('Alice', '2023-01-01T00:00:00.000Z'),
            req('Bob', '2024-06-01T00:00:00.000Z'),
            req('Alice', '2024-01-01T00:00:00.000Z'),
          ],
        },
      },
      [true, ['Alice', 'Bob'], '2024-06-01T00:00:00.000Z', 3],
    ],
    [
      'entries without a user or date are ignored',
      { seerr: { requests: [{ user: 'A' }, null, req('B', '2024-01-01T00:00:00.000Z')] } },
      [true, ['B'], '2024-01-01T00:00:00.000Z', 1],
    ],
  ])('%s', (_name, facts, expected) => {
    expect(seerrFields(facts)).toEqual(expected);
  });
});

describe('toMediaDto: rating', () => {
  const ctx: MediaDtoContext = { services: new Map(), whitelists: new Map() };
  const rating = (facts: Record<string, unknown> | null) => {
    const dto = toMediaDto(
      {
        id: 1,
        type: 'movie',
        title: 'X',
        matchStatus: 'matched',
        arrServiceId: null,
        facts,
      } as typeof mediaItem.$inferSelect,
      ctx,
    );
    return [dto.rating, dto.ratingSource];
  };

  it.each<[string, Record<string, unknown> | null, unknown[]]>([
    ['IMDb', { rating: 8.8, ratingSource: 'imdb' }, [8.8, 'imdb']],
    ['TMDb', { rating: 7, ratingSource: 'tmdb' }, [7, 'tmdb']],
    ['TVDb', { rating: 9.5, ratingSource: 'tvdb' }, [9.5, 'tvdb']],
    ['synced before the source was stored', { rating: 8.8 }, [8.8, null]],
    ['no rating', {}, [null, null]],
    ['no facts', null, [null, null]],
    ['an unknown source', { rating: 8.8, ratingSource: 'rt' }, [8.8, null]],
    ['a non-string source', { rating: 8.8, ratingSource: 42 }, [8.8, null]],
    ['a string rating with a valid source', { rating: '8.8', ratingSource: 'imdb' }, [null, null]],
    [
      'a non-finite rating with a valid source',
      { rating: NaN, ratingSource: 'tmdb' },
      [null, null],
    ],
    ['a source without a rating', { ratingSource: 'tvdb' }, [null, null]],
  ])('%s', (_name, facts, expected) => {
    expect(rating(facts)).toEqual(expected);
  });
});
