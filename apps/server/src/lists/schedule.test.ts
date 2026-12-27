import { describe, expect, it } from 'vitest';
import { scheduleDueAt, scheduleProblem } from './schedule.js';

describe('scheduleProblem', () => {
  it.each([
    ['0 3 * * *', null],
    ['*/30 * * * *', null],
    ['0 4 * * 1', null],
    ['0 3 * *', /5 fields/],
    ['0 0 3 * * *', /5 fields/],
    ['61 3 * * *', /Invalid schedule/],
    ['nonsense here a b c', /Invalid schedule/],
  ])('%s', (expr, expected) => {
    const problem = scheduleProblem(expr);
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toMatch(expected);
  });
});

describe('scheduleDueAt', () => {
  it('is the next time after the last evaluation, or after creation if never evaluated', () => {
    const last = new Date(2025, 0, 10, 12, 0).toISOString();
    expect(scheduleDueAt('0 3 * * *', last, last)).toBe(new Date(2025, 0, 11, 3, 0).getTime());
    const created = new Date(2025, 0, 10, 2, 0).toISOString();
    expect(scheduleDueAt('0 3 * * *', null, created)).toBe(new Date(2025, 0, 10, 3, 0).getTime());
  });

  it('returns null for a broken stored expression', () => {
    expect(scheduleDueAt('bad', null, new Date().toISOString())).toBeNull();
  });
});
