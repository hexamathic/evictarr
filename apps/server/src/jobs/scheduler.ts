import { Cron } from 'croner';
import type { FastifyBaseLogger } from 'fastify';
import type { JobInfoDto, JobName, JobRunDto, JobRunInput, JobTrigger } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { list } from '../db/schema.js';
import { getSetting } from '../settings.js';
import { runSyncLocked } from '../sync/sync-job.js';
import { evaluateAllLists } from '../lists/evaluate-list.js';
import { scheduleDueAt } from '../lists/schedule.js';
import { enabledServices } from '../services/service-repo.js';
import { autoDeleteLists, autoDeletePause, runAutoDeleteLocked } from './auto-delete.js';
import {
  finishedSince,
  isJobRunning,
  lastRun,
  runJob,
  toJobRunDto,
  type Beat,
  type Defer,
} from './runner.js';
import { mediaLock } from './media-lock.js';
import { notifyDeletedPerMode, notifyItemsAdded } from '../notifications/events.js';
import { recordDiskSnapshot } from '../disks/history.js';

const HOUR = 60 * 60 * 1000;
const RETRY_AFTER_FAILURE_MS = HOUR;

type ListRow = typeof list.$inferSelect;

interface RunContext {
  trigger: JobTrigger;
  now: Date;
  /** Progress heartbeat, so a long run is not mistaken for a dead one. */
  beat: Beat;
  /** Work for after the result is recorded and the media lock released (notifications). */
  defer: Defer;
}

interface JobDef {
  label: string;
  run: (db: Db, input: JobRunInput, ctx: RunContext) => Promise<Record<string, unknown>>;
  /** Whether there is anything for the job to do; a job with nothing to do is never due. */
  idleReason: (db: Db) => string | null;
  /**
   * When the job is next due. Interval jobs: `intervalMs` after the last run (a failed run is
   * retried after at most an hour). Others compute it themselves.
   */
  intervalMs?: (db: Db) => number;
  dueAt?: (db: Db) => number | null;
  /** Started right after a successful run of this job, if it has something to do. */
  then?: JobName;
  /** Shown on the Tasks page, e.g. why auto-delete is paused. */
  note?: (db: Db) => string | null;
  /** Hold the media lock for the whole run, until its result is recorded (decision 53). */
  holdsMediaLock?: boolean;
}

const hasSchedule = (l: ListRow) => l.schedule !== null;

const evaluationStats = (lists: ReturnType<typeof evaluateAllLists>) => ({
  lists: lists.results.length,
  listItemsAdded: lists.results.reduce((n, r) => n + r.added, 0),
  listItemsRemoved: lists.results.reduce((n, r) => n + r.removed, 0),
});

const jobs: Record<JobName, JobDef> = {
  sync: {
    label: 'Library sync',
    // Lists without their own schedule are re-evaluated after every successful sync. The whole
    // run holds the media lock, so an auto-delete queued behind it only starts once the result
    // (success, failure, forced) is recorded; notifications go out after the lock is released.
    holdsMediaLock: true,
    run: async (db, input, { beat, defer }) => {
      const stats = await runSyncLocked(db, { force: input.force, onProgress: beat });
      // Read now: the run may have waited for the lock.
      const lists = evaluateAllLists(db, new Date(), (l) => !hasSchedule(l));
      defer(() => notifyItemsAdded(db, lists.results));
      return {
        ...stats,
        ...evaluationStats(lists),
        warnings: [...stats.warnings, ...lists.errors],
      };
    },
    idleReason: (db) =>
      enabledServices(db).length === 0 ? 'No services are configured or enabled' : null,
    intervalMs: (db) => getSetting(db, 'sync.intervalHours') * HOUR,
    // After the sync run has finished and released the media lock (decisions 29, 53).
    then: 'auto-delete',
  },
  'auto-delete': {
    label: 'Automatic deletion',
    // Like the sync job, the whole run holds the media lock until its result is recorded, and
    // notifications go out afterwards: a slow webhook never keeps the run "running" (decision 56).
    holdsMediaLock: true,
    run: async (db, _input, { beat, defer }) => {
      // The job reads the time itself, once it holds the media lock (it may have waited).
      const { items, evaluations, ...stats } = await runAutoDeleteLocked(db, beat);
      // Fresh watch data can bring new items onto a list when it is re-evaluated at the end of
      // the run (e.g. a scheduled list).
      defer(async () => [
        ...(await notifyDeletedPerMode(db, { automatic: true, items })),
        ...(await notifyItemsAdded(db, evaluations)),
      ]);
      return stats;
    },
    idleReason: (db) =>
      autoDeleteLists(db).length === 0 ? 'No enabled list has auto-delete on' : null,
    intervalMs: () => HOUR,
    note: (db) => (autoDeleteLists(db).length === 0 ? null : autoDeletePause(db)),
  },
  lists: {
    label: 'Scheduled list evaluation',
    // Scheduled runs evaluate the lists whose cron time has passed; "Run now" evaluates every
    // enabled list that has its own schedule.
    run: async (db, _input, { trigger, now }) => {
      const lists = evaluateAllLists(
        db,
        now,
        (l) =>
          hasSchedule(l) &&
          (trigger === 'manual' || (listDueAt(l) !== null && listDueAt(l)! <= now.getTime())),
      );
      const notifyErrors = await notifyItemsAdded(db, lists.results);
      return { ...evaluationStats(lists), warnings: [...lists.errors, ...notifyErrors] };
    },
    idleReason: (db) =>
      scheduledLists(db).length === 0 ? 'No enabled list has its own schedule' : null,
    dueAt: (db) => {
      const times = scheduledLists(db)
        .map(listDueAt)
        .filter((t): t is number => t !== null);
      return times.length ? Math.min(...times) : null;
    },
  },
};

const scheduledLists = (db: Db) =>
  db
    .select()
    .from(list)
    .all()
    .filter((l) => l.enabled && hasSchedule(l));

const listDueAt = (l: ListRow) => scheduleDueAt(l.schedule!, l.lastEvaluatedAt, l.createdAt);

/**
 * In-process scheduler. A cron tick every few minutes checks whether each job is due, based on
 * the last run in job_run (and, for scheduled lists, their last evaluation). This survives
 * restarts (no run is missed or repeated) and picks up setting changes without re-creating cron
 * jobs.
 */
export class Scheduler {
  private cron: Cron | null = null;
  private snapshotting: Promise<void> | null = null;

  constructor(
    private readonly db: Db,
    private log?: FastifyBaseLogger,
  ) {}

  /** The app logger only exists after the app is built, which needs the scheduler. */
  setLogger(log: FastifyBaseLogger) {
    this.log = log;
  }

  start(pattern = '*/5 * * * *') {
    this.cron = new Cron(pattern, { protect: true }, () => this.tick());
    // Kick off due jobs shortly after startup without delaying boot.
    setTimeout(() => void this.tick('startup'), 5_000).unref();
  }

  stop() {
    this.cron?.stop();
    this.cron = null;
  }

  /** When a job is next due, or null if it has never run (interval jobs) / nothing to do. */
  dueAt(job: JobName): number | null {
    const def = jobs[job];
    if (def.dueAt) return def.dueAt(this.db);
    const last = lastRun(this.db, job);
    if (!last) return null;
    const interval = def.intervalMs!(this.db);
    const wait = last.status === 'failed' ? Math.min(interval, RETRY_AFTER_FAILURE_MS) : interval;
    return Date.parse(last.startedAt) + wait;
  }

  nextRunAt(job: JobName): string | null {
    if (jobs[job].idleReason(this.db)) return null;
    const dueAt = this.dueAt(job);
    // Jobs with their own times (scheduled lists) and none coming up: not "now".
    if (dueAt === null && jobs[job].dueAt) return null;
    // Interval jobs that never ran are due at once.
    const due = dueAt ?? Date.now();
    // Next cron tick at or after the due time.
    const next = this.cron?.nextRun(new Date(Math.max(due, Date.now()) - 1));
    return (next ?? new Date(due)).toISOString();
  }

  isDue(job: JobName, now = Date.now()): boolean {
    const def = jobs[job];
    if (def.idleReason(this.db)) return false;
    const due = this.dueAt(job);
    // Interval jobs that never ran are due; jobs with their own times are due when one passed.
    if (due === null) return !def.dueAt;
    return now >= due;
  }

  async tick(trigger: JobTrigger = 'schedule') {
    // Alongside the jobs, not behind them: a long sync must not delay the hourly snapshot.
    // Awaited at the end, so a tick is over when it resolves (it never rejects).
    const snapshot = this.snapshotDisks();
    for (const job of Object.keys(jobs) as JobName[]) {
      if (!this.isDue(job) || isJobRunning(this.db, job)) continue;
      await this.trigger(job, trigger).catch((err) =>
        this.log?.error({ err, job }, 'job failed to start'),
      );
    }
    await snapshot;
  }

  /**
   * Hourly usage of media disks (disks/history.ts). Not a job (no job_run row) and best effort:
   * a failure is logged and never thrown. Resolves when the snapshot in progress is done.
   */
  snapshotDisks(): Promise<void> {
    this.snapshotting ??= recordDiskSnapshot(this.db)
      .then((result) => {
        if ('recorded' in result) this.log?.debug({ ...result }, 'disk usage recorded');
      })
      .catch((err) => this.log?.warn({ err }, 'disk usage snapshot failed'))
      .finally(() => {
        this.snapshotting = null;
      });
    return this.snapshotting;
  }

  async trigger(job: JobName, trigger: JobTrigger, input: JobRunInput = {}): Promise<JobRunDto> {
    this.log?.info({ job, trigger, ...input }, 'job started');
    const def = jobs[job];
    const run = await runJob(
      this.db,
      job,
      trigger,
      (beat, defer) => def.run(this.db, input, { trigger, now: new Date(), beat, defer }),
      def.holdsMediaLock ? { lock: mediaLock } : {},
    );
    if (run.status === 'failed') this.log?.warn({ job, error: run.error }, 'job failed');
    else this.log?.info({ job, stats: run.stats }, 'job finished');
    const next = def.then;
    // Not when `next` already finished a run after this one: it held the media lock after this
    // run's result was recorded (both record their result under the lock), so it has done what
    // the follow-up would do. This run's deferred notifications may have taken a while.
    if (
      run.status === 'success' &&
      next &&
      !jobs[next].idleReason(this.db) &&
      !isJobRunning(this.db, next) &&
      !finishedSince(this.db, next, run.finishedAt!)
    ) {
      await this.trigger(next, trigger).catch((err) =>
        this.log?.error({ err, job: next }, 'job failed to start'),
      );
    }
    return run;
  }

  info(): JobInfoDto[] {
    return (Object.keys(jobs) as JobName[]).map((job) => {
      const last = lastRun(this.db, job);
      const def = jobs[job];
      return {
        job,
        label: def.label,
        running: isJobRunning(this.db, job),
        nextRunAt: this.nextRunAt(job),
        note: def.idleReason(this.db) ?? def.note?.(this.db) ?? null,
        lastRun: last ? toJobRunDto(last) : null,
      };
    });
  }
}
