import { describe, expect, it } from 'vitest';
import { maskUrl } from '@evictarr/shared';
import { deletedMessage, itemsAddedMessage, toDiscord, toWebhook } from './format.js';

const GB = 1024 ** 3;

describe('itemsAddedMessage', () => {
  it('is null when nothing was added', () => {
    expect(itemsAddedMessage([])).toBeNull();
    expect(itemsAddedMessage([{ listName: 'A', autoDelete: false, items: [] }])).toBeNull();
  });

  it.each([
    [
      'one list',
      [
        {
          listName: 'Old',
          autoDelete: true,
          items: [{ title: 'X', sizeBytes: GB, deleteAt: '2025-02-01T00:00:00Z' }],
        },
      ],
      '1 item added to "Old"',
      'Old: 1 (deleted automatically)',
      'Old · 1.0 GB · deleted on 2025-02-01',
    ],
    [
      'two lists',
      [
        {
          listName: 'A',
          autoDelete: false,
          items: [{ title: 'X', sizeBytes: null, deleteAt: null }],
        },
        {
          listName: 'B',
          autoDelete: false,
          items: [{ title: 'Y', sizeBytes: 2 * GB, deleteAt: null }],
        },
      ],
      '2 items added to 2 lists',
      'A: 1 (to review) · B: 1 (to review)',
      'A · unknown size',
    ],
    [
      'a review list, whose items still have a stored date',
      [
        {
          listName: 'Review',
          autoDelete: false,
          items: [{ title: 'X', sizeBytes: GB, deleteAt: '2025-02-01T00:00:00Z' }],
        },
      ],
      '1 item added to "Review"',
      'Review: 1 (to review)',
      'Review · 1.0 GB',
    ],
  ])('%s', (_name, groups, title, summary, firstDetail) => {
    const msg = itemsAddedMessage(groups)!;
    expect(msg.title).toBe(title);
    expect(msg.summary).toBe(summary);
    expect(msg.items[0]!.detail).toBe(firstDetail);
  });
});

describe('deletedMessage', () => {
  type Outcome = 'deleted' | 'wouldDelete' | 'unknown' | 'rejected' | 'refused';
  const item = (outcome: Outcome, gb = 1, title = 'T') => ({
    title,
    listName: 'L',
    sizeBytes: gb * GB,
    outcome,
    message: outcome === 'unknown' ? 'timed out' : outcome === 'refused' ? 'Whitelisted' : 'Done',
  });

  it.each<[boolean, boolean, ReturnType<typeof item>[], string, string]>([
    [
      false,
      true,
      [item('deleted'), item('deleted', 2)],
      '2 items deleted automatically',
      '3.0 GB freed',
    ],
    [
      true,
      true,
      [item('wouldDelete'), item('refused')],
      'Dry run: 1 item would have been deleted automatically',
      '1.0 GB would be freed · 1 skipped or failed (see Activity)',
    ],
    [false, false, [item('deleted')], '1 item deleted by hand', '1.0 GB freed'],
    [
      false,
      true,
      [item('unknown', 15)],
      '1 delete sent automatically without a clear result',
      '1 sent, result unknown (may be deleted; the next sync shows)',
    ],
    [
      false,
      true,
      [item('deleted'), item('unknown', 2), item('rejected')],
      '1 item deleted automatically',
      '1.0 GB freed · 1 sent, result unknown (may be deleted; the next sync shows) · 1 skipped or failed (see Activity)',
    ],
  ])('dryRun %s, automatic %s: %s', (dryRun, automatic, items, title, summary) => {
    const msg = deletedMessage({ dryRun, automatic, items })!;
    expect(msg.title).toBe(title);
    expect(msg.summary).toBe(summary);
  });

  it('lists result-unknown items on their own, never as deleted or skipped', () => {
    const msg = deletedMessage({
      dryRun: false,
      automatic: true,
      items: [item('deleted', 1, 'Done'), item('unknown', 2, 'Tenet'), item('refused', 1, 'Kept')],
    })!;
    expect(msg.items).toEqual([
      { title: 'Done', detail: 'L · 1.0 GB' },
      { title: 'Tenet', detail: 'L · 2.0 GB · result unknown' },
    ]);
    expect(msg.data).toMatchObject({
      deleted: [expect.objectContaining({ title: 'Done' })],
      unconfirmed: [{ title: 'Tenet', listName: 'L', sizeBytes: 2 * GB, reason: 'timed out' }],
      notDeleted: [{ title: 'Kept', reason: 'Whitelisted' }],
    });
  });

  it.each<[string, Outcome[]]>([
    ['nothing was deleted', ['refused']],
    ['only clear refusals', ['refused', 'rejected']],
    ['no items', []],
  ])('is null when %s', (_case, outcomes) => {
    expect(
      deletedMessage({ dryRun: false, automatic: true, items: outcomes.map((o) => item(o)) }),
    ).toBeNull();
  });
});

describe('toDiscord', () => {
  it('builds one embed, escapes markdown, never pings, and caps the item list', () => {
    const msg = itemsAddedMessage([
      {
        listName: 'L',
        autoDelete: false,
        items: Array.from({ length: 20 }, (_, i) => ({
          title: i === 0 ? '@everyone *bold* `x`' : `Movie ${i}`,
          sizeBytes: GB,
          deleteAt: null,
        })),
      },
    ])!;
    const body = toDiscord(msg);
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.embeds).toHaveLength(1);
    const d = body.embeds[0]!.description;
    expect(d).toContain('@everyone \\*bold\\* \\`x\\`');
    expect(d).toContain('…and 5 more');
    expect(d.length).toBeLessThanOrEqual(4096);
  });
});

describe('toWebhook', () => {
  it('has stable top-level fields', () => {
    const body = toWebhook(
      deletedMessage({
        dryRun: true,
        automatic: true,
        items: [{ title: 'T', listName: null, sizeBytes: 0, outcome: 'wouldDelete', message: '' }],
      })!,
    );
    expect(body).toMatchObject({ event: 'media.deleted', dryRun: true, items: [{ title: 'T' }] });
    expect(typeof body.sentAt).toBe('string');
  });
});

describe('maskUrl', () => {
  it.each([
    ['https://discord.com/api/webhooks/123/abcdefSECRET', 'https://discord.com/••••CRET'],
    ['http://hooks.local:8080/x?token=zzzz9', 'http://hooks.local:8080/••••zzz9'],
  ])('%s', (url, masked) => {
    expect(maskUrl(url)).toBe(masked);
    expect(maskUrl(url)).not.toContain('SECRET');
  });
});
