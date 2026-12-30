import { describe, expect, it } from 'vitest';
import type { mediaItem } from '../db/schema.js';
import { maxCount, toRuleSubject } from './subject.js';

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
