import { z } from 'zod';

export const JobName = z.enum(['sync', 'auto-delete', 'lists']);
export type JobName = z.infer<typeof JobName>;

export const JobStatus = z.enum(['running', 'success', 'failed']);
export type JobStatus = z.infer<typeof JobStatus>;

export const JobTrigger = z.enum(['manual', 'schedule', 'startup']);
export type JobTrigger = z.infer<typeof JobTrigger>;

export const JobRunDto = z.object({
  id: z.number().int(),
  job: z.string(),
  status: JobStatus,
  trigger: JobTrigger,
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  stats: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
});
export type JobRunDto = z.infer<typeof JobRunDto>;

/** Items per source (Plex library, Sonarr/Radarr instance, Tautulli library), by key. */
export const SyncSourceCounts = z.record(
  z.string(),
  z.object({ label: z.string(), count: z.number() }),
);
export type SyncSourceCounts = z.infer<typeof SyncSourceCounts>;

export const SyncStats = z.object({
  durationMs: z.number(),
  plexItems: z.number(),
  arrItems: z.number(),
  tautulliRows: z.number(),
  matched: z.number(),
  unmatched: z.number(),
  ambiguous: z.number(),
  arrOnly: z.number(),
  removed: z.number(),
  sources: SyncSourceCounts,
  /** "Sync anyway": the shrink check was skipped. Auto-delete waits for a normal sync after it. */
  forced: z.boolean().optional(),
  /**
   * When the sync started fetching, holding the media lock (ISO). Deletes logged after this were
   * not seen by it. Missing in stats from before it was recorded.
   */
  fetchStartedAt: z.string().optional(),
  warnings: z.array(z.string()),
});
export type SyncStats = z.infer<typeof SyncStats>;

export const JobInfoDto = z.object({
  job: JobName,
  label: z.string(),
  running: z.boolean(),
  nextRunAt: z.string().nullable(),
  /** Why the job is idle or paused (e.g. "No list has auto-delete on"), or null. */
  note: z.string().nullable(),
  lastRun: JobRunDto.nullable(),
});
export type JobInfoDto = z.infer<typeof JobInfoDto>;

/** Errors of a sync that was stopped because a source returned far less than before. */
export const SYNC_SHRINK_ERROR_PREFIX = 'Sync stopped: ';

export const JobRunInput = z
  .object({
    /** Sync only: accept a source returning far fewer items than the last successful sync. */
    force: z.boolean().optional(),
  })
  .strict();
export type JobRunInput = z.infer<typeof JobRunInput>;
