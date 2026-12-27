import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createTestContext } from './helpers.js';

describe('app', () => {
  it('serves /api/health', async () => {
    const app = await buildApp(createTestContext());
    const res = await app.inject('/api/health');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok' });
  });

  it('returns JSON 404 for unknown API routes', async () => {
    const app = await buildApp(createTestContext());
    const res = await app.inject('/api/nope');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'NotFound' });
  });

  it('serves the SPA with history fallback when built', async () => {
    const ctx = createTestContext();
    mkdirSync(ctx.config.publicDir, { recursive: true });
    writeFileSync(resolve(ctx.config.publicDir, 'index.html'), '<html>evictarr</html>');
    const app = await buildApp(ctx);
    for (const path of ['/', '/library', '/settings/services']) {
      const res = await app.inject(path);
      expect(res.statusCode, path).toBe(200);
      expect(res.body).toContain('evictarr');
    }
  });
});
