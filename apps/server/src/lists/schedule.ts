import { Cron } from 'croner';

/**
 * Per-list evaluation schedules. A list with a cron expression is evaluated when the expression's
 * next time after its last evaluation has passed; the scheduler checks that every tick (decision
 * 10), so a list is evaluated within one tick (5 minutes) of its time and nothing is missed or
 * repeated across restarts. Lists without a schedule are evaluated after every library sync.
 */

/** A readable problem with a cron expression, or null if it is valid. */
export function scheduleProblem(expr: string): string | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) {
    return 'Use a cron expression with 5 fields: minute hour day-of-month month day-of-week';
  }
  try {
    const next = new Cron(expr).nextRun();
    if (!next) return 'This schedule never runs';
  } catch (err) {
    return `Invalid schedule: ${(err as Error).message}`;
  }
  return null;
}

/** When a list with this schedule is next due, given when it was last evaluated. */
export function scheduleDueAt(expr: string, lastEvaluatedAt: string | null, createdAt: string) {
  try {
    const next = new Cron(expr).nextRun(new Date(lastEvaluatedAt ?? createdAt));
    return next ? next.getTime() : null;
  } catch {
    return null; // Validated on save; a broken stored value just never runs.
  }
}
