import { describe, expect, it } from 'vitest';
import {
  listRefIssues,
  MAX_LIST_REF_DEPTH,
  referencedListIds,
  RuleTree,
  ruleSources,
  type ListResolver,
  type ReferencedList,
  type RuleGroup,
  type RuleNode,
} from './tree.js';

const cond = (field: string): RuleNode => ({ kind: 'condition', field, op: 'isEmpty' });
const group = (...children: RuleNode[]): RuleGroup => ({
  kind: 'group',
  combinator: 'and',
  children,
});
const ref = (listId: number): RuleNode => ({ kind: 'list', op: 'inList', listId });

const lists: ReferencedList[] = [
  { id: 1, name: 'Plex', mediaType: 'movie', scope: {}, rules: group(cond('plex.viewCount')) },
  { id: 2, name: 'Refers to 1', mediaType: 'movie', scope: {}, rules: group(ref(1)) },
  { id: 3, name: 'Shows', mediaType: 'series', scope: {}, rules: group(cond('media.title')) },
  { id: 4, name: 'Loop A', mediaType: 'movie', scope: {}, rules: group(ref(5)) },
  { id: 5, name: 'Loop B', mediaType: 'movie', scope: {}, rules: group(ref(4)) },
  {
    id: 6,
    name: 'Seerr + 2',
    mediaType: 'movie',
    scope: {},
    rules: group(cond('seerr.requestedAt'), ref(2)),
  },
  { id: 7, name: 'Refers to 6', mediaType: 'movie', scope: {}, rules: group(ref(6)) },
  { id: 8, name: 'Refers to 99', mediaType: 'movie', scope: {}, rules: group(ref(99)) },
];
const resolve: ListResolver = (id) => lists.find((l) => l.id === id);

describe('RuleTree schema with list references', () => {
  it('accepts a list node', () => {
    expect(RuleTree.safeParse(group(ref(1), cond('media.title'))).success).toBe(true);
  });
  it.each([
    ['a zero id', { kind: 'list', op: 'inList', listId: 0 }],
    ['a fractional id', { kind: 'list', op: 'inList', listId: 1.5 }],
    ['an unknown operator', { kind: 'list', op: 'in', listId: 1 }],
    ['no id', { kind: 'list', op: 'inList' }],
  ])('rejects %s', (_name, node) => {
    expect(RuleTree.safeParse({ kind: 'group', combinator: 'and', children: [node] }).success).toBe(
      false,
    );
  });
});

describe('referencedListIds', () => {
  it.each<[string, RuleNode, number[]]>([
    ['none', group(cond('media.title')), []],
    ['direct', group(ref(1)), [1]],
    ['transitive', group(ref(7)), [7, 6, 2, 1]],
    ['unknown ids are kept, not followed', group(ref(8)), [8, 99]],
    ['a loop ends', group(ref(4)), [4, 5]],
  ])('%s', (_name, tree, expected) => {
    expect([...referencedListIds(tree, resolve)].sort()).toEqual([...expected].sort());
  });
});

describe('ruleSources through list references', () => {
  it.each<[string, RuleNode, string[]]>([
    ['without a resolver, references add nothing', group(ref(1), cond('media.title')), ['media']],
    ['direct', group(ref(1), cond('media.title')), ['media', 'plex']],
    ['transitive', group(ref(7)), ['plex', 'seerr']],
    ['a loop ends', group(ref(4), cond('arr.sizeOnDisk')), ['arr']],
  ])('%s', (name, tree, expected) => {
    const r = name.startsWith('without') ? undefined : resolve;
    expect([...ruleSources(tree, r)].sort()).toEqual([...expected].sort());
  });
});

describe('listRefIssues', () => {
  const issues = (tree: RuleNode, selfId?: number, mediaType: 'movie' | 'series' = 'movie') =>
    listRefIssues(tree, { selfId, mediaType, resolve });

  it('accepts valid references', () => {
    expect(issues(group(ref(1), ref(2)))).toEqual([]);
    expect(issues(group(ref(2)), 100)).toEqual([]);
  });
  it('rejects an unknown list', () => {
    expect(issues(group(ref(99)))).toEqual(['The rules refer to a list that does not exist (#99)']);
  });
  it('rejects an unknown list further down the chain, naming the path', () => {
    expect(issues(group(ref(8)))).toEqual([
      'The rules refer to a list that does not exist (#99) (through "Refers to 99")',
    ]);
  });
  it('rejects another media type', () => {
    expect(issues(group(ref(3)))).toEqual([
      '"Shows" is a series list; only lists of the same type can be used',
    ]);
  });
  it('rejects a self reference', () => {
    expect(issues(group(ref(1)), 1)).toEqual(['A list cannot refer to itself ("Plex")']);
  });
  it('rejects a loop back to the saved list', () => {
    // Saving list 1 with "in list 2", while 2 refers to 1.
    expect(issues(group(ref(2)), 1)).toEqual([
      'The list references form a loop: "Plex" refers back to itself (through "Refers to 1")',
    ]);
  });
  it('rejects a loop between other lists (A → B → A)', () => {
    expect(issues(group(ref(4)))).toEqual([
      'The list references form a loop: "Loop A" refers back to itself (through "Loop A" → "Loop B")',
    ]);
  });
  it(`rejects chains deeper than ${MAX_LIST_REF_DEPTH}`, () => {
    // new → 7 → 6 → 2 → 1: four lists deep.
    expect(issues(group(ref(7)))).toEqual([
      `List references can chain at most ${MAX_LIST_REF_DEPTH} lists deep ("Plex" (through "Refers to 6" → "Seerr + 2" → "Refers to 1"))`,
    ]);
    expect(issues(group(ref(6)))).toEqual([]);
  });
});
