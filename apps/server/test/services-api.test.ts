import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { http, HttpResponse } from 'msw';
import { buildApp, type App } from '../src/app.js';
import type { AppContext } from '../src/context.js';
import { service } from '../src/db/schema.js';
import { server } from './msw/server.js';
import { plexHandlers, requestLog, sonarrHandlers } from './msw/handlers.js';
import * as f from './msw/fixtures.js';
import { createTestContext } from './helpers.js';

let app: App;
let ctx: AppContext;
beforeEach(async () => {
  ctx = createTestContext();
  app = await buildApp(ctx);
  server.use(...sonarrHandlers(), ...plexHandlers());
});

const sonarr = { type: 'sonarr', name: 'Sonarr', url: `${f.SONARR_URL}/`, apiKey: f.SONARR_KEY };

describe('services API', () => {
  it('creates, lists and masks the API key', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/services', payload: sonarr });
    expect(created.statusCode).toBe(201);
    const body = created.json();
    expect(body).toMatchObject({ type: 'sonarr', url: f.SONARR_URL, enabled: true });
    expect(body.apiKeyMasked).toBe('••••0001');
    expect(JSON.stringify(body)).not.toContain(f.SONARR_KEY);

    const list = await app.inject('/api/services');
    expect(list.json()).toHaveLength(1);
    expect(list.body).not.toContain(f.SONARR_KEY);
  });

  it('allows several Sonarr instances but only one Plex', async () => {
    await app.inject({ method: 'POST', url: '/api/services', payload: sonarr });
    const second = await app.inject({
      method: 'POST',
      url: '/api/services',
      payload: { ...sonarr, name: 'Sonarr Anime' },
    });
    expect(second.statusCode).toBe(201);

    const plex = { type: 'plex', name: 'Plex', url: f.PLEX_URL, apiKey: f.PLEX_TOKEN };
    expect(
      (await app.inject({ method: 'POST', url: '/api/services', payload: plex })).statusCode,
    ).toBe(201);
    const dup = await app.inject({ method: 'POST', url: '/api/services', payload: plex });
    expect(dup.statusCode).toBe(409);
  });

  it('validates input', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/services',
      payload: { ...sonarr, url: 'not a url' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('ValidationError');
  });

  it('stores an optional external URL, kept when an update leaves it out', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/services', payload: sonarr });
    expect(created.json().externalUrl).toBeNull();
    const id = created.json().id;
    const put = (payload: object) =>
      app.inject({ method: 'PUT', url: `/api/services/${id}`, payload: { ...sonarr, ...payload } });

    const set = await put({ externalUrl: 'https://sonarr.example.com/' });
    expect(set.json().externalUrl).toBe('https://sonarr.example.com');
    expect((await put({})).json().externalUrl).toBe('https://sonarr.example.com');
    expect((await put({ externalUrl: 'nope' })).statusCode).toBe(400);
    expect((await put({ externalUrl: 'https://u:p@sonarr.example.com' })).statusCode).toBe(400);
    expect((await put({ externalUrl: '' })).json().externalUrl).toBeNull();
  });

  it('stores the Seerr sync-after-delete option (default on), kept when an update leaves it out', async () => {
    const seerr = { type: 'seerr', name: 'Seerr', url: f.SEERR_URL, apiKey: f.SEERR_KEY };
    const created = await app.inject({ method: 'POST', url: '/api/services', payload: seerr });
    expect(created.statusCode).toBe(201);
    expect(created.json().options).toEqual({ syncAfterDelete: true });
    expect(created.body).not.toContain(f.SEERR_KEY);
    const id = created.json().id;
    const put = (payload: object) =>
      app.inject({ method: 'PUT', url: `/api/services/${id}`, payload: { ...seerr, ...payload } });
    expect((await put({ options: { syncAfterDelete: false } })).json().options).toEqual({
      syncAfterDelete: false,
    });
    expect((await put({})).json().options).toEqual({ syncAfterDelete: false });
    expect((await put({ options: { syncAfterDelete: true } })).json().options).toEqual({
      syncAfterDelete: true,
    });
    // Only one Seerr.
    expect(
      (await app.inject({ method: 'POST', url: '/api/services', payload: seerr })).statusCode,
    ).toBe(409);
    // Other types have no options, even when sent.
    const s = await app.inject({
      method: 'POST',
      url: '/api/services',
      payload: { ...sonarr, options: { syncAfterDelete: false } },
    });
    expect(s.json().options).toEqual({});
  });

  it('reads the rc.1 clearAfterDelete key until the option is saved again', async () => {
    const seerr = { type: 'seerr', name: 'Seerr', url: f.SEERR_URL, apiKey: f.SEERR_KEY };
    const id = (await app.inject({ method: 'POST', url: '/api/services', payload: seerr })).json()
      .id;
    ctx.db
      .update(service)
      .set({ settings: { clearAfterDelete: false } })
      .where(eq(service.id, id))
      .run();
    const get = async () =>
      ((await app.inject('/api/services')).json() as { id: number; options: object }[]).find(
        (s) => s.id === id,
      )!.options;
    expect(await get()).toEqual({ syncAfterDelete: false });
    await app.inject({
      method: 'PUT',
      url: `/api/services/${id}`,
      payload: { ...seerr, options: { syncAfterDelete: true } },
    });
    expect(await get()).toEqual({ syncAfterDelete: true });
    expect(ctx.db.select().from(service).where(eq(service.id, id)).get()!.settings).toEqual({
      syncAfterDelete: true,
    });
  });

  it("saves Plex's machine identifier on create, and saves anyway when Plex is unreachable", async () => {
    const plex = { type: 'plex', name: 'Plex', url: f.PLEX_URL, apiKey: f.PLEX_TOKEN };
    const created = await app.inject({ method: 'POST', url: '/api/services', payload: plex });
    expect(created.statusCode).toBe(201);
    const row = () => ctx.db.select().from(service).where(eq(service.id, created.json().id)).get();
    expect(row()?.settings).toEqual({ machineIdentifier: 'abc123machine' });
    expect(created.body).not.toContain('abc123machine');

    server.use(http.get(`${f.PLEX_URL}/`, () => new HttpResponse(null, { status: 500 })));
    const updated = await app.inject({
      method: 'PUT',
      url: `/api/services/${created.json().id}`,
      payload: { ...plex, name: 'Plex 2', apiKey: '' },
    });
    expect(updated.statusCode).toBe(200);
    expect(row()?.settings).toEqual({ machineIdentifier: 'abc123machine' });
  });

  it('keeps the stored key when updating with an empty key', async () => {
    const { id } = (
      await app.inject({ method: 'POST', url: '/api/services', payload: sonarr })
    ).json();
    const upd = await app.inject({
      method: 'PUT',
      url: `/api/services/${id}`,
      payload: { name: 'Renamed', url: f.SONARR_URL, apiKey: '', enabled: false },
    });
    expect(upd.json()).toMatchObject({ name: 'Renamed', enabled: false, apiKeyMasked: '••••0001' });
    const test = await app.inject({ method: 'POST', url: `/api/services/${id}/test` });
    expect(test.json()).toMatchObject({ ok: true });
  });

  it('tests unsaved configs, falling back to the stored key for an id', async () => {
    const bad = await app.inject({
      method: 'POST',
      url: '/api/services/test',
      payload: { type: 'sonarr', url: f.SONARR_URL, apiKey: 'wrong' },
    });
    expect(bad.json()).toMatchObject({ ok: false });

    const { id } = (
      await app.inject({ method: 'POST', url: '/api/services', payload: sonarr })
    ).json();
    const withStored = await app.inject({
      method: 'POST',
      url: '/api/services/test',
      payload: { id, type: 'sonarr', url: f.SONARR_URL },
    });
    expect(withStored.json()).toMatchObject({ ok: true, message: 'Sonarr 4.0.10.2544' });
  });

  it('never sends a stored key to another address or another kind of service', async () => {
    const { id } = (
      await app.inject({ method: 'POST', url: '/api/services', payload: sonarr })
    ).json();
    requestLog.length = 0;
    for (const payload of [
      { id, type: 'sonarr', url: 'http://elsewhere.test:8989' },
      { id, type: 'tautulli', url: f.SONARR_URL },
    ]) {
      const res = await app.inject({ method: 'POST', url: '/api/services/test', payload });
      expect(res.json()).toMatchObject({ ok: false, message: /API key or token again/ });
    }
    // Nothing was sent anywhere (an unmocked request would also fail the test).
    expect(requestLog).toHaveLength(0);

    const moved = await app.inject({
      method: 'PUT',
      url: `/api/services/${id}`,
      payload: { name: 'Sonarr', url: 'http://elsewhere.test:8989', apiKey: '', enabled: true },
    });
    expect(moved.statusCode).toBe(400);
    expect(moved.json().message).toMatch(/again when changing the URL/);
    // With the key entered again it is fine.
    const ok = await app.inject({
      method: 'PUT',
      url: `/api/services/${id}`,
      payload: { name: 'Sonarr', url: 'http://elsewhere.test:8989', apiKey: 'k', enabled: true },
    });
    expect(ok.statusCode).toBe(200);
  });

  it('rejects URLs with a user name or password in them', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/services',
      payload: { ...sonarr, url: 'http://user:secret@sonarr.test:8989' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain('secret');
  });

  it('never returns a password from URLs saved before they were rejected', async () => {
    ctx.db
      .insert(service)
      .values({
        type: 'sonarr',
        name: 'Old',
        url: 'http://user:secret@sonarr.test:8989',
        apiKey: f.SONARR_KEY,
        enabled: true,
      })
      .run();
    const body = (await app.inject('/api/services')).body;
    expect(body).not.toContain('secret');
    expect(body).toContain('http://sonarr.test:8989');
  });

  it('deletes services and 404s on unknown ids', async () => {
    const { id } = (
      await app.inject({ method: 'POST', url: '/api/services', payload: sonarr })
    ).json();
    expect((await app.inject({ method: 'DELETE', url: `/api/services/${id}` })).statusCode).toBe(
      204,
    );
    expect((await app.inject({ method: 'DELETE', url: `/api/services/${id}` })).statusCode).toBe(
      404,
    );
  });
});
