import { Cron } from 'croner';
import type { FastifyBaseLogger } from 'fastify';
import type { JobInfoDto, JobName, JobRunDto, JobRunInput, JobTrigger } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { getSetting } from '../settings.js';
import { runSync } from '../sync/sync-job.js';
import { evaluateAllLists } from '../lists/evaluate-list.js';
import { enabledServices } from '../services/service-repo.js';
import { isJobRunning, lastRun, runJob, toJobRunDto } from './runner.js';

const HOUR = 60 * 60 * 1000;
const RETRY_AFTER_FAILURE_MS = HOUR;

interface JobDef {
  label: string;
  run: (db: Db, input: JobRunInput) => Promise<Record<string, unknown>>;
  /** Interval between scheduled runs, read fresh each tick so setting changes apply at once. */
  intervalMs: (db: Db) => number;
}

const jobs: Record<JobName, JobDef> = {
  sync: {
    label: 'Library sync',
    // Lists are re-evaluated after every successful sync, against the fresh cache.
    run: async (db, input) => {
      const stats = await runSync(db, { force: input.force });
      const lists = evaluateAllLists(db);
      return {
        ...stats,
        lists: lists.results.length,
        listItemsAdded: lists.results.reduce((n, r) => n + r.added, 0),
        listItemsRemoved: lists.results.reduce((n, r) => n + r.removed, 0),
        warnings: [...stats.warnings, ...lists.errors],
      };
    },
    intervalMs: (db) => getSetting(db, 'sync.intervalHours') * HOUR,
  },
};

/**
 * In-process scheduler. A cron tick every few minutes checks whether each job is due, based on
 * the last run in job_run. This survives restarts (no run is missed or repeated) and picks up
 * interval changes without re-creating cron jobs.
 */
export class Scheduler {
  private cron: Cron | null = null;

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

  /**
   * When a job is next due: `interval` after the last successful run, but a failed attempt is
   * retried after at most an hour (a service being down briefly should not stall the cache).
   */
  dueAt(job: JobName): number | null {
    const last = lastRun(this.db, job);
    if (!last) return null;
    const interval = jobs[job].intervalMs(this.db);
    const wait = last.status === 'failed' ? Math.min(interval, RETRY_AFTER_FAILURE_MS) : interval;
    return Date.parse(last.startedAt) + wait;
  }

  nextRunAt(job: JobName): string | null {
    const due = this.dueAt(job);
    if (due === null) return null;
    // Next cron tick at or after the due time.
    const next = this.cron?.nextRun(new Date(Math.max(due, Date.now()) - 1));
    return (next ?? new Date(due)).toISOString();
  }

  isDue(job: JobName, now = Date.now()): boolean {
    if (job === 'sync' && enabledServices(this.db).length === 0) return false;
    const due = this.dueAt(job);
    return due === null || now >= due;
  }

  async tick(trigger: JobTrigger = 'schedule') {
    for (const job of Object.keys(jobs) as JobName[]) {
      if (!this.isDue(job) || isJobRunning(this.db, job)) continue;
      await this.trigger(job, trigger).catch((err) =>
        this.log?.error({ err, job }, 'job failed to start'),
      );
    }
  }

  async trigger(job: JobName, trigger: JobTrigger, input: JobRunInput = {}): Promise<JobRunDto> {
    this.log?.info({ job, trigger, ...input }, 'job started');
    const run = await runJob(this.db, job, trigger, () => jobs[job].run(this.db, input));
    if (run.status === 'failed') this.log?.warn({ job, error: run.error }, 'job failed');
    else this.log?.info({ job, stats: run.stats }, 'job finished');
    return run;
  }

  info(): JobInfoDto[] {
    return (Object.keys(jobs) as JobName[]).map((job) => {
      const last = lastRun(this.db, job);
      return {
        job,
        label: jobs[job].label,
        running: isJobRunning(this.db, job),
        nextRunAt: this.nextRunAt(job),
        lastRun: last ? toJobRunDto(last) : null,
      };
    });
  }
}
