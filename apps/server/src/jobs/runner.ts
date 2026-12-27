import { and, desc, eq, gt } from 'drizzle-orm';
import type { JobName, JobRunDto, JobTrigger } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { jobRun } from '../db/schema.js';

export class JobAlreadyRunningError extends Error {
  readonly statusCode = 409;
  constructor(job: string) {
    super(`The ${job} job is already running`);
  }
}

/** A run that has been "running" longer than this is considered dead and no longer blocks. */
const STALE_AFTER_MS = 2 * 60 * 60 * 1000;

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
  fn: () => Promise<T>,
): Promise<JobRunDto> {
  const run = db.transaction((tx) => {
    const staleBefore = new Date(Date.now() - STALE_AFTER_MS).toISOString();
    const running = tx
      .select({ id: jobRun.id })
      .from(jobRun)
      .where(
        and(eq(jobRun.job, job), eq(jobRun.status, 'running'), gt(jobRun.startedAt, staleBefore)),
      )
      .get();
    if (running) throw new JobAlreadyRunningError(job);
    return tx
      .insert(jobRun)
      .values({ job, trigger, status: 'running', startedAt: new Date().toISOString() })
      .returning()
      .get();
  });

  try {
    const stats = await fn();
    const done = db
      .update(jobRun)
      .set({ status: 'success', finishedAt: new Date().toISOString(), stats })
      .where(eq(jobRun.id, run.id))
      .returning()
      .get();
    return toJobRunDto(done);
  } catch (err) {
    const done = db
      .update(jobRun)
      .set({
        status: 'failed',
        finishedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      })
      .where(eq(jobRun.id, run.id))
      .returning()
      .get();
    return toJobRunDto(done);
  }
}

export function isJobRunning(db: Db, job: JobName): boolean {
  const staleBefore = new Date(Date.now() - STALE_AFTER_MS).toISOString();
  return !!db
    .select({ id: jobRun.id })
    .from(jobRun)
    .where(
      and(eq(jobRun.job, job), eq(jobRun.status, 'running'), gt(jobRun.startedAt, staleBefore)),
    )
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
