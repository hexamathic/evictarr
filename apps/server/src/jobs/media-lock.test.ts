import { describe, expect, it } from 'vitest';
import { MediaBusyError, MediaLock } from './media-lock.js';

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
});
