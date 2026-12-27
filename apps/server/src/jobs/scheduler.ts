import { Cron } from 'croner';
import type { FastifyBaseLogger } from 'fastify';
import type { JobInfoDto, JobName, JobRunDto, JobTrigger } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { getSetting } from '../settings.js';
import { runSync } from '../sync/sync-job.js';
import { enabledServices } from '../services/service-repo.js';
import { isJobRunning, lastRun, runJob, toJobRunDto } from './runner.js';

const HOUR = 60 * 60 * 1000;

interface JobDef {
  label: string;
  run: (db: Db) => Promise<Record<string, unknown>>;
  /** Interval between scheduled runs, read fresh each tick so setting changes apply at once. */
  intervalMs: (db: Db) => number;
}

const jobs: Record<JobName, JobDef> = {
  sync: {
    label: 'Library sync',
    run: async (db) => ({ ...(await runSync(db)) }),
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

  nextRunAt(job: JobName): string | null {
    const last = lastRun(this.db, job);
    if (!last) return null;
    const due = Date.parse(last.startedAt) + jobs[job].intervalMs(this.db);
    // Next cron tick at or after the due time.
    const next = this.cron?.nextRun(new Date(Math.max(due, Date.now()) - 1));
    return (next ?? new Date(due)).toISOString();
  }

  isDue(job: JobName, now = Date.now()): boolean {
    if (job === 'sync' && enabledServices(this.db).length === 0) return false;
    const last = lastRun(this.db, job);
    if (!last) return true;
    return now - Date.parse(last.startedAt) >= jobs[job].intervalMs(this.db);
  }

  async tick(trigger: JobTrigger = 'schedule') {
    for (const job of Object.keys(jobs) as JobName[]) {
      if (!this.isDue(job) || isJobRunning(this.db, job)) continue;
      await this.trigger(job, trigger).catch((err) =>
        this.log?.error({ err, job }, 'job failed to start'),
      );
    }
  }

  async trigger(job: JobName, trigger: JobTrigger): Promise<JobRunDto> {
    this.log?.info({ job, trigger }, 'job started');
    const run = await runJob(this.db, job, trigger, () => jobs[job].run(this.db));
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
