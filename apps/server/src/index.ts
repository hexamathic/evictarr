import { loadConfig } from './config.js';
import { openDb } from './db/client.js';
import { buildApp } from './app.js';
import { version } from './version.js';
import { Scheduler } from './jobs/scheduler.js';
import { failInterruptedRuns, isJobRunning } from './jobs/runner.js';
import { cacheNeedsResync } from './sync/sync-job.js';

async function main() {
  const config = loadConfig();
  const db = openDb(config.dbPath, config.migrationsDir);
  const interrupted = failInterruptedRuns(db);
  const ctx = { config, db, scheduler: new Scheduler(db) };
  const app = await buildApp(ctx, {
    logger: {
      level: config.logLevel,
      redact: ['req.headers["x-api-key"]', 'req.headers["x-plex-token"]'],
    },
  });

  ctx.scheduler.setLogger(app.log);
  if (interrupted) app.log.warn(`${interrupted} job run(s) were interrupted by the last shutdown`);

  const shutdown = async (signal: string) => {
    app.log.info(`${signal} received, shutting down`);
    ctx.scheduler.stop();
    await app.close();
    db.$client.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  // EVICTARR_DISABLE_SCHEDULER=1 is used by the e2e tests, so no background sync races them.
  if (process.env.EVICTARR_DISABLE_SCHEDULER !== '1') {
    ctx.scheduler.start();
    if (cacheNeedsResync(db) && !isJobRunning(db, 'sync')) {
      app.log.info('The media cache is from an older version; syncing now');
      ctx.scheduler
        .trigger('sync', 'startup')
        .catch((err) => app.log.error({ err }, 'startup sync failed'));
    }
  } else app.log.warn('Scheduler disabled (EVICTARR_DISABLE_SCHEDULER=1)');
  app.log.info(
    `Evictarr ${version} listening on ${config.host}:${config.port} (config: ${config.configDir})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
