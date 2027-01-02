import { describe, expect, it } from 'vitest';
import { compareLists } from './lists.js';
import type { MediaType } from './media.js';

const l = (id: number, name: string, mediaType: MediaType = 'movie') => ({ id, name, mediaType });

describe('compareLists', () => {
  it.each([
    ['case-insensitive name', l(1, 'Zed'), l(2, 'apple'), 1],
    ['case-insensitive name, reversed', l(2, 'apple'), l(1, 'Zed'), -1],
    ['accents sort with their base letter', l(1, 'Écoute'), l(2, 'eden'), -1],
    ['same name: movie before series', l(1, 'Old', 'series'), l(2, 'Old', 'movie'), 1],
    ['same name and type: lower id first', l(2, 'Old'), l(1, 'Old'), 1],
    ['names differing only in case: exact name breaks the tie', l(1, 'apple'), l(2, 'Apple'), 1],
    ['the exact name beats the type', l(1, 'apple', 'movie'), l(2, 'Apple', 'series'), 1],
    ['identical', l(1, 'Old'), l(1, 'Old'), 0],
  ])('%s', (_, a, b, sign) => {
    expect(Math.sign(compareLists(a, b))).toBe(sign);
  });

  it('sorts a mixed list', () => {
    const lists = [
      l(5, 'Zed'),
      l(4, 'old', 'series'),
      l(3, 'Old', 'series'),
      l(2, 'Old', 'movie'),
      l(1, 'apple'),
    ];
    expect([...lists].sort(compareLists).map((x) => x.id)).toEqual([1, 2, 3, 4, 5]);
  });
});
