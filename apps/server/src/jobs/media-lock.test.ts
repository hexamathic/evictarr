import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCK_WAIT_BEAT_MS, MediaBusyError, MediaLock } from './media-lock.js';

describe('MediaLock', () => {
  it('runs waiting callers one after another', async () => {
    const lock = new MediaLock();
    const order: string[] = [];
    let release!: () => void;
    const first = lock.run(async () => {
      order.push('first start');
      await new Promise<void>((r) => (release = r));
      order.push('first end');
    });
    const second = lock.run(async () => {
      order.push('second');
    });
    await Promise.resolve();
    expect(lock.busy).toBe(true);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['first start', 'first end', 'second']);
    expect(lock.busy).toBe(false);
  });

  it('tryRun fails fast while the lock is held, and works again after', async () => {
    const lock = new MediaLock();
    let release!: () => void;
    const held = lock.run(() => new Promise<void>((r) => (release = r)));
    await expect(lock.tryRun('busy', async () => 1)).rejects.toBeInstanceOf(MediaBusyError);
    release();
    await held;
    await expect(lock.tryRun('busy', async () => 2)).resolves.toBe(2);
  });

  it('releases the lock when the callback throws', async () => {
    const lock = new MediaLock();
    await expect(lock.run(async () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(lock.busy).toBe(false);
  });

  describe('whileWaiting', () => {
    afterEach(() => vi.useRealTimers());

    it('is called while waiting for the lock, and stops once it is held', async () => {
      vi.useFakeTimers();
      const lock = new MediaLock();
      let release!: () => void;
      const held = lock.run(() => new Promise<void>((r) => (release = r)));
      const beats: string[] = [];
      let finish!: () => void;
      const waiting = lock.run(
        () => {
          beats.push('got lock');
          return new Promise<void>((r) => (finish = r));
        },
        () => beats.push('beat'),
      );
      await vi.advanceTimersByTimeAsync(3 * LOCK_WAIT_BEAT_MS);
      expect(beats).toEqual(['beat', 'beat', 'beat']);
      release();
      await held;
      await vi.advanceTimersByTimeAsync(0);
      // Holding the lock: the job's own progress reports take over.
      await vi.advanceTimersByTimeAsync(3 * LOCK_WAIT_BEAT_MS);
      expect(beats).toEqual(['beat', 'beat', 'beat', 'got lock']);
      finish();
      await waiting;
    });

    it('a heartbeat that throws is logged, not thrown out of the timer', async () => {
      vi.useFakeTimers();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const lock = new MediaLock();
      let release!: () => void;
      const held = lock.run(() => new Promise<void>((r) => (release = r)));
      const waiting = lock.run(
        async () => 'ran',
        () => {
          throw new Error('SQLITE_BUSY: database is locked');
        },
      );
      // With fake timers, an error thrown in a timer callback rejects here (uncaught for real).
      await vi.advanceTimersByTimeAsync(2 * LOCK_WAIT_BEAT_MS);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(String(warn.mock.calls[0]![0])).toMatch(/heartbeat failed.*SQLITE_BUSY/);
      release();
      await held;
      await expect(waiting).resolves.toBe('ran');
      warn.mockRestore();
    });
  });
});
