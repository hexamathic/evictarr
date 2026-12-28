/** Raised when the media cache is busy (a sync or a delete is running). */
export class MediaBusyError extends Error {
  readonly statusCode = 409;
}

/**
 * In-process lock around everything that changes which media exists: library syncs and deletes.
 * Without it a sync that fetched Sonarr/Radarr before a delete could write the deleted item back
 * as present, and two delete requests could run side by side. Evictarr is a single process, so
 * an in-memory lock is enough (job_run still guards against overlapping runs of the same job).
 */
/** How often `whileWaiting` is called while a caller waits for the lock. */
export const LOCK_WAIT_BEAT_MS = 60_000;

export class MediaLock {
  private tail: Promise<void> = Promise.resolve();
  /** Holders plus waiters. */
  private pending = 0;

  get busy() {
    return this.pending > 0;
  }

  /**
   * Wait for the lock, then run. Syncs use this: they can wait for a short delete. A job passes
   * its heartbeat as `whileWaiting`, called every minute until the lock is free, so a run queued
   * behind a long one is not taken for dead (and started a second time).
   */
  async run<T>(fn: () => Promise<T>, whileWaiting?: () => void): Promise<T> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise((r) => (release = r));
    this.pending++;
    const timer = whileWaiting
      ? setInterval(() => safeBeat(whileWaiting), LOCK_WAIT_BEAT_MS)
      : null;
    timer?.unref?.();
    try {
      await prev;
      if (timer) clearInterval(timer);
      return await fn();
    } finally {
      if (timer) clearInterval(timer);
      this.pending--;
      release();
    }
  }

  /** Run only if the lock is free. User actions use this: they fail fast instead of queueing. */
  tryRun<T>(busyMessage: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy) return Promise.reject(new MediaBusyError(busyMessage));
    return this.run(fn);
  }
}

/**
 * A heartbeat is a DB write; it can throw (SQLITE_BUSY, the database closed during shutdown).
 * Thrown from a timer callback that would be an uncaught exception and take the process down, so
 * it is only logged: a missed beat at worst lets the run look stale sooner. The message is a
 * SQLite error and holds no secrets.
 */
function safeBeat(beat: () => void) {
  try {
    beat();
  } catch (err) {
    console.warn(
      `Job heartbeat failed while waiting for the media lock: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export const mediaLock = new MediaLock();
