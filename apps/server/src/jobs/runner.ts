import { and, desc, eq, gt, gte, sql } from 'drizzle-orm';
import type { JobName, JobRunDto, JobTrigger } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { jobRun } from '../db/schema.js';
import type { MediaLock } from './media-lock.js';

export class JobAlreadyRunningError extends Error {
  readonly statusCode = 409;
  constructor(job: string) {
    super(`The ${job} job is already running`);
  }
}

/**
 * A run with no sign of progress for this long is considered dead and no longer blocks. Jobs
 * report progress through `beat()` (sync: per source fetched; auto-delete: per item), so a long
 * sync of a big library stays alive however long it takes, while a hung one is noticed.
 */
export const STALE_AFTER_MS = 30 * 60 * 1000;

/** Running and with recent progress (or started recently, for rows from before heartbeats). */
const alive = (job: JobName, now = Date.now()) =>
  and(
    eq(jobRun.job, job),
    eq(jobRun.status, 'running'),
    gt(
      sql`coalesce(${jobRun.heartbeatAt}, ${jobRun.startedAt})`,
      new Date(now - STALE_AFTER_MS).toISOString(),
    ),
  );

/** Called by a job to show it is still making progress. Cheap; throttled to one write per 10 s. */
export type Beat = () => void;

/**
 * Registers work to run once the run's result is recorded and its lock (if any) released, such
 * as notifications (a slow webhook must never hold the media lock). Returns warnings, which are
 * added to the run's stats.
 */
export type Defer = (after: () => Promise<string[]>) => void;

export interface RunJobOptions {
  /**
   * Hold this lock for the whole run, until its result is recorded in job_run. A run queued on
   * the lock then never sees this one as still running (decision 53). Waiting for it beats.
   */
  lock?: MediaLock;
}

type JobRunRow = typeof jobRun.$inferSelect;

export function toJobRunDto(row: JobRunRow): JobRunDto {
  return {
    id: row.id,
    job: row.job,
    status: row.status,
    trigger: row.trigger,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    stats: row.stats ?? null,
    error: row.error,
  };
}

/** Mark runs left "running" by a crash or restart as failed. Call once on startup. */
export function failInterruptedRuns(db: Db): number {
  return db
    .update(jobRun)
    .set({
      status: 'failed',
      finishedAt: new Date().toISOString(),
      error: 'Interrupted by a restart',
    })
    .where(eq(jobRun.status, 'running'))
    .run().changes;
}

/**
 * Run a job with a DB-backed lock: a job_run row is inserted as "running" inside a transaction
 * only if no fresh running row exists for the same job, so two triggers can never overlap.
 */
export async function runJob<T extends Record<string, unknown>>(
  db: Db,
  job: JobName,
  trigger: JobTrigger,
  fn: (beat: Beat, defer: Defer) => Promise<T>,
  opts: RunJobOptions = {},
): Promise<JobRunDto> {
  const run = db.transaction((tx) => {
    const running = tx.select({ id: jobRun.id }).from(jobRun).where(alive(job)).get();
    if (running) throw new JobAlreadyRunningError(job);
    const ts = new Date().toISOString();
    return tx
      .insert(jobRun)
      .values({ job, trigger, status: 'running', startedAt: ts, heartbeatAt: ts })
      .returning()
      .get();
  });

  let lastBeat = 0;
  const beat: Beat = () => {
    if (Date.now() - lastBeat < 10_000) return;
    lastBeat = Date.now();
    db.update(jobRun)
      .set({ heartbeatAt: new Date(lastBeat).toISOString() })
      .where(eq(jobRun.id, run.id))
      .run();
  };
  const deferred: (() => Promise<string[]>)[] = [];
  const defer: Defer = (after) => void deferred.push(after);

  /** Run the job and record its result. Never throws. */
  const settle = async (): Promise<JobRunRow> => {
    try {
      const stats = await fn(beat, defer);
      return db
        .update(jobRun)
        .set({ status: 'success', finishedAt: new Date().toISOString(), stats })
        .where(eq(jobRun.id, run.id))
        .returning()
        .get();
    } catch (err) {
      deferred.length = 0;
      return db
        .update(jobRun)
        .set({
          status: 'failed',
          finishedAt: new Date().toISOString(),
          error: err instanceof Error ? err.message : String(err),
        })
        .where(eq(jobRun.id, run.id))
        .returning()
        .get();
    }
  };
  let done = opts.lock ? await opts.lock.run(settle, beat) : await settle();

  // After the result is recorded and the lock released (decision 38: a failing webhook never
  // fails a job; its warnings are added to the finished run).
  const warnings: string[] = [];
  for (const after of deferred) {
    // try/catch, not .catch(): a step that throws before returning a promise is caught too.
    try {
      warnings.push(...(await after()));
    } catch (err) {
      warnings.push(`Follow-up step failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (warnings.length > 0) {
    const stats = done.stats ?? {};
    const before = Array.isArray(stats.warnings) ? (stats.warnings as string[]) : [];
    done = db
      .update(jobRun)
      .set({ stats: { ...stats, warnings: [...before, ...warnings] } })
      .where(eq(jobRun.id, run.id))
      .returning()
      .get();
  }
  return toJobRunDto(done);
}

export function isJobRunning(db: Db, job: JobName, now = Date.now()): boolean {
  return !!db.select({ id: jobRun.id }).from(jobRun).where(alive(job, now)).get();
}

/**
 * Whether a run of the job finished at or after `since`. The same millisecond counts: when both
 * runs record their result under the media lock, a tie cannot tell their order; skipping a
 * follow-up only delays it to the job's next due time, while a second run could re-send a DELETE
 * that was just answered.
 */
export function finishedSince(db: Db, job: JobName, since: string): boolean {
  return !!db
    .select({ id: jobRun.id })
    .from(jobRun)
    .where(and(eq(jobRun.job, job), gte(jobRun.finishedAt, since)))
    .get();
}

export function lastRun(db: Db, job: JobName, status?: JobRunRow['status']): JobRunRow | undefined {
  return db
    .select()
    .from(jobRun)
    .where(status ? and(eq(jobRun.job, job), eq(jobRun.status, status)) : eq(jobRun.job, job))
    .orderBy(desc(jobRun.startedAt), desc(jobRun.id))
    .limit(1)
    .get();
}

export function recentRuns(db: Db, limit = 50): JobRunRow[] {
  return db
    .select()
    .from(jobRun)
    .orderBy(desc(jobRun.startedAt), desc(jobRun.id))
    .limit(limit)
    .all();
}
