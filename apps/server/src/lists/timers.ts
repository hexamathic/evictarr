import { AUTO_DELETE_MIN_DAYS } from '@evictarr/shared';

const DAY_MS = 86_400_000;

export interface TimerChange {
  /** New deleteAfterDays minus the old value. */
  shiftDays: number;
  autoDeleteBefore: boolean;
  autoDeleteAfter: boolean;
  now: Date;
}

/** Whether a list edit can change the deletion dates of its active items. */
export const changesTimers = (c: Omit<TimerChange, 'now'>) =>
  c.shiftDays !== 0 || (c.autoDeleteAfter && !c.autoDeleteBefore);

/**
 * An active item's deletion date after a list edit. Pure.
 *
 * - Changing deleteAfterDays shifts the date by the difference, so a timer that was reset by hand
 *   stays reset (decision 19).
 * - With auto-delete on, an edit never makes an item due within AUTO_DELETE_MIN_DAYS from now:
 *   turning auto-delete on lifts every date to at least now + the minimum, and shortening the
 *   days stops at that floor (dates that were already closer are left as they were, never moved
 *   closer still).
 */
export function shiftedDeleteAt(deleteAt: string, change: TimerChange): string {
  const old = Date.parse(deleteAt);
  let next = old + change.shiftDays * DAY_MS;
  if (change.autoDeleteAfter) {
    const floor = change.now.getTime() + AUTO_DELETE_MIN_DAYS * DAY_MS;
    const limit = change.autoDeleteBefore ? Math.min(old, floor) : floor;
    next = Math.max(next, limit);
  }
  return new Date(next).toISOString();
}
