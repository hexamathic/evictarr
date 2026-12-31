import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { eq } from 'drizzle-orm';
import { buildApp, type App } from '../src/app.js';
import type { AppContext } from '../src/context.js';
import { actionLog, exclusion, listItem, mediaItem } from '../src/db/schema.js';
import { runSync } from '../src/sync/sync-job.js';
import { getSettings, setSettings } from '../src/settings.js';
import { server } from './msw/server.js';
import { allHandlers, requestLog } from './msw/handlers.js';
import * as f from './msw/fixtures.js';
import { addFixtureServices, createTestContext } from './helpers.js';

let ctx: AppContext;
let app: App;
let services: Awaited<ReturnType<typeof addFixtureServices>>;

const GB = 1024 ** 3;
const bigMovies = {
  kind: 'group',
  combinator: 'and',
  children: [{ kind: 'condition', field: 'arr.sizeOnDisk', op: 'gt', value: 10 * GB }],
};

const media = (title: string, arrServiceId?: number) =>
  ctx.db
    .select()
    .from(mediaItem)
    .all()
    .find(
      (m) => m.title === title && (arrServiceId === undefined || m.arrServiceId === arrServiceId),
    )!;

async function createList(name = 'Big movies') {
  const res = await app.inject({
    method: 'POST',
    url: '/api/lists',
    payload: { name, mediaType: 'movie', rules: bigMovies, actionConfig: { deleteAfterDays: 30 } },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: number };
}

const listItems = async (listId: number) =>
  (await app.inject(`/api/lists/${listId}/items`)).json() as {
    status: string;
    media: { id: number };
  }[];

/** Deletes confirm the dry run state the user saw; default it to the current setting. */
const act = (payload: Record<string, unknown>) =>
  app.inject({
    method: 'POST',
    url: '/api/media/actions',
    payload:
      payload.action === 'delete' && !('expectDryRun' in payload)
        ? { ...payload, expectDryRun: getSettings(ctx.db)['deletion.dryRun'] }
        : payload,
  });
const listAct = (listId: number, payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: `/api/lists/${listId}/items/actions`, payload });

const logs = () => ctx.db.select().from(actionLog).all();
const deleteRequests = () => requestLog.filter((r) => r.method === 'DELETE');

beforeEach(async () => {
  ctx = createTestContext();
  server.use(...allHandlers());
  services = await addFixtureServices(ctx);
  await runSync(ctx.db);
  requestLog.length = 0;
  app = await buildApp(ctx);
});

describe('delete from the Library', () => {
  it('only logs in dry run, with no list, and never calls Sonarr/Radarr', async () => {
    const inception = media('Inception', services.radarr.id);
    const res = await act({
      action: 'delete',
      mediaItemIds: [inception.id],
      addImportExclusion: false,
    });
    expect(res.json()).toMatchObject({ dryRun: true, succeeded: 1, failed: 0 });
    expect(requestLog).toHaveLength(0);
    expect(logs()).toEqual([
      expect.objectContaining({
        action: 'dry_run_delete',
        listId: null,
        actor: 'user:local',
        dryRun: true,
        success: true,
      }),
    ]);
    expect(media('Inception', services.radarr.id).removedAt).toBeNull();
  });

  it('deletes through Radarr with deleteFiles=true when dry run is off', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const list = await createList();
    const inception = media('Inception', services.radarr.id);
    const res = await act({
      action: 'delete',
      mediaItemIds: [inception.id],
      addImportExclusion: true,
    });
    expect(res.json()).toMatchObject({ dryRun: false, succeeded: 1, failed: 0 });

    expect(deleteRequests()).toHaveLength(1);
    const url = new URL(deleteRequests()[0]!.url);
    expect(url.origin + url.pathname).toBe(`${f.RADARR_URL}/api/v3/movie/1`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      deleteFiles: 'true',
      addImportExclusion: 'true',
    });

    const [attempt, done] = logs();
    expect(logs()).toHaveLength(2);
    expect(attempt).toMatchObject({ action: 'delete_attempt', listId: null });
    expect(done).toMatchObject({ action: 'delete', listId: null, success: true, dryRun: false });
    expect(media('Inception', services.radarr.id).removedAt).not.toBeNull();
    expect((await listItems(list.id)).find((r) => r.media.id === inception.id)?.status).toBe(
      'deleted',
    );
  });

  it('refuses with 409 when dry run changed since the user confirmed', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const res = await act({
      action: 'delete',
      mediaItemIds: [media('Tenet').id],
      addImportExclusion: false,
      expectDryRun: true,
    });
    expect(res.statusCode).toBe(409);
    expect(requestLog).toHaveLength(0);
    expect(logs()).toHaveLength(0);
  });

  it('refuses the whole request over the item cap', async () => {
    setSettings(ctx.db, { 'deletion.maxItemsPerRun': 1 });
    const res = await act({
      action: 'delete',
      mediaItemIds: [media('Tenet').id, media('Inception', services.radarr.id).id],
      addImportExclusion: false,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/at most 1 may be deleted per run/);
    expect(logs()).toHaveLength(0);
  });

  it('never deletes a globally whitelisted item', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const tenet = media('Tenet');
    await act({ action: 'whitelist', mediaItemIds: [tenet.id] });
    const res = await act({
      action: 'delete',
      mediaItemIds: [tenet.id],
      addImportExclusion: false,
    });
    expect(res.json()).toMatchObject({
      succeeded: 0,
      results: [{ ok: false, message: 'Whitelisted, so it is never deleted' }],
    });
    expect(deleteRequests()).toHaveLength(0);
    expect(logs().at(-1)).toMatchObject({
      action: 'delete',
      listId: null,
      success: false,
      details: expect.objectContaining({ skipped: true }),
    });
  });

  it('deletes an item whitelisted only on a list (list whitelists protect that list only)', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const list = await createList();
    const tenet = media('Tenet');
    await listAct(list.id, { action: 'whitelist', mediaItemIds: [tenet.id], scope: 'list' });
    const res = await act({
      action: 'delete',
      mediaItemIds: [tenet.id],
      addImportExclusion: false,
    });
    expect(res.json()).toMatchObject({ dryRun: false, succeeded: 1 });
    expect(deleteRequests()).toHaveLength(1);
  });
});

describe('whitelist from the Library', () => {
  it('creates a global entry with expiry and reason, and is logged without a list', async () => {
    const a = await createList('A');
    const b = await createList('B');
    const tenet = media('Tenet');
    const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const res = await act({
      action: 'whitelist',
      mediaItemIds: [tenet.id],
      expiresAt,
      reason: 'Rewatching',
    });
    expect(res.json()).toMatchObject({ action: 'whitelist', succeeded: 1, failed: 0 });
    expect(ctx.db.select().from(exclusion).all()).toEqual([
      expect.objectContaining({ mediaItemId: tenet.id, listId: null, reason: 'Rewatching' }),
    ]);
    expect(ctx.db.select().from(exclusion).get()!.expiresAt).toBe(expiresAt);
    for (const l of [a, b]) {
      expect((await listItems(l.id)).find((r) => r.media.id === tenet.id)?.status).toBe(
        'whitelisted',
      );
    }
    expect(logs()).toEqual([
      expect.objectContaining({
        action: 'whitelist',
        listId: null,
        mediaItemId: tenet.id,
        details: expect.objectContaining({ scope: 'global', reason: 'Rewatching' }),
      }),
    ]);
  });

  it('refuses list-only actions such as resetTimer', async () => {
    const res = await act({ action: 'resetTimer', mediaItemIds: [media('Tenet').id] });
    expect(res.statusCode).toBe(400);
  });

  it('refuses a list scope instead of whitelisting globally', async () => {
    const res = await act({
      action: 'whitelist',
      mediaItemIds: [media('Tenet').id],
      scope: 'list',
    });
    expect(res.statusCode).toBe(400);
    expect(ctx.db.select().from(exclusion).all()).toEqual([]);
    expect(logs()).toEqual([]);
  });

  it('unwhitelist lifts only global entries and puts the item back on lists', async () => {
    const a = await createList('A');
    const b = await createList('B');
    const tenet = media('Tenet');
    await act({ action: 'whitelist', mediaItemIds: [tenet.id] });
    await listAct(a.id, { action: 'whitelist', mediaItemIds: [tenet.id], scope: 'list' });

    const res = await act({ action: 'unwhitelist', mediaItemIds: [tenet.id] });
    expect(res.json()).toMatchObject({ action: 'unwhitelist', succeeded: 1 });
    expect(ctx.db.select().from(exclusion).all()).toEqual([
      expect.objectContaining({ mediaItemId: tenet.id, listId: a.id }),
    ]);
    expect(logs().at(-1)).toMatchObject({
      action: 'unwhitelist',
      listId: null,
      details: { removedEntries: 1, global: true },
    });
    // B is re-evaluated and gets Tenet back; A keeps its own whitelist.
    expect((await listItems(b.id)).find((r) => r.media.id === tenet.id)?.status).toBe('active');
    expect((await listItems(a.id)).find((r) => r.media.id === tenet.id)?.status).toBe(
      'whitelisted',
    );
  });
});

describe('whitelist state on media', () => {
  const dtoOf = async (id: number) =>
    ((await app.inject('/api/media')).json() as { id: number; whitelist: unknown }[]).find(
      (m) => m.id === id,
    )!;

  it('shows the global entry and counts list entries, ignoring expired ones', async () => {
    const a = await createList('A');
    const b = await createList('B');
    const tenet = media('Tenet');
    const matrix = media('The Matrix');
    expect((await dtoOf(tenet.id)).whitelist).toBeNull();

    await act({ action: 'whitelist', mediaItemIds: [tenet.id], reason: 'Keep' });
    await listAct(a.id, { action: 'whitelist', mediaItemIds: [tenet.id], scope: 'list' });
    await listAct(b.id, { action: 'whitelist', mediaItemIds: [tenet.id], scope: 'list' });
    expect((await dtoOf(tenet.id)).whitelist).toEqual({
      global: { reason: 'Keep', expiresAt: null },
      lists: 2,
    });

    // An expired entry does not count.
    ctx.db
      .update(exclusion)
      .set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
      .where(eq(exclusion.listId, b.id))
      .run();
    expect((await dtoOf(tenet.id)).whitelist).toEqual({
      global: { reason: 'Keep', expiresAt: null },
      lists: 1,
    });

    ctx.db
      .insert(exclusion)
      .values({
        mediaItemId: matrix.id,
        listId: null,
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      })
      .run();
    expect((await dtoOf(matrix.id)).whitelist).toBeNull();
  });

  it('shows it on list items too', async () => {
    const a = await createList('A');
    const tenet = media('Tenet');
    await act({ action: 'whitelist', mediaItemIds: [tenet.id] });
    const rows = (await app.inject(`/api/lists/${a.id}/items`)).json() as {
      media: { id: number; whitelist: unknown };
    }[];
    expect(rows.find((r) => r.media.id === tenet.id)!.media.whitelist).toMatchObject({
      global: { reason: null },
      lists: 0,
    });
    // Nothing else is touched by a whitelist.
    expect(ctx.db.select().from(listItem).where(eq(listItem.status, 'deleted')).all()).toEqual([]);
  });
});

describe('notifications for Library deletes', () => {
  const HOOK_URL = 'http://hooks.test/evictarr?token=hook-SECRET-1234';
  let received: Record<string, unknown>[];

  beforeEach(async () => {
    received = [];
    // MSW only: nothing leaves the process.
    server.use(
      http.post('http://hooks.test/evictarr', async ({ request }) => {
        received.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ok: true });
      }),
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/notifications',
      payload: { type: 'webhook', name: 'W', url: HOOK_URL, events: ['media.deleted'] },
    });
    expect(res.statusCode, res.body).toBe(201);
  });

  it('a real delete sends one "items deleted" message whose item has no list name', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const res = await act({
      action: 'delete',
      mediaItemIds: [media('Tenet').id],
      addImportExclusion: false,
    });
    expect(res.json()).toMatchObject({ dryRun: false, succeeded: 1 });
    await expect.poll(() => received.length).toBe(1);
    await new Promise((r) => setTimeout(r, 20));
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      event: 'media.deleted',
      title: '1 item deleted by hand',
      dryRun: false,
      data: { deleted: [expect.objectContaining({ title: 'Tenet', listName: null })] },
    });
  });

  it('a dry run delete sends nothing', async () => {
    const res = await act({
      action: 'delete',
      mediaItemIds: [media('Tenet').id],
      addImportExclusion: false,
    });
    expect(res.json()).toMatchObject({ dryRun: true, succeeded: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(received).toHaveLength(0);
  });
});
