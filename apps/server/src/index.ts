import { loadConfig } from './config.js';
import { openDb } from './db/client.js';
import { buildApp } from './app.js';
import { version } from './version.js';

async function main() {
  const config = loadConfig();
  const db = openDb(config.dbPath, config.migrationsDir);
  const app = await buildApp(
    { config, db },
    {
      logger: {
        level: config.logLevel,
        redact: ['req.headers["x-api-key"]', 'req.headers["x-plex-token"]'],
      },
    },
  );

  const shutdown = async (signal: string) => {
    app.log.info(`${signal} received, shutting down`);
    await app.close();
    db.$client.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    `Evictarr ${version} listening on ${config.host}:${config.port} (config: ${config.configDir})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
