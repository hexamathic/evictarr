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

/** Register the MSW fixture stack as services. */
export async function addFixtureServices(ctx: AppContext) {
  const { createService } = await import('../src/services/service-repo.js');
  const f = await import('./msw/fixtures.js');
  const add = (
    type: 'plex' | 'tautulli' | 'sonarr' | 'radarr',
    name: string,
    url: string,
    apiKey: string,
  ) => createService(ctx.db, { type, name, url, apiKey, enabled: true });
  return {
    plex: add('plex', 'Plex', f.PLEX_URL, f.PLEX_TOKEN),
    tautulli: add('tautulli', 'Tautulli', f.TAUTULLI_URL, f.TAUTULLI_KEY),
    sonarr: add('sonarr', 'Sonarr', f.SONARR_URL, f.SONARR_KEY),
    radarr: add('radarr', 'Radarr', f.RADARR_URL, f.RADARR_KEY),
    radarr4k: add('radarr', 'Radarr 4K', f.RADARR4K_URL, f.RADARR4K_KEY),
  };
}

/** Register the MSW fixture Seerr (see seerrHandlers). */
export async function addFixtureSeerr(ctx: AppContext, options?: { clearAfterDelete?: boolean }) {
  const { createService } = await import('../src/services/service-repo.js');
  const f = await import('./msw/fixtures.js');
  return createService(ctx.db, {
    type: 'seerr',
    name: 'Seerr',
    url: f.SEERR_URL,
    apiKey: f.SEERR_KEY,
    enabled: true,
    options,
  });
}
