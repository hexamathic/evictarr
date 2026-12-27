import { defineConfig, devices } from '@playwright/test';
import { APP_PORT, MOCK_PORT_BASE } from './ports';

/**
 * End-to-end tests against the real server and the built web app, with the mock media stack
 * (apps/server/scripts/mock-stack.ts) standing in for Plex, Tautulli, Sonarr and Radarr.
 * Nothing here can reach a real service. Tests share one fresh database and run in order.
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [['github'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${APP_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1400, height: 900 },
  },
  projects: [
    {
      name: 'setup',
      testMatch: /.*\.setup\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 } },
    },
    {
      name: 'chromium',
      testMatch: /.*\.spec\.ts/,
      dependencies: ['setup'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 } },
    },
  ],
  webServer: [
    {
      command: 'pnpm --filter @evictarr/server exec tsx scripts/mock-stack.ts',
      cwd: '..',
      env: { MOCK_PORT_BASE: String(MOCK_PORT_BASE) },
      // Any response (even 401 for a missing token) means the mock is up.
      url: `http://localhost:${MOCK_PORT_BASE}/`,
      reuseExistingServer: false,
      stdout: 'ignore',
    },
    {
      command: 'pnpm --filter @evictarr/web build && node e2e/scripts/start-app.mjs',
      cwd: '..',
      env: { APP_PORT: String(APP_PORT) },
      url: `http://localhost:${APP_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
