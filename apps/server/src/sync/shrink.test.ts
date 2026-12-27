import { describe, expect, it } from 'vitest';
import { shrinkProblem, type SourceCounts } from './shrink.js';

const src = (entries: Record<string, number>): SourceCounts =>
  Object.fromEntries(Object.entries(entries).map(([k, count]) => [k, { label: k, count }]));

const last = src({ 'plex:1': 600, 'plex:2': 400, 'arr:3': 500, 'arr:4': 12, 'tautulli:1': 590 });
const all = { serviceActive: () => true };

describe('shrinkProblem', () => {
  it.each<
    [string, SourceCounts | null, SourceCounts, Parameters<typeof shrinkProblem>[2], RegExp | null]
  >([
    ['first sync', null, src({}), all, null],
    ['unchanged', last, last, all, null],
    [
      'grew, and a new library appeared',
      last,
      src({ ...countsOf(last), 'plex:1': 700, 'plex:9': 5 }),
      all,
      null,
    ],
    ['shrank a little', last, src({ ...countsOf(last), 'plex:1': 400 }), all, null],
    [
      'one Plex library empty while the total is still over half',
      last,
      src({ ...countsOf(last), 'plex:2': 0 }),
      all,
      /plex:2 returned 0 items, 400 last time/,
    ],
    [
      'a Plex library missing entirely',
      last,
      src(without(countsOf(last), 'plex:2')),
      all,
      /plex:2 is missing \(400 items last time\)/,
    ],
    [
      'a Tautulli library more than halved',
      last,
      src({ ...countsOf(last), 'tautulli:1': 100 }),
      all,
      /tautulli:1 returned 100 items, 590/,
    ],
    [
      'small instance halved is fine (under 10 items)',
      src({ 'arr:4': 8 }),
      src({ 'arr:4': 3 }),
      all,
      null,
    ],
    [
      'small instance dropped to zero',
      src({ 'arr:4': 8 }),
      src({ 'arr:4': 0 }),
      all,
      /arr:4 returned 0/,
    ],
    [
      'an instance removed on purpose is not compared',
      last,
      src(without(countsOf(last), 'arr:4')),
      { serviceActive: (k) => k !== 'arr:4' },
      null,
    ],
    [
      "the user's own deletes are expected to be gone",
      src({ 'arr:3': 20 }),
      src({ 'arr:3': 8 }),
      { serviceActive: () => true, deletedSince: { 'arr:3': 12 } },
      null,
    ],
    [
      'deleting everything in a source is not flagged',
      src({ 'arr:3': 5 }),
      src({ 'arr:3': 0 }),
      { serviceActive: () => true, deletedSince: { 'arr:3': 5 } },
      null,
    ],
    [
      'deletes only excuse their own share',
      src({ 'arr:3': 100 }),
      src({ 'arr:3': 30 }),
      { serviceActive: () => true, deletedSince: { 'arr:3': 10 } },
      /arr:3 returned 30 items, 100 last time/,
    ],
    [
      'a source that was empty before',
      src({ 'tautulli:1': 0 }),
      src({ 'tautulli:1': 0 }),
      all,
      null,
    ],
  ])('%s', (_name, previous, current, ctx, expected) => {
    const problem = shrinkProblem(previous, current, ctx);
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toMatch(expected);
  });
});

function countsOf(s: SourceCounts): Record<string, number> {
  return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.count]));
}
function without(o: Record<string, number>, key: string) {
  const { [key]: _drop, ...rest } = o;
  return rest;
}
