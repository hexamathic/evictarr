import { describe, expect, it } from 'vitest';
import { deletionNote, shortDate, type AutoState, type DeletionNoteInput } from './deletion-note';

const DAY = 86_400_000;
const GB = 1024 ** 3;
const now = Date.parse('2026-06-15T12:00:00Z');
const iso = (offsetDays: number) => new Date(now + offsetDays * DAY).toISOString();

/** Joined 30 days ago, due in 20 days, matched, 5 GB. */
const item = (
  over: Partial<Omit<DeletionNoteInput, 'media'>> = {},
  media: Partial<DeletionNoteInput['media']> = {},
): DeletionNoteInput => ({
  deleteAt: iso(20),
  addedAt: iso(-30),
  ...over,
  media: { matchStatus: 'matched', arrServiceId: 1, arrId: 1, sizeBytes: 5 * GB, ...media },
});

const notMatched =
  'Not matched to exactly one Sonarr/Radarr item, so it is never deleted automatically';

describe('deletionNote', () => {
  it('is null without a deletion date', () => {
    expect(deletionNote(item({ deleteAt: null }), 'live', 100, now)).toBeNull();
  });

  it.each<[string, DeletionNoteInput, AutoState, Record<string, unknown>]>([
    // Not due, nothing in the way: just the date.
    [
      'not due, live',
      item(),
      'live',
      { when: 'in 20 days', overdue: false, automatic: true, note: null, reason: null },
    ],
    ['not due, dry run', item(), 'dry', { note: null, automatic: true }],
    ['not due, paused', item(), 'paused', { note: null, automatic: true }],
    // Due, nothing in the way: what happens next.
    [
      'due, live',
      item({ deleteAt: iso(-1) }),
      'live',
      { when: 'due now', overdue: true, note: 'at the next check', warning: false },
    ],
    ['due, dry run', item({ deleteAt: iso(-1) }), 'dry', { note: 'dry run: logged only' }],
    ['due, paused', item({ deleteAt: iso(-1) }), 'paused', { note: 'auto-delete paused' }],
    // Auto-delete on but the list disabled: as before, no blockers or icon.
    [
      'disabled list, due',
      item({ deleteAt: iso(-1) }, { matchStatus: 'unmatched' }),
      'off',
      { note: 'delete by hand', automatic: false, warning: false, reason: null },
    ],
    ['disabled list, not due', item(), 'off', { note: null, automatic: false }],
    // Per-item blockers, due or not.
    [
      'unmatched',
      item({}, { matchStatus: 'unmatched', arrServiceId: null, arrId: null }),
      'live',
      { note: "won't auto-delete", reason: notMatched, warning: true, automatic: false },
    ],
    [
      'ambiguous, due',
      item({ deleteAt: iso(-1) }, { matchStatus: 'ambiguous' }),
      'dry',
      { note: "won't auto-delete", reason: notMatched, overdue: true },
    ],
    ['arr only is deletable', item({}, { matchStatus: 'arr_only' }), 'live', { note: null }],
    ['no arr service', item({}, { arrServiceId: null }), 'live', { reason: notMatched }],
    ['no arr id', item({}, { arrId: null }), 'paused', { reason: notMatched }],
    [
      'unknown size',
      item({}, { sizeBytes: null }),
      'live',
      {
        note: "won't auto-delete",
        reason: 'Its size is unknown, so it is never deleted automatically',
        warning: true,
      },
    ],
    [
      'larger than the limit',
      item({ deleteAt: iso(-1) }, { sizeBytes: 101 * GB }),
      'live',
      {
        note: "won't auto-delete",
        reason: 'Larger than the 100 GB limit per 24 hours, so it is never deleted automatically',
      },
    ],
    ['exactly the limit', item({}, { sizeBytes: 100 * GB }), 'live', { note: null }],
    // The 7-day minimum, measured from when the item joined the list.
    [
      'due but joined 2 days ago',
      item({ deleteAt: iso(-1), addedAt: iso(-2) }),
      'live',
      { note: `held until ${shortDate(now + 5 * DAY)}`, warning: false, automatic: true },
    ],
    [
      'due, joined exactly 7 days ago',
      item({ deleteAt: iso(-1), addedAt: iso(-7) }),
      'live',
      { note: 'at the next check' },
    ],
    [
      'joined 2 days ago, not due',
      item({ addedAt: iso(-2) }),
      'live',
      { note: null, reason: null },
    ],
    [
      'unmatched beats the hold',
      item({ deleteAt: iso(-1), addedAt: iso(-2) }, { matchStatus: 'unmatched' }),
      'live',
      { note: "won't auto-delete" },
    ],
  ])('%s', (_name, input, auto, expected) => {
    expect(deletionNote(input, auto, 100, now)).toMatchObject(expected);
  });

  it('skips the size limit until settings have loaded', () => {
    expect(deletionNote(item({}, { sizeBytes: 500 * GB }), 'live', null, now)?.note).toBeNull();
  });
});
