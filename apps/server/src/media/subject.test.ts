import { describe, expect, it } from 'vitest';
import { maxCount } from './subject.js';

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
