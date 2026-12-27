import { describe, expect, it } from 'vitest';
import { diffListItems, type DiffInput, type ExistingListItem } from './diff.js';

const now = new Date('2026-06-01T00:00:00Z');
const in30 = '2026-07-01T00:00:00.000Z';
const base = (over: Partial<DiffInput> = {}): DiffInput => ({
  matching: new Set(),
  existing: [],
  excluded: new Set(),
  gone: new Set(),
  sticky: false,
  deleteAfterDays: 30,
  now,
  ...over,
});
const row = (
  id: number,
  mediaItemId: number,
  status: ExistingListItem['status'],
): ExistingListItem => ({ id, mediaItemId, status });

describe('diffListItems', () => {
  it('adds new matches with a timer', () => {
    expect(diffListItems(base({ matching: new Set([1]) }))).toEqual({
      insert: [{ mediaItemId: 1, status: 'active', addedAt: now.toISOString(), deleteAt: in30 }],
      update: [],
    });
  });

  it('adds excluded matches as whitelisted without a timer', () => {
    const r = diffListItems(base({ matching: new Set([1]), excluded: new Set([1]) }));
    expect(r.insert).toEqual([
      { mediaItemId: 1, status: 'whitelisted', addedAt: now.toISOString(), deleteAt: null },
    ]);
  });

  it('keeps active items that still match, untouched (timer preserved)', () => {
    expect(
      diffListItems(base({ matching: new Set([1]), existing: [row(10, 1, 'active')] })),
    ).toEqual({ insert: [], update: [] });
  });

  it('removes active items that stop matching', () => {
    const r = diffListItems(base({ existing: [row(10, 1, 'active')] }));
    expect(r.update).toEqual([{ id: 10, status: 'removed' }]);
  });

  it('keeps items that stop matching on sticky lists', () => {
    expect(diffListItems(base({ sticky: true, existing: [row(10, 1, 'active')] })).update).toEqual(
      [],
    );
  });

  it('still removes items that vanished from every source, even on sticky lists', () => {
    const r = diffListItems(
      base({
        sticky: true,
        gone: new Set([1]),
        matching: new Set([1]),
        existing: [row(10, 1, 'active')],
      }),
    );
    expect(r.update).toEqual([{ id: 10, status: 'removed' }]);
  });

  it('reactivates removed items that match again with a fresh timer', () => {
    const r = diffListItems(base({ matching: new Set([1]), existing: [row(10, 1, 'removed')] }));
    expect(r.update).toEqual([
      { id: 10, status: 'active', addedAt: now.toISOString(), deleteAt: in30 },
    ]);
  });

  it('whitelists active items that got excluded', () => {
    const r = diffListItems(
      base({ matching: new Set([1]), excluded: new Set([1]), existing: [row(10, 1, 'active')] }),
    );
    expect(r.update).toEqual([{ id: 10, status: 'whitelisted' }]);
  });

  it('keeps whitelisted items whitelisted while excluded, matching or not', () => {
    const r = diffListItems(
      base({
        excluded: new Set([1, 2]),
        matching: new Set([1]),
        existing: [row(10, 1, 'whitelisted'), row(11, 2, 'whitelisted')],
      }),
    );
    expect(r.update).toEqual([]);
  });

  it('when a whitelist expires: back to active if matching, otherwise removed', () => {
    const r = diffListItems(
      base({
        matching: new Set([1]),
        existing: [row(10, 1, 'whitelisted'), row(11, 2, 'whitelisted')],
      }),
    );
    expect(r.update).toEqual([
      { id: 10, status: 'active', addedAt: now.toISOString(), deleteAt: in30 },
      { id: 11, status: 'removed' },
    ]);
  });

  it('never touches deleted items', () => {
    const r = diffListItems(
      base({
        matching: new Set([1]),
        excluded: new Set([1]),
        gone: new Set([1]),
        existing: [row(10, 1, 'deleted')],
      }),
    );
    expect(r).toEqual({ insert: [], update: [] });
  });

  it('does not insert gone items', () => {
    expect(diffListItems(base({ matching: new Set([1]), gone: new Set([1]) })).insert).toEqual([]);
  });

  it('supports a zero-day timer', () => {
    const r = diffListItems(base({ matching: new Set([1]), deleteAfterDays: 0 }));
    expect(r.insert[0]?.deleteAt).toBe(now.toISOString());
  });
});
