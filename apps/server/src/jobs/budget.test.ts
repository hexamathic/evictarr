import { describe, expect, it } from 'vitest';
import { selectWithinBudget, type DueItem } from './budget.js';

const GB = 1024 ** 3;
const item = (mediaItemId: number, gb: number | null, listId = 1): DueItem => ({
  listId,
  mediaItemId,
  sizeBytes: gb === null ? null : gb * GB,
});
const ids = (xs: DueItem[]) => xs.map((x) => x.mediaItemId);

describe('selectWithinBudget', () => {
  it.each([
    {
      name: 'everything fits',
      due: [item(1, 1), item(2, 2)],
      budget: { items: 10, bytes: 100 * GB },
      selected: [1, 2],
      waiting: [],
    },
    {
      name: 'item cap: the rest waits, in order',
      due: [item(1, 1), item(2, 1), item(3, 1)],
      budget: { items: 2, bytes: 100 * GB },
      selected: [1, 2],
      waiting: [3],
    },
    {
      name: 'GB cap: a big item waits but smaller later ones still fit',
      due: [item(1, 6), item(2, 5), item(3, 3)],
      budget: { items: 10, bytes: 10 * GB },
      selected: [1, 3],
      waiting: [2],
    },
    {
      name: 'exactly at the limit is allowed',
      due: [item(1, 4), item(2, 6)],
      budget: { items: 2, bytes: 10 * GB },
      selected: [1, 2],
      waiting: [],
    },
    {
      name: 'budget used up by earlier runs: everything waits',
      due: [item(1, 1)],
      budget: { items: 0, bytes: 0 },
      selected: [],
      waiting: [1],
    },
    {
      name: 'the same media on two lists is taken once',
      due: [item(1, 1, 1), item(1, 1, 2), item(2, 1, 2)],
      budget: { items: 10, bytes: 100 * GB },
      selected: [1, 2],
      waiting: [],
    },
  ])('$name', ({ due, budget, selected, waiting }) => {
    const r = selectWithinBudget(due, budget, 100 * GB);
    expect(ids(r.selected)).toEqual(selected);
    expect(ids(r.waiting)).toEqual(waiting);
    expect(r.tooLarge).toEqual([]);
  });

  it.each([
    // [case, due, budget items, selected [media, list], fallbacks [media, list]]
    [
      'later lists of a selected item become its fallbacks, in order',
      [item(1, 1, 7), item(2, 1, 7), item(1, 1, 8), item(1, 1, 9)],
      5,
      [
        [1, 7],
        [2, 7],
      ],
      [
        [1, 8],
        [1, 9],
      ],
    ],
    [
      'charged once: a fallback takes no budget',
      [item(1, 1, 7), item(1, 1, 8), item(2, 1, 8)],
      2,
      [
        [1, 7],
        [2, 8],
      ],
      [[1, 8]],
    ],
    [
      'an item that waits has no fallbacks',
      [item(1, 1, 7), item(2, 1, 7), item(2, 1, 8)],
      1,
      [[1, 7]],
      [],
    ],
  ])('%s', (_case, due, items, selected, fallbacks) => {
    const r = selectWithinBudget(due, { items, bytes: 50 * GB }, 50 * GB);
    const pairs = (xs: DueItem[]) => xs.map((x) => [x.mediaItemId, x.listId]);
    expect(pairs(r.selected)).toEqual(selected);
    expect(pairs(r.fallbacks)).toEqual(fallbacks);
  });

  it('reports items bigger than the whole limit and items of unknown size separately', () => {
    const r = selectWithinBudget(
      [item(1, 150), item(2, null), item(3, 1)],
      { items: 10, bytes: 100 * GB },
      100 * GB,
    );
    expect(ids(r.tooLarge)).toEqual([1]);
    expect(ids(r.unknownSize)).toEqual([2]);
    expect(ids(r.selected)).toEqual([3]);
  });
});
