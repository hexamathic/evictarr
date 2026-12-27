// Copies migrations and the built web app next to the server bundle.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');

rmSync(resolve(dist, 'drizzle'), { recursive: true, force: true });
cpSync(resolve(root, 'drizzle'), resolve(dist, 'drizzle'), { recursive: true });

const web = resolve(root, '../web/dist');
rmSync(resolve(dist, 'public'), { recursive: true, force: true });
if (existsSync(web)) {
  cpSync(web, resolve(dist, 'public'), { recursive: true });
} else {
  console.warn('apps/web/dist not found; build the web app first to bundle the UI.');
}
