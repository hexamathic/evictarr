import { describe, expect, it } from 'vitest';
import { ListInput } from '@evictarr/shared';
import { createTestContext } from '../../test/helpers.js';
import { actionLog, exclusion, listItem, mediaItem } from '../db/schema.js';
import { createList } from '../lists/list-repo.js';
import { evaluateList } from '../lists/evaluate-list.js';
import { unwhitelistItems, whitelistItems } from './whitelist.js';

const GB = 1024 ** 3;

function setup() {
  const { db } = createTestContext();
  const m = db
    .insert(mediaItem)
    .values({ type: 'movie', title: 'Tenet', matchStatus: 'matched', sizeBytes: 20 * GB })
    .returning()
    .get();
  const lists = ['A', 'B'].map((name) => {
    const l = createList(
      db,
      ListInput.parse({
        name,
        mediaType: 'movie',
        rules: {
          kind: 'group',
          combinator: 'and',
          children: [{ kind: 'condition', field: 'arr.sizeOnDisk', op: 'gt', value: GB }],
        },
        actionConfig: { deleteAfterDays: 30 },
      }),
    );
    evaluateList(db, l);
    return l;
  });
  const statuses = () =>
    db
      .select()
      .from(listItem)
      .all()
      .sort((a, b) => a.listId - b.listId)
      .map((r) => r.status);
  return { db, m, lists, statuses };
}

describe('whitelist without a list (the Library)', () => {
  it('whitelists globally and logs with no list', () => {
    const { db, m, statuses } = setup();
    expect(statuses()).toEqual(['active', 'active']);
    const res = whitelistItems(db, {
      listId: null,
      scope: 'global',
      mediaItemIds: [m.id],
      reason: 'Keep',
      actor: 'test',
    });
    expect(res).toMatchObject({ succeeded: 1, failed: 0 });
    expect(db.select().from(exclusion).all()).toEqual([
      expect.objectContaining({ mediaItemId: m.id, listId: null, reason: 'Keep' }),
    ]);
    expect(statuses()).toEqual(['whitelisted', 'whitelisted']);
    expect(db.select().from(actionLog).all()).toEqual([
      expect.objectContaining({ action: 'whitelist', listId: null }),
    ]);
  });

  it('refuses a list scope without a list', () => {
    const { db, m } = setup();
    expect(() =>
      whitelistItems(db, { listId: null, scope: 'list', mediaItemIds: [m.id], actor: 'test' }),
    ).toThrow(/must be global/);
    expect(db.select().from(exclusion).all()).toEqual([]);
  });

  it('unwhitelist lifts only the global entry and re-evaluates every list', () => {
    const { db, m, lists, statuses } = setup();
    whitelistItems(db, { listId: null, scope: 'global', mediaItemIds: [m.id], actor: 'test' });
    whitelistItems(db, {
      listId: lists[0]!.id,
      scope: 'list',
      mediaItemIds: [m.id],
      actor: 'test',
    });
    unwhitelistItems(db, { listId: null, mediaItemIds: [m.id], actor: 'test' });
    expect(db.select().from(exclusion).all()).toEqual([
      expect.objectContaining({ listId: lists[0]!.id }),
    ]);
    expect(statuses()).toEqual(['whitelisted', 'active']);
    expect(db.select().from(actionLog).all().at(-1)).toMatchObject({
      action: 'unwhitelist',
      listId: null,
      details: { removedEntries: 1, global: true },
    });
  });

  it('unwhitelist with no global entry changes nothing but is logged', () => {
    const { db, m, lists, statuses } = setup();
    whitelistItems(db, {
      listId: lists[0]!.id,
      scope: 'list',
      mediaItemIds: [m.id],
      actor: 'test',
    });
    unwhitelistItems(db, { listId: null, mediaItemIds: [m.id], actor: 'test' });
    expect(db.select().from(exclusion).all()).toHaveLength(1);
    expect(statuses()).toEqual(['whitelisted', 'active']);
    expect(db.select().from(actionLog).all().at(-1)).toMatchObject({
      action: 'unwhitelist',
      details: { removedEntries: 0, global: false },
    });
  });
});
