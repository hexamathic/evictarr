import type { Db } from './db/client.js';
import type { AppConfig } from './config.js';
import type { Scheduler } from './jobs/scheduler.js';

/** Dependencies shared by routes and jobs. Created once in main and injected (tests build their own). */
export interface AppContext {
  config: AppConfig;
  db: Db;
  scheduler: Scheduler;
}
