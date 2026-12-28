import { AUTO_DELETE_MIN_DAYS } from '@evictarr/shared';

const DAY_MS = 86_400_000;

export interface TimerChange {
  /** New deleteAfterDays minus the old value. */
  shiftDays: number;
  autoDeleteBefore: boolean;
  autoDeleteAfter: boolean;
  now: Date;
}

/** The parts of a list (stored or submitted) that decide its deletion dates. */
export interface TimerSettings {
  enabled: boolean;
  actionConfig: { autoDelete: boolean; deleteAfterDays: number };
}

/**
 * The timer change for an edit from `before` to `after`. Pure. Auto-delete only acts on enabled
 * lists, and a disabled list is not evaluated, so its dates can be long overdue: re-enabling a
 * list with auto-delete on counts as turning auto-delete on (the 7-day floor applies).
 */
export function timerChange(before: TimerSettings, after: TimerSettings, now: Date): TimerChange {
  return {
    shiftDays: after.actionConfig.deleteAfterDays - before.actionConfig.deleteAfterDays,
    autoDeleteBefore: before.enabled && before.actionConfig.autoDelete,
    autoDeleteAfter: after.enabled && after.actionConfig.autoDelete,
    now,
  };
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
