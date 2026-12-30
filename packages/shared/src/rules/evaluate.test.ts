import { describe, expect, it } from 'vitest';
import { evaluate, evaluateCondition, explain } from './evaluate.js';
import type { RuleSubject } from './fields.js';
import { fields } from './fields.js';
import { operatorsByType, type Operator } from './operators.js';
import {
  RuleTree,
  ruleSources,
  type RuleCondition,
  type RuleGroup,
  type RuleNode,
} from './tree.js';

const NOW = Date.parse('2026-06-01T00:00:00Z');
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

const subject = (over: Partial<RuleSubject> = {}): RuleSubject => ({
  type: 'movie',
  title: 'Inception',
  year: 2010,
  matchStatus: 'matched',
  library: 'Movies',
  plexAddedAt: daysAgo(400),
  plexLastViewedAt: daysAgo(200),
  plexViewCount: 2,
  tautulliLastPlayed: daysAgo(190),
  tautulliPlayCount: 3,
  lastWatchedAt: daysAgo(190),
  playCount: 3,
  arrAddedAt: daysAgo(401),
  sizeBytes: 12 * 1024 ** 3,
  releaseDate: '2010-07-15T00:00:00.000Z',
  arrInstance: 'Radarr',
  tags: ['keep', 'Family'],
  genres: ['Action', 'Science Fiction'],
  qualityProfile: 'Ultra-HD',
  monitored: true,
  status: 'released',
  rating: 8.8,
  seerrRequested: true,
  seerrRequestedBy: ['Alice', 'Bob'],
  seerrRequestedAt: daysAgo(120),
  seerrRequestCount: 2,
  ...over,
});

const cond = (field: string, op: Operator, value?: unknown): RuleCondition => ({
  kind: 'condition',
  field,
  op,
  value,
});
const check = (c: RuleCondition, s = subject()) => evaluateCondition(c, s, NOW).result;

describe('evaluateCondition', () => {
  it.each<[string, RuleCondition, boolean]>([
    // date
    [
      'olderThanDays: 190 days ago is older than 180',
      cond('watch.lastWatched', 'olderThanDays', 180),
      true,
    ],
    ['olderThanDays: not older than 200', cond('watch.lastWatched', 'olderThanDays', 200), false],
    ['withinDays: watched within 200 days', cond('watch.lastWatched', 'withinDays', 200), true],
    ['withinDays: not within 30', cond('watch.lastWatched', 'withinDays', 30), false],
    ['before', cond('arr.releaseDate', 'before', '2011-01-01'), true],
    ['after', cond('arr.releaseDate', 'after', '2011-01-01'), false],
    // releaseDate is 2010-07-15T00:00Z: date-only values mean whole days.
    [
      'after a date-only day excludes that day',
      cond('arr.releaseDate', 'after', '2010-07-15'),
      false,
    ],
    ['after the day before', cond('arr.releaseDate', 'after', '2010-07-14'), true],
    [
      'before a date-only day excludes that day',
      cond('arr.releaseDate', 'before', '2010-07-15'),
      false,
    ],
    [
      'after an exact earlier timestamp',
      cond('arr.releaseDate', 'after', '2010-07-14T23:59:59Z'),
      true,
    ],
    ['between dates', cond('arr.releaseDate', 'between', ['2010-01-01', '2010-12-31']), true],
    [
      'between includes the whole end day',
      cond('watch.lastWatched', 'between', ['2025-01-01', daysAgo(190).slice(0, 10)]),
      true,
    ],
    [
      'between with a full timestamp end is exact',
      cond('arr.releaseDate', 'between', ['2010-01-01', '2010-07-14T23:59:59.000Z']),
      false,
    ],

    ['date isEmpty on set date', cond('watch.lastWatched', 'isEmpty'), false],
    ['date isNotEmpty', cond('watch.lastWatched', 'isNotEmpty'), true],
    // number
    ['eq', cond('watch.playCount', 'eq', 3), true],
    ['neq', cond('watch.playCount', 'neq', 3), false],
    ['gt', cond('watch.playCount', 'gt', 2), true],
    ['gte', cond('watch.playCount', 'gte', 3), true],
    ['lt', cond('watch.playCount', 'lt', 3), false],
    ['lte', cond('arr.rating', 'lte', 8.8), true],
    ['between numbers (inclusive)', cond('media.year', 'between', [2010, 2015]), true],
    // bytes
    ['bytes gt 10 GB', cond('arr.sizeOnDisk', 'gt', 10 * 1024 ** 3), true],
    ['bytes lt 10 GB', cond('arr.sizeOnDisk', 'lt', 10 * 1024 ** 3), false],
    // string (case-insensitive)
    ['string eq ignores case', cond('arr.qualityProfile', 'eq', 'ultra-hd'), true],
    ['string neq', cond('plex.library', 'neq', 'Movies'), false],
    ['string contains', cond('media.title', 'contains', 'cep'), true],
    ['string notContains', cond('media.title', 'notContains', 'cep'), false],
    ['string in', cond('arr.instance', 'in', ['Radarr 4K', 'radarr']), true],
    ['string notIn', cond('arr.instance', 'notIn', ['Radarr 4K']), true],
    // enum
    ['enum eq', cond('arr.status', 'eq', 'released'), true],
    ['enum in', cond('media.matchStatus', 'in', ['unmatched', 'ambiguous']), false],
    ['enum notIn', cond('media.matchStatus', 'notIn', ['unmatched']), true],
    // tags
    ['tags has any of (case-insensitive)', cond('arr.tags', 'contains', ['family', 'kids']), true],
    ['tags has all of', cond('arr.tags', 'containsAll', ['keep', 'kids']), false],
    ['tags has none of', cond('arr.tags', 'notContains', ['keep']), false],
    ['tags isEmpty', cond('arr.genres', 'isEmpty'), false],
    // bool
    ['bool eq true', cond('arr.monitored', 'eq', true), true],
    ['bool eq false', cond('arr.monitored', 'eq', false), false],
  ])('%s', (_name, c, expected) => {
    expect(check(c)).toBe(expected);
  });

  describe('empty values only match isEmpty', () => {
    const never = subject({
      lastWatchedAt: null,
      playCount: null,
      sizeBytes: null,
      tags: [],
      monitored: null,
    });
    it.each<[RuleCondition, boolean]>([
      [cond('watch.lastWatched', 'olderThanDays', 180), false],
      [cond('watch.lastWatched', 'withinDays', 180), false],
      [cond('watch.lastWatched', 'isEmpty'), true],
      [cond('watch.playCount', 'lt', 1), false],
      [cond('watch.playCount', 'neq', 5), false],
      [cond('arr.sizeOnDisk', 'isEmpty'), true],
      [cond('arr.tags', 'notContains', ['keep']), true], // an empty tag list has none of them
      [cond('arr.tags', 'isEmpty'), true],
      [cond('arr.monitored', 'eq', false), false],
    ])('%o', (c, expected) => {
      expect(check(c, never)).toBe(expected);
    });
  });

  it('withinDays does not match future dates (an upcoming release)', () => {
    const upcoming = subject({ releaseDate: new Date(NOW + 5 * 86_400_000).toISOString() });
    expect(check(cond('arr.releaseDate', 'withinDays', 30), upcoming)).toBe(false);
    expect(
      check(cond('arr.releaseDate', 'withinDays', 30), subject({ releaseDate: daysAgo(5) })),
    ).toBe(true);
  });

  it('does not match unknown fields', () => {
    expect(check(cond('nope', 'eq', 1))).toBe(false);
  });
});

describe('evaluate', () => {
  // "last watched more than 180 days ago, or never watched and added more than 90 days ago"
  const tree: RuleGroup = {
    kind: 'group',
    combinator: 'or',
    children: [
      cond('watch.lastWatched', 'olderThanDays', 180),
      {
        kind: 'group',
        combinator: 'and',
        children: [cond('watch.lastWatched', 'isEmpty'), cond('plex.addedAt', 'olderThanDays', 90)],
      },
    ],
  };

  it.each<[string, Partial<RuleSubject>, boolean]>([
    ['watched 190 days ago', {}, true],
    ['watched recently', { lastWatchedAt: daysAgo(10) }, false],
    ['never watched, added long ago', { lastWatchedAt: null, plexAddedAt: daysAgo(100) }, true],
    ['never watched, added recently', { lastWatchedAt: null, plexAddedAt: daysAgo(10) }, false],
    ['never watched, added date unknown', { lastWatchedAt: null, plexAddedAt: null }, false],
  ])('the example rule: %s', (_n, over, expected) => {
    expect(evaluate(tree, subject(over), NOW)).toBe(expected);
  });

  it('never matches an empty group', () => {
    expect(evaluate({ kind: 'group', combinator: 'and', children: [] }, subject(), NOW)).toBe(
      false,
    );
    expect(evaluate({ kind: 'group', combinator: 'or', children: [] }, subject(), NOW)).toBe(false);
  });

  it('explains each node', () => {
    const e = explain(tree, subject({ lastWatchedAt: null, plexAddedAt: daysAgo(10) }), NOW);
    expect(e).toMatchObject({
      kind: 'group',
      result: false,
      children: [
        { kind: 'condition', field: 'watch.lastWatched', actual: null, result: false },
        {
          kind: 'group',
          result: false,
          children: [
            { result: true },
            { field: 'plex.addedAt', actual: daysAgo(10), result: false },
          ],
        },
      ],
    });
  });
});

describe('RuleTree schema', () => {
  const root = (children: unknown[]) => ({ kind: 'group', combinator: 'and', children });

  it('accepts valid trees', () => {
    expect(
      RuleTree.safeParse(root([cond('watch.lastWatched', 'olderThanDays', 180)])).success,
    ).toBe(true);
    expect(RuleTree.safeParse(root([cond('watch.lastWatched', 'isEmpty')])).success).toBe(true);
  });

  it.each<[string, unknown, RegExp]>([
    ['empty root', root([]), /at least one condition/],
    [
      'empty nested group',
      root([{ kind: 'group', combinator: 'or', children: [] }]),
      /at least one condition/,
    ],
    ['unknown field', root([cond('plex.nope', 'eq', 1)]), /Unknown field/],
    ['operator not allowed for type', root([cond('arr.tags', 'gt', 1)]), /does not support/],
    ['wrong value type', root([cond('watch.lastWatched', 'olderThanDays', 'abc')]), /Last watched/],
    ['negative days', root([cond('watch.lastWatched', 'olderThanDays', -1)]), /Last watched/],
    ['missing value', root([cond('watch.playCount', 'gt')]), /Play count/],
    ['empty list', root([cond('arr.tags', 'contains', [])]), /Tags/],
    ['reversed between', root([cond('media.year', 'between', [2020, 2010])]), /first value/],
    ['unknown enum value', root([cond('arr.status', 'eq', 'bogus')]), /unknown value/],
    ['root must be a group', cond('media.year', 'eq', 1), /.+/],
  ])('rejects %s', (_n, tree, message) => {
    const r = RuleTree.safeParse(tree);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message).join('\n')).toMatch(message);
  });

  it('limits nesting depth', () => {
    let node: unknown = cond('media.year', 'eq', 2000);
    for (let i = 0; i < 6; i++) node = { kind: 'group', combinator: 'and', children: [node] };
    expect(RuleTree.safeParse(node).success).toBe(false);
  });
});

describe('field registry', () => {
  it('has unique ids, and every field type has operators', () => {
    expect(new Set(fields.map((f) => f.id)).size).toBe(fields.length);
    for (const f of fields) expect(Object.keys(operatorsByType[f.type]).length).toBeGreaterThan(0);
  });
});

describe('Seerr fields', () => {
  const noSeerr = subject({
    seerrRequested: null,
    seerrRequestedBy: null,
    seerrRequestedAt: null,
    seerrRequestCount: null,
  });
  const neverRequested = subject({
    seerrRequested: false,
    seerrRequestedBy: [],
    seerrRequestedAt: null,
    seerrRequestCount: 0,
  });
  it.each<[string, RuleCondition, RuleSubject, boolean]>([
    ['requested', cond('seerr.requested', 'eq', true), subject(), true],
    ['never requested', cond('seerr.requested', 'eq', false), neverRequested, true],
    ['requested by', cond('seerr.requestedBy', 'contains', ['bob']), subject(), true],
    ['not requested by', cond('seerr.requestedBy', 'notContains', ['Carol']), subject(), true],
    [
      'latest request older than 90 days',
      cond('seerr.requestedAt', 'olderThanDays', 90),
      subject(),
      true,
    ],
    [
      'latest request not older than 180 days',
      cond('seerr.requestedAt', 'olderThanDays', 180),
      subject(),
      false,
    ],
    ['request count', cond('seerr.requestCount', 'gte', 2), subject(), true],
    ['zero requests is a value', cond('seerr.requestCount', 'eq', 0), neverRequested, true],
    // Without Seerr data nothing matches but isEmpty (decision 15).
    ['no data: requested = false', cond('seerr.requested', 'eq', false), noSeerr, false],
    ['no data: count = 0', cond('seerr.requestCount', 'eq', 0), noSeerr, false],
    ['no data: date', cond('seerr.requestedAt', 'olderThanDays', 1), noSeerr, false],
    ['no data: isEmpty', cond('seerr.requestCount', 'isEmpty'), noSeerr, true],
  ])('%s', (_name, c, s, expected) => {
    expect(check(c, s)).toBe(expected);
  });
});

describe('ruleSources', () => {
  const cond = (field: string): RuleNode => ({ kind: 'condition', field, op: 'isEmpty' });
  const group = (...children: RuleNode[]): RuleGroup => ({
    kind: 'group',
    combinator: 'and',
    children,
  });
  it.each([
    ['arr only', group(cond('arr.sizeOnDisk')), ['arr']],
    ['plex field', group(cond('plex.viewCount')), ['plex']],
    [
      'nested tautulli + watch',
      group(cond('media.title'), group(cond('tautulli.playCount'), cond('watch.lastWatched'))),
      ['media', 'tautulli', 'watch'],
    ],
    ['seerr field', group(cond('seerr.requestedAt')), ['seerr']],
    ['unknown field ignored', group(cond('nope.field'), cond('plex.addedAt')), ['plex']],
  ])('%s', (_case, tree, expected) => {
    expect([...ruleSources(tree)].sort()).toEqual([...expected].sort());
  });
});
