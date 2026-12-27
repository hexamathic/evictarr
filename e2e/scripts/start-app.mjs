// Starts Evictarr for the e2e run with a brand-new database, serving the built web app.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const configDir = resolve(root, 'e2e/.tmp-config');
const dbPath = resolve(configDir, 'evictarr.db');
rmSync(configDir, { recursive: true, force: true });

// The tests turn dry run off and delete. Never let an inherited variable point the server at a
// real database (EVICTARR_DB_PATH wins over EVICTARR_CONFIG_DIR).
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('EVICTARR_')) delete env[key];

const child = spawn('pnpm', ['--filter', '@evictarr/server', 'exec', 'tsx', 'src/index.ts'], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...env,
    EVICTARR_CONFIG_DIR: configDir,
    EVICTARR_DB_PATH: dbPath,
    EVICTARR_PORT: process.env.APP_PORT ?? '7475',
    EVICTARR_HOST: '127.0.0.1',
    EVICTARR_DISABLE_SCHEDULER: '1',
    EVICTARR_LOG_LEVEL: 'warn',
  },
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code) => process.exit(code ?? 0));
