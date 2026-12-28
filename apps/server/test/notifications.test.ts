import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { and, eq } from 'drizzle-orm';
import { buildApp, type App } from '../src/app.js';
import type { AppContext } from '../src/context.js';
import { jobRun, listItem, mediaItem } from '../src/db/schema.js';
import { setSettings } from '../src/settings.js';
import { mediaLock } from '../src/jobs/media-lock.js';
import { server } from './msw/server.js';
import { allHandlers } from './msw/handlers.js';
import * as f from './msw/fixtures.js';
import { addFixtureServices, createTestContext } from './helpers.js';

let ctx: AppContext;
let app: App;

const DISCORD_SECRET = 'tok3n-SECRET-value';
const DISCORD_URL = `https://discord.com/api/webhooks/1234/${DISCORD_SECRET}`;
const HOOK_SECRET = 'hook-SECRET-9876';
const HOOK_URL = `http://hooks.test/evictarr?token=${HOOK_SECRET}`;

/** Bodies received by the fake webhook receivers (MSW only: nothing leaves the process). */
let received: { to: 'discord' | 'webhook'; body: Record<string, unknown> }[];

const receivers = () => [
  http.post('https://discord.com/api/webhooks/:id/:token', async ({ request, params }) => {
    if (params.token !== DISCORD_SECRET) return HttpResponse.json({}, { status: 401 });
    received.push({ to: 'discord', body: (await request.json()) as Record<string, unknown> });
    return new HttpResponse(null, { status: 204 });
  }),
  http.post('http://hooks.test/evictarr', async ({ request }) => {
    if (new URL(request.url).searchParams.get('token') !== HOOK_SECRET)
      return HttpResponse.json({}, { status: 403 });
    received.push({ to: 'webhook', body: (await request.json()) as Record<string, unknown> });
    return HttpResponse.json({ ok: true });
  }),
];

const add = async (payload: Record<string, unknown>) => {
  const res = await app.inject({ method: 'POST', url: '/api/notifications', payload });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: number; urlMasked: string };
};

const GB = 1024 ** 3;
const bigMovies = {
  kind: 'group',
  combinator: 'and',
  children: [{ kind: 'condition', field: 'arr.sizeOnDisk', op: 'gt', value: 10 * GB }],
};

beforeEach(async () => {
  ctx = createTestContext();
  received = [];
  server.use(...allHandlers(), ...receivers());
  app = await buildApp(ctx);
});

describe('notification settings API', () => {
  it('never returns the webhook URL, only a masked form', async () => {
    const created = await add({ type: 'discord', name: 'Discord', url: DISCORD_URL });
    expect(created.urlMasked).toBe('https://discord.com/••••alue');
    const list = await app.inject('/api/notifications');
    const updated = await app.inject({
      method: 'PUT',
      url: `/api/notifications/${created.id}`,
      payload: { name: 'Renamed', url: '', events: ['media.deleted'], enabled: true },
    });
    for (const body of [JSON.stringify(created), list.body, updated.body]) {
      expect(body).not.toContain(DISCORD_SECRET);
    }
    // An empty URL kept the stored one.
    const test = await app.inject({
      method: 'POST',
      url: '/api/notifications/test',
      payload: { id: created.id, type: 'discord' },
    });
    expect(test.json()).toEqual({ ok: true, message: 'Test message sent' });
    expect(received).toHaveLength(1);
  });

  it('checks Discord URLs and requires an event', async () => {
    const bad = await app.inject({
      method: 'POST',
      url: '/api/notifications',
      payload: { type: 'discord', name: 'D', url: 'https://example.test/hook' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/discord.com\/api\/webhooks/);
    const noEvents = await app.inject({
      method: 'POST',
      url: '/api/notifications',
      payload: { type: 'webhook', name: 'W', url: HOOK_URL, events: [] },
    });
    expect(noEvents.statusCode).toBe(400);
    const withPassword = await app.inject({
      method: 'POST',
      url: '/api/notifications',
      payload: { type: 'webhook', name: 'W', url: 'http://u:p@hooks.test/x' },
    });
    expect(withPassword.statusCode).toBe(400);
  });

  it('reports test failures without the URL', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/notifications/test',
      payload: { type: 'webhook', url: 'http://hooks.test/evictarr?token=wrong-SECRET' },
    });
    expect(res.json()).toEqual({ ok: false, message: 'Notification "Test" failed: HTTP 403' });
    server.use(http.post('http://down.test/hook', () => HttpResponse.error()));
    const down = await app.inject({
      method: 'POST',
      url: '/api/notifications/test',
      payload: { type: 'webhook', url: 'http://down.test/hook?token=other-SECRET' },
    });
    expect(down.json().ok).toBe(false);
    expect(down.body).not.toContain('SECRET');
    expect(down.body).not.toContain('down.test');
  });

  it('does not follow redirects (the body would go elsewhere)', async () => {
    server.use(
      http.post(
        'http://hooks.test/moved',
        () => new HttpResponse(null, { status: 307, headers: { Location: 'http://evil.test/' } }),
      ),
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/notifications/test',
      payload: { type: 'webhook', url: 'http://hooks.test/moved' },
    });
    expect(res.json().message).toMatch(/redirected/);
  });

  it('deletes a target', async () => {
    const created = await add({ type: 'webhook', name: 'W', url: HOOK_URL });
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/notifications/${created.id}` })).statusCode,
    ).toBe(204);
    expect((await app.inject('/api/notifications')).json()).toEqual([]);
  });
});

describe('notifications from jobs', () => {
  beforeEach(async () => {
    await addFixtureServices(ctx);
    await ctx.scheduler.trigger('sync', 'manual');
  });

  const createList = async (over: Record<string, unknown> = {}) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/lists',
      payload: {
        name: 'Big movies',
        mediaType: 'movie',
        rules: bigMovies,
        actionConfig: { autoDelete: true, deleteAfterDays: 7 },
        ...over,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { id: number };
  };

  it('sends "items added" after a sync adds items to a list, to subscribed targets only', async () => {
    await add({ type: 'webhook', name: 'W', url: HOOK_URL, events: ['list.itemsAdded'] });
    await add({ type: 'discord', name: 'D', url: DISCORD_URL, events: ['media.deleted'] });
    await add({ type: 'webhook', name: 'Off', url: HOOK_URL, enabled: false });
    // Saved with enabled: false, so nothing is evaluated until the sync.
    const list = await createList({ enabled: false });
    await app.inject({
      method: 'PUT',
      url: `/api/lists/${list.id}`,
      payload: {
        name: 'Big movies',
        mediaType: 'movie',
        rules: bigMovies,
        actionConfig: { autoDelete: false, deleteAfterDays: 30 },
        enabled: true,
      },
    });
    received = [];
    ctx.db.delete(listItem).run();
    await ctx.scheduler.trigger('sync', 'manual');
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      to: 'webhook',
      body: { event: 'list.itemsAdded', title: '4 items added to "Big movies"' },
    });
  });

  it('sends "would have been deleted" after an auto-delete dry run', async () => {
    await add({ type: 'discord', name: 'D', url: DISCORD_URL });
    const list = await createList();
    ctx.db
      .update(listItem)
      .set({
        addedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
        deleteAt: new Date(Date.now() - 3600_000).toISOString(),
      })
      .where(eq(listItem.listId, list.id))
      .run();
    received = [];
    await ctx.scheduler.trigger('auto-delete', 'manual');
    expect(received).toHaveLength(1);
    const embed = (received[0]!.body.embeds as { title: string }[])[0]!;
    expect(embed.title).toBe('Dry run: 3 items would have been deleted automatically');
    // Nothing new is due on the next run, so nothing is sent.
    received = [];
    await ctx.scheduler.trigger('auto-delete', 'manual');
    expect(received).toHaveLength(0);
  });

  it('items handled after dry run was turned on mid-run are reported as dry run', async () => {
    await add({ type: 'webhook', name: 'W', url: HOOK_URL, events: ['media.deleted'] });
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const list = await createList();
    ctx.db
      .update(listItem)
      .set({
        addedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
        deleteAt: new Date(Date.now() - 3600_000).toISOString(),
      })
      .where(eq(listItem.listId, list.id))
      .run();
    // Dry run is turned on while the first item (the only one in Plex) is being re-checked.
    server.use(
      http.get(`${f.PLEX_URL}/library/metadata/:key`, ({ params }) => {
        setSettings(ctx.db, { 'deletion.dryRun': true });
        return HttpResponse.json({
          MediaContainer: { Metadata: [f.plexMovies.find((m) => m.ratingKey === params.key)] },
        });
      }),
    );
    received = [];
    const run = await ctx.scheduler.trigger('auto-delete', 'manual');
    expect(run.stats).toMatchObject({ deleted: 0, wouldDelete: 2 });
    expect(received.map((r) => r.body.title)).toEqual([
      'Dry run: 2 items would have been deleted automatically',
    ]);
  });

  it('reports a DELETE without a clear result, apart from deleted and skipped items', async () => {
    await add({ type: 'webhook', name: 'W', url: HOOK_URL, events: ['media.deleted'] });
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const list = await createList({
      rules: {
        kind: 'group',
        combinator: 'and',
        children: [{ kind: 'condition', field: 'media.title', op: 'eq', value: 'Tenet' }],
      },
    });
    ctx.db
      .update(listItem)
      .set({
        addedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
        deleteAt: new Date(Date.now() - 3600_000).toISOString(),
      })
      .where(eq(listItem.listId, list.id))
      .run();
    // The only item's DELETE times out at a proxy: it may have been deleted.
    server.use(
      http.delete(`${f.RADARR_URL}/api/v3/movie/3`, () => HttpResponse.json({}, { status: 504 })),
    );
    received = [];
    const run = await ctx.scheduler.trigger('auto-delete', 'manual');
    expect(run.stats).toMatchObject({ deleted: 0, unconfirmed: 1 });
    expect(received).toHaveLength(1);
    expect(received[0]!.body).toMatchObject({
      title: '1 delete sent automatically without a clear result',
      items: [{ title: 'Tenet', detail: expect.stringContaining('result unknown') }],
      data: {
        deleted: [],
        unconfirmed: [{ title: 'Tenet', reason: expect.stringMatching(/504/) }],
        notDeleted: [],
      },
    });
  });

  it('sends "items added" when the end-of-run re-evaluation of auto-delete adds items', async () => {
    await add({ type: 'webhook', name: 'W', url: HOOK_URL, events: ['list.itemsAdded'] });
    // A scheduled list is not evaluated after syncs, so new items wait for its cron time.
    const list = await createList({ schedule: '0 3 1 1 *' });
    const tenet = ctx.db
      .select()
      .from(mediaItem)
      .all()
      .find((m) => m.title === 'Tenet')!;
    // Tenet arrived after the list's last evaluation.
    ctx.db.delete(listItem).where(eq(listItem.mediaItemId, tenet.id)).run();
    ctx.db
      .update(listItem)
      .set({
        addedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
        deleteAt: new Date(Date.now() - 3600_000).toISOString(),
      })
      .where(eq(listItem.listId, list.id))
      .run();
    // Inception was watched again since the sync: the re-check updates the cache, so the list
    // is re-evaluated at the end of the run, which brings Tenet in.
    server.use(
      http.get(`${f.PLEX_URL}/library/metadata/:key`, ({ params }) => {
        const meta = f.plexMovies.find((m) => m.ratingKey === params.key)!;
        return HttpResponse.json({
          MediaContainer: { Metadata: [{ ...meta, viewCount: 99 }] },
        });
      }),
    );
    received = [];
    await ctx.scheduler.trigger('auto-delete', 'manual');
    expect(received.map((r) => r.body.title)).toEqual(['1 item added to "Big movies"']);
  });

  it('a sync sends "items added" after releasing the media lock; a failure is a warning on the run', async () => {
    await add({
      type: 'webhook',
      name: 'Broken',
      url: 'http://hooks.test/evictarr?token=wrong-SECRET',
      events: ['list.itemsAdded'],
    });
    await createList({ actionConfig: { autoDelete: false, deleteAfterDays: 30 } });
    ctx.db.delete(listItem).run();
    let lockBusyAtSend: boolean | null = null;
    server.use(
      http.post('http://hooks.test/evictarr', () => {
        lockBusyAtSend = mediaLock.busy;
        return HttpResponse.json({}, { status: 403 });
      }),
    );
    const run = await ctx.scheduler.trigger('sync', 'manual');
    expect(run.status).toBe('success');
    expect(lockBusyAtSend).toBe(false);
    expect(run.stats?.warnings).toContain('Notification "Broken" failed: HTTP 403');
    const stored = ctx.db.select().from(jobRun).where(eq(jobRun.id, run.id)).get();
    expect(stored?.stats?.warnings).toContain('Notification "Broken" failed: HTTP 403');
    expect(JSON.stringify(stored)).not.toContain('SECRET');
  });

  /** A webhook receiver that holds its first request until `open()`. */
  const slowHook = () => {
    let seen!: () => void;
    const arrived = new Promise<void>((r) => (seen = r));
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    server.use(
      http.post(
        'http://hooks.test/evictarr',
        async () => {
          seen();
          await gate;
          // Falls through to the normal receiver.
        },
        { once: true },
      ),
    );
    return { arrived, open };
  };
  const makeDue = (listId: number) =>
    ctx.db
      .update(listItem)
      .set({
        addedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
        deleteAt: new Date(Date.now() - 3600_000).toISOString(),
      })
      .where(eq(listItem.listId, listId))
      .run();
  const autoDeleteRuns = () =>
    ctx.db.select().from(jobRun).where(eq(jobRun.job, 'auto-delete')).all();

  it('a slow "items added" webhook after a sync does not start a second auto-delete run', async () => {
    await add({ type: 'webhook', name: 'W', url: HOOK_URL, events: ['list.itemsAdded'] });
    makeDue((await createList()).id);
    // A list whose items the sync adds again, so it notifies.
    const other = await createList({
      name: 'Other',
      actionConfig: { autoDelete: false, deleteAfterDays: 30 },
    });
    ctx.db.delete(listItem).where(eq(listItem.listId, other.id)).run();
    const hook = slowHook();
    const sync = ctx.scheduler.trigger('sync', 'manual');
    // Queued behind the sync on the media lock; runs while the sync's webhook hangs.
    const del = ctx.scheduler.trigger('auto-delete', 'manual');
    await hook.arrived;
    expect(await del).toMatchObject({ status: 'success', stats: { wouldDelete: 3 } });
    hook.open();
    expect(await sync).toMatchObject({ status: 'success' });
    // The queued run already did the follow-up's work after the sync's result was recorded.
    expect(autoDeleteRuns()).toHaveLength(1);
  });

  it('a slow webhook after auto-delete does not keep it running past a sync (follow-up runs)', async () => {
    await add({ type: 'webhook', name: 'W', url: HOOK_URL, events: ['media.deleted'] });
    makeDue((await createList()).id);
    const hook = slowHook();
    const del = ctx.scheduler.trigger('auto-delete', 'manual');
    await hook.arrived;
    // Its result is recorded and the lock released; only the webhook is still pending.
    expect(autoDeleteRuns()[0]).toMatchObject({ status: 'success' });
    expect(mediaLock.busy).toBe(false);
    expect(await ctx.scheduler.trigger('sync', 'manual')).toMatchObject({ status: 'success' });
    // The sync's follow-up auto-delete ran, after the sync.
    expect(autoDeleteRuns()).toHaveLength(2);
    hook.open();
    expect(await del).toMatchObject({ status: 'success', stats: { wouldDelete: 3 } });
  });

  it('a failing webhook does not fail the job; the warning has no URL', async () => {
    await add({
      type: 'webhook',
      name: 'Broken',
      url: 'http://hooks.test/evictarr?token=wrong-SECRET',
    });
    setSettings(ctx.db, { 'deletion.dryRun': true });
    const list = await createList();
    ctx.db
      .update(listItem)
      .set({
        addedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
        deleteAt: new Date(Date.now() - 3600_000).toISOString(),
      })
      .where(and(eq(listItem.listId, list.id)))
      .run();
    const run = await ctx.scheduler.trigger('auto-delete', 'manual');
    expect(run.status).toBe('success');
    expect(run.stats?.warnings).toContain('Notification "Broken" failed: HTTP 403');
    const stored = ctx.db.select().from(jobRun).all();
    expect(JSON.stringify(stored)).not.toContain('SECRET');
  });

  it('sends "deleted" after a real manual delete', async () => {
    await add({ type: 'webhook', name: 'W', url: HOOK_URL, events: ['media.deleted'] });
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const list = await createList({ actionConfig: { autoDelete: false, deleteAfterDays: 30 } });
    const items = (await app.inject(`/api/lists/${list.id}/items`)).json() as {
      media: { id: number; title: string; arrServiceName: string | null };
    }[];
    const tenet = items.find((i) => i.media.title === 'Tenet')!;
    await app.inject({
      method: 'POST',
      url: `/api/lists/${list.id}/items/actions`,
      payload: {
        action: 'delete',
        mediaItemIds: [tenet.media.id],
        addImportExclusion: false,
        expectDryRun: false,
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(received).toEqual([
      expect.objectContaining({
        to: 'webhook',
        body: expect.objectContaining({ title: '1 item deleted by hand' }),
      }),
    ]);
  });

  it('a manual delete that switched to dry run mid-batch reports nothing as deleted', async () => {
    await add({ type: 'webhook', name: 'W', url: HOOK_URL, events: ['media.deleted'] });
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const list = await createList({ actionConfig: { autoDelete: false, deleteAfterDays: 30 } });
    const items = (await app.inject(`/api/lists/${list.id}/items`)).json() as {
      media: { id: number; title: string };
    }[];
    // Dry run is turned on while the first item's identity check is waiting on Radarr.
    server.use(
      http.get(`${f.RADARR_URL}/api/v3/movie/:id`, ({ params }) => {
        setSettings(ctx.db, { 'deletion.dryRun': true });
        return HttpResponse.json(f.radarrMovies.find((m) => m.id === Number(params.id)));
      }),
    );
    const ids = items.filter((i) => i.media.title !== 'Dune').map((i) => i.media.id);
    const res = await app.inject({
      method: 'POST',
      url: `/api/lists/${list.id}/items/actions`,
      payload: {
        action: 'delete',
        mediaItemIds: ids,
        addImportExclusion: false,
        expectDryRun: false,
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { dryRun: boolean; results: { ok: boolean; message: string }[] };
    expect(body.dryRun).toBe(true);
    expect(body.results[0]).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Dry run was turned on/),
    });
    expect(body.results.slice(1).every((r) => r.ok && r.message.startsWith('Dry run'))).toBe(true);
    expect(body).not.toHaveProperty('outcomes');
    await new Promise((r) => setTimeout(r, 20));
    expect(received).toHaveLength(0);
  });

  it('a manual delete reports a real run when a DELETE went out and was rejected, then dry run came on', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const list = await createList({ actionConfig: { autoDelete: false, deleteAfterDays: 30 } });
    const items = (await app.inject(`/api/lists/${list.id}/items`)).json() as {
      media: { id: number; title: string };
    }[];
    // The first DELETE is clearly refused, and dry run is turned on while it is in flight.
    server.use(
      http.delete(
        `${f.RADARR_URL}/api/v3/movie/:id`,
        () => {
          setSettings(ctx.db, { 'deletion.dryRun': true });
          return HttpResponse.json({ message: 'Conflict' }, { status: 409 });
        },
        { once: true },
      ),
    );
    const ids = items.filter((i) => i.media.title !== 'Dune').map((i) => i.media.id);
    const res = await app.inject({
      method: 'POST',
      url: `/api/lists/${list.id}/items/actions`,
      payload: {
        action: 'delete',
        mediaItemIds: ids,
        addImportExclusion: false,
        expectDryRun: false,
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { dryRun: boolean; results: { ok: boolean; message: string }[] };
    expect(body.results[0]).toMatchObject({ ok: false });
    expect(body.results.slice(1).every((r) => r.ok && r.message.startsWith('Dry run'))).toBe(true);
    // A real DELETE was sent, so the request as a whole was not a dry run.
    expect(body.dryRun).toBe(false);
  });
});
