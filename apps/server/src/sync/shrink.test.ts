import { describe, expect, it } from 'vitest';
import { shrinkProblem } from './sync-job.js';

const counts = (plexItems: number, arrItems: number, tautulliRows: number) => ({
  plexItems,
  arrItems,
  tautulliRows,
});

describe('shrinkProblem', () => {
  it.each([
    ['first sync', null, counts(0, 0, 0), null],
    ['unchanged', counts(100, 80, 90), counts(100, 80, 90), null],
    ['grew', counts(100, 80, 90), counts(150, 80, 90), null],
    ['shrank a little', counts(100, 80, 90), counts(60, 80, 90), null],
    [
      'source dropped to zero',
      counts(100, 80, 90),
      counts(0, 80, 90),
      /Plex returned 0 items, 100/,
    ],
    [
      'small library dropped to zero',
      counts(3, 3, 3),
      counts(3, 0, 3),
      /Sonarr\/Radarr returned 0/,
    ],
    ['small library halved is fine', counts(4, 4, 4), counts(1, 4, 4), null],
    [
      'big library more than halved',
      counts(100, 80, 90),
      counts(100, 80, 40),
      /Tautulli returned 40/,
    ],
    ['source was empty before', counts(0, 80, 0), counts(0, 80, 0), null],
    ['old stats without counts', { durationMs: 1 }, counts(0, 0, 0), null],
  ])('%s', (_name, previous, current, expected) => {
    const problem = shrinkProblem(previous, current);
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toMatch(expected);
  });
});
