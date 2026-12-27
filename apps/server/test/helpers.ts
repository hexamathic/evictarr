import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/client.js';
import type { AppContext } from '../src/context.js';
import { Scheduler } from '../src/jobs/scheduler.js';

export function createTestContext(): AppContext {
  const dir = mkdtempSync(join(tmpdir(), 'evictarr-test-'));
  const config = {
    ...loadConfig({ EVICTARR_CONFIG_DIR: dir }),
    publicDir: resolve(dir, 'no-ui'),
  };
  const db = openDb(':memory:', config.migrationsDir);
  return { config, db, scheduler: new Scheduler(db) };
}
