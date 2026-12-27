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
export class MediaLock {
  private tail: Promise<void> = Promise.resolve();
  /** Holders plus waiters. */
  private pending = 0;

  get busy() {
    return this.pending > 0;
  }

  /** Wait for the lock, then run. Syncs use this: they can wait for a short delete. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise((r) => (release = r));
    this.pending++;
    try {
      await prev;
      return await fn();
    } finally {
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

export const mediaLock = new MediaLock();
