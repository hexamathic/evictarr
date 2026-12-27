import { describe, expect, it } from 'vitest';
import { changesTimers, shiftedDeleteAt } from './timers.js';

const now = new Date('2025-01-10T00:00:00.000Z');
const day = (n: number) => new Date(now.getTime() + n * 86_400_000).toISOString();

describe('shiftedDeleteAt', () => {
  it.each([
    // [case, deleteAt (days from now), shiftDays, auto before, auto after, expected]
    ['plain shift later, auto off', 10, 5, false, false, 15],
    ['plain shift earlier into the past, auto off', 3, -10, false, false, -7],
    ['auto stays on, shift later', 10, 5, true, true, 15],
    ['auto stays on, shift earlier stops at the 7-day floor', 20, -20, true, true, 7],
    ['auto stays on, shift earlier above the floor', 30, -10, true, true, 20],
    ['auto stays on, already inside the floor: not moved closer', 2, -5, true, true, 2],
    ['auto stays on, overdue: stays overdue, not earlier', -1, -5, true, true, -1],
    ['turning auto on lifts an overdue date to the floor', -30, 0, false, true, 7],
    ['turning auto on keeps later dates', 12, 0, false, true, 12],
    ['turning auto on with a shift earlier still respects the floor', 9, -5, false, true, 7],
    ['turning auto off: plain shift', 2, -5, true, false, -3],
  ])('%s', (_case, at, shiftDays, autoDeleteBefore, autoDeleteAfter, expected) => {
    expect(
      shiftedDeleteAt(day(at as number), {
        shiftDays: shiftDays as number,
        autoDeleteBefore: autoDeleteBefore as boolean,
        autoDeleteAfter: autoDeleteAfter as boolean,
        now,
      }),
    ).toBe(day(expected as number));
  });
});

describe('changesTimers', () => {
  it.each([
    [0, false, false, false],
    [0, true, true, false],
    [0, true, false, false],
    [0, false, true, true],
    [3, false, false, true],
  ])('shift %i, auto %s -> %s: %s', (shiftDays, autoDeleteBefore, autoDeleteAfter, expected) => {
    expect(changesTimers({ shiftDays, autoDeleteBefore, autoDeleteAfter })).toBe(expected);
  });
});
