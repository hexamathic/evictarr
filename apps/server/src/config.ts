import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export interface AppConfig {
  configDir: string;
  dbPath: string;
  port: number;
  host: string;
  /** Directory with drizzle migrations. */
  migrationsDir: string;
  /** Built SPA. May not exist in development (Vite serves the UI then). */
  publicDir: string;
  logLevel: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // In dev (tsx) `here` is src/, in the bundle it is dist/. Both sit next to drizzle/ via ..
  const serverRoot = resolve(here, '..');
  const isBundle = here.endsWith('dist');
  const configDir = resolve(env.EVICTARR_CONFIG_DIR ?? resolve(serverRoot, '../../.dev-config'));
  mkdirSync(configDir, { recursive: true });
  return {
    configDir,
    dbPath: env.EVICTARR_DB_PATH ?? resolve(configDir, 'evictarr.db'),
    port: Number(env.EVICTARR_PORT ?? env.PORT ?? 7474),
    host: env.EVICTARR_HOST ?? '0.0.0.0',
    migrationsDir: isBundle ? resolve(here, 'drizzle') : resolve(serverRoot, 'drizzle'),
    publicDir: isBundle ? resolve(here, 'public') : resolve(serverRoot, '../web/dist'),
    logLevel: env.EVICTARR_LOG_LEVEL ?? env.LOG_LEVEL ?? 'info',
  };
}
