import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { eq } from 'drizzle-orm';
import { buildApp, type App } from '../src/app.js';
import type { AppContext } from '../src/context.js';
import { actionLog, exclusion, list, listItem, mediaItem } from '../src/db/schema.js';
import { runSync } from '../src/sync/sync-job.js';
import { getSettings, setSettings } from '../src/settings.js';
import { deleteMediaItems } from '../src/actions/delete.js';
import { mediaLock } from '../src/jobs/media-lock.js';
import { server } from './msw/server.js';
import { allHandlers, requestLog, tautulliHandlers } from './msw/handlers.js';
import * as f from './msw/fixtures.js';
import { addFixtureSeerr, addFixtureServices, createTestContext } from './helpers.js';

let ctx: AppContext;
let app: App;
let services: Awaited<ReturnType<typeof addFixtureServices>>;

const GB = 1024 ** 3;
const bigMovies = {
  kind: 'group',
  combinator: 'and',
  children: [{ kind: 'condition', field: 'arr.sizeOnDisk', op: 'gt', value: 10 * GB }],
};
const listBody = (over: Record<string, unknown> = {}) => ({
  name: 'Big movies',
  mediaType: 'movie',
  rules: bigMovies,
  actionConfig: { deleteAfterDays: 30 },
  ...over,
});

const media = (title: string, arrServiceId?: number) =>
  ctx.db
    .select()
    .from(mediaItem)
    .all()
    .find(
      (m) => m.title === title && (arrServiceId === undefined || m.arrServiceId === arrServiceId),
    )!;

async function createList(over: Record<string, unknown> = {}) {
  const res = await app.inject({ method: 'POST', url: '/api/lists', payload: listBody(over) });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

const items = async (listId: number, status?: string) =>
  (await app.inject(`/api/lists/${listId}/items${status ? `?status=${status}` : ''}`)).json() as {
    status: string;
    deleteAt: string | null;
    exclusion: { global: boolean; reason: string | null } | null;
    media: { id: number; title: string; arrServiceName: string | null };
  }[];

/** Deletes confirm the dry run state the user saw; default it to the current setting. */
const act = (listId: number, payload: Record<string, unknown>) =>
  app.inject({
    method: 'POST',
    url: `/api/lists/${listId}/items/actions`,
    payload:
      payload.action === 'delete' && !('expectDryRun' in payload)
        ? { ...payload, expectDryRun: getSettings(ctx.db)['deletion.dryRun'] }
        : payload,
  });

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

describe('preview', () => {
  it('evaluates an unsaved definition without changing anything', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/lists/preview',
      payload: { mediaType: 'movie', rules: bigMovies },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ evaluated: 6, count: 4, notDeletable: 1, whitelisted: 0 });
    // Largest first.
    expect(body.items.map((m: { title: string }) => m.title)).toEqual([
      'Inception',
      'Dune',
      'Tenet',
      'Inception',
    ]);
    expect(body.totalSizeBytes).toBe(60e9 + 20e9 + 15e9 + 12e9);
    expect(ctx.db.select().from(listItem).all()).toHaveLength(0);
  });

  it('respects the instance scope', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/lists/preview',
      payload: {
        mediaType: 'movie',
        scope: { arrServiceIds: [services.radarr4k.id] },
        rules: bigMovies,
      },
    });
    expect(res.json()).toMatchObject({ evaluated: 1, count: 1 });
  });

  it('rejects invalid rules with a readable message', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/lists/preview',
      payload: { mediaType: 'movie', rules: { kind: 'group', combinator: 'and', children: [] } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/at least one condition/);
  });
});

describe('lists', () => {
  it('evaluates a new list immediately and reports stats', async () => {
    const before = Date.now();
    const list = await createList();
    expect(list.stats).toMatchObject({ active: 4, whitelisted: 0 });
    expect(list.lastEvaluatedAt).not.toBeNull();
    const rows = await items(list.id);
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.status).toBe('active');
      expect(Date.parse(r.deleteAt!)).toBeGreaterThanOrEqual(before + 30 * 86_400_000 - 1000);
    }
    const all = (await app.inject('/api/lists')).json();
    expect(all).toHaveLength(1);
  });

  it('returns lists by name case-insensitively, then movie before series', async () => {
    for (const [name, mediaType] of [
      ['Zed', 'movie'],
      ['old', 'series'],
      ['apple', 'movie'],
      ['old', 'movie'],
    ] as const)
      await createList({ name, mediaType, rules: bigMovies });
    const all = (await app.inject('/api/lists')).json() as { name: string; mediaType: string }[];
    expect(all.map((l) => `${l.name}/${l.mediaType}`)).toEqual([
      'apple/movie',
      'old/movie',
      'old/series',
      'Zed/movie',
    ]);
  });

  it('shifts deletion dates when deleteAfterDays changes', async () => {
    const list = await createList();
    const [first] = await items(list.id);
    await app.inject({
      method: 'PUT',
      url: `/api/lists/${list.id}`,
      payload: listBody({ actionConfig: { deleteAfterDays: 40 } }),
    });
    const after = (await items(list.id)).find((r) => r.media.id === first!.media.id)!;
    expect(Date.parse(after.deleteAt!) - Date.parse(first!.deleteAt!)).toBe(10 * 86_400_000);
  });

  it('needs at least 7 days before deletion when auto-delete is on', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/lists',
      payload: listBody({ actionConfig: { autoDelete: true, deleteAfterDays: 3 } }),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/at least 7 days/);
    // Without auto-delete, short (manual) timers are fine.
    await createList({ actionConfig: { autoDelete: false, deleteAfterDays: 0 } });
  });

  it('turning auto-delete on never makes anything due within 7 days', async () => {
    const list = await createList({ actionConfig: { deleteAfterDays: 7 } });
    // Items that have been overdue for a while.
    ctx.db
      .update(listItem)
      .set({ deleteAt: new Date(Date.now() - 30 * 86_400_000).toISOString() })
      .run();
    const before = Date.now();
    const res = await app.inject({
      method: 'PUT',
      url: `/api/lists/${list.id}`,
      payload: listBody({ actionConfig: { autoDelete: true, deleteAfterDays: 7 } }),
    });
    expect(res.statusCode, res.body).toBe(200);
    for (const r of await items(list.id, 'active')) {
      expect(Date.parse(r.deleteAt!)).toBeGreaterThanOrEqual(before + 7 * 86_400_000 - 1000);
    }
  });

  it('re-enabling a list with auto-delete on never makes anything due within 7 days', async () => {
    const auto = { actionConfig: { autoDelete: true, deleteAfterDays: 7 } };
    const list = await createList(auto);
    expect((await items(list.id, 'active')).length).toBeGreaterThan(0);
    await app.inject({
      method: 'PUT',
      url: `/api/lists/${list.id}`,
      payload: listBody({ ...auto, enabled: false }),
    });
    // Disabled lists are not evaluated, so their dates run out while they wait.
    ctx.db
      .update(listItem)
      .set({ deleteAt: new Date(Date.now() - 30 * 86_400_000).toISOString() })
      .run();
    const before = Date.now();
    const res = await app.inject({
      method: 'PUT',
      url: `/api/lists/${list.id}`,
      payload: listBody({ ...auto, enabled: true }),
    });
    expect(res.statusCode, res.body).toBe(200);
    const active = await items(list.id, 'active');
    expect(active.length).toBeGreaterThan(0);
    for (const r of active) {
      expect(Date.parse(r.deleteAt!)).toBeGreaterThanOrEqual(before + 7 * 86_400_000 - 1000);
    }
  });

  it('stores a cron schedule and rejects invalid ones', async () => {
    const bad = await app.inject({
      method: 'POST',
      url: '/api/lists',
      payload: listBody({ schedule: '0 3 * *' }),
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/5 fields/);
    const list = await createList({ schedule: '0 3 * * *' });
    expect(list.schedule).toBe('0 3 * * *');
    const cleared = await app.inject({
      method: 'PUT',
      url: `/api/lists/${list.id}`,
      payload: listBody({ schedule: '' }),
    });
    expect(cleared.json().schedule).toBeNull();
  });

  it('removes items that stop matching, unless the list is sticky', async () => {
    const unwatched = {
      kind: 'group',
      combinator: 'and',
      children: [{ kind: 'condition', field: 'watch.playCount', op: 'lt', value: 1 }],
    };
    const normal = await createList({ name: 'Unwatched', rules: unwatched });
    const sticky = await createList({
      name: 'Unwatched sticky',
      rules: unwatched,
      actionConfig: { stickyItems: true },
    });
    const matrix = media('The Matrix');
    expect((await items(normal.id)).map((r) => r.media.title)).toContain('The Matrix');

    // Someone watches The Matrix.
    const info = structuredClone(f.tautulliMediaInfo);
    (info['1']![1] as { play_count: number }).play_count = 1;
    server.use(...tautulliHandlers(f.TAUTULLI_URL, f.TAUTULLI_KEY, info));
    await ctx.scheduler.trigger('sync', 'manual');

    const find = async (id: number) => (await items(id)).find((r) => r.media.id === matrix.id);
    expect((await find(normal.id))?.status).toBe('removed');
    expect((await find(sticky.id))?.status).toBe('active');
  });

  it('explains why an item matches', async () => {
    const list = await createList();
    const inception = media('Inception', services.radarr.id);
    const res = await app.inject(`/api/lists/${list.id}/items/${inception.id}/explain`);
    expect(res.json()).toMatchObject({
      result: true,
      children: [{ field: 'arr.sizeOnDisk', actual: 12e9, result: true }],
    });
  });

  it('deletes a list and its items', async () => {
    const list = await createList();
    expect((await app.inject({ method: 'DELETE', url: `/api/lists/${list.id}` })).statusCode).toBe(
      204,
    );
    expect(ctx.db.select().from(listItem).all()).toHaveLength(0);
  });
});

describe('list schedules', () => {
  const lastEvaluated = (id: number) =>
    ctx.db.select().from(list).where(eq(list.id, id)).get()!.lastEvaluatedAt;

  it('shows no next run when no scheduled list has a time coming up', async () => {
    const scheduled = await createList({ schedule: '0 3 * * *' });
    const nextRun = () => ctx.scheduler.info().find((j) => j.job === 'lists')!.nextRunAt;
    expect(nextRun()).not.toBeNull();
    // Validated on save; a stored value that no longer resolves never runs, and is not "now".
    ctx.db.update(list).set({ schedule: '0 0 30 2 *' }).where(eq(list.id, scheduled.id)).run();
    expect(ctx.scheduler.isDue('lists')).toBe(false);
    expect(nextRun()).toBeNull();
  });

  it('evaluates scheduled lists on their cron time, not after every sync', async () => {
    const scheduled = await createList({ schedule: '0 3 * * *' });
    const follows = await createList({ name: 'Follows sync' });
    expect(ctx.scheduler.isDue('lists')).toBe(false); // just evaluated on save

    const before = lastEvaluated(scheduled.id);
    await ctx.scheduler.trigger('sync', 'manual');
    expect(lastEvaluated(scheduled.id)).toBe(before);
    expect(lastEvaluated(follows.id)).not.toBe(lastEvaluated(scheduled.id));

    // Last evaluated two days ago: 03:00 has passed since, so the next tick evaluates it.
    const old = new Date(Date.now() - 2 * 86_400_000).toISOString();
    ctx.db.update(list).set({ lastEvaluatedAt: old }).where(eq(list.id, scheduled.id)).run();
    expect(ctx.scheduler.isDue('lists')).toBe(true);
    await ctx.scheduler.tick();
    expect(lastEvaluated(scheduled.id)! > old).toBe(true);
    expect(ctx.scheduler.isDue('lists')).toBe(false);
    const info = ctx.scheduler.info().find((j) => j.job === 'lists');
    expect(info?.nextRunAt).not.toBeNull();
  });

  it('is idle without scheduled lists', async () => {
    await createList();
    expect(ctx.scheduler.isDue('lists')).toBe(false);
    expect(ctx.scheduler.info().find((j) => j.job === 'lists')).toMatchObject({
      nextRunAt: null,
      note: 'No enabled list has its own schedule',
    });
  });
});

describe('whitelist', () => {
  it('whitelists for one list, survives re-evaluation, and is logged', async () => {
    const list = await createList();
    const tenet = media('Tenet');
    const res = await act(list.id, {
      action: 'whitelist',
      mediaItemIds: [tenet.id],
      scope: 'list',
      reason: 'Rewatching',
    });
    expect(res.json()).toMatchObject({ succeeded: 1, failed: 0 });

    await app.inject({ method: 'POST', url: `/api/lists/${list.id}/evaluate` });
    const row = (await items(list.id)).find((r) => r.media.id === tenet.id)!;
    expect(row).toMatchObject({
      status: 'whitelisted',
      exclusion: { global: false, reason: 'Rewatching' },
    });
    expect(logs()).toEqual([
      expect.objectContaining({
        action: 'whitelist',
        mediaItemId: tenet.id,
        title: 'Tenet (2020)',
        success: true,
      }),
    ]);
  });

  it('global whitelists apply to every list, including lists created later', async () => {
    const a = await createList({ name: 'A' });
    const tenet = media('Tenet');
    await act(a.id, { action: 'whitelist', mediaItemIds: [tenet.id], scope: 'global' });
    const b = await createList({ name: 'B' });
    expect((await items(b.id)).find((r) => r.media.id === tenet.id)).toMatchObject({
      status: 'whitelisted',
      exclusion: { global: true },
    });
    const preview = await app.inject({
      method: 'POST',
      url: '/api/lists/preview',
      payload: { mediaType: 'movie', rules: bigMovies },
    });
    expect(preview.json().whitelisted).toBe(1);
  });

  it('shows the longest-lasting whitelist when an item has a global and a list entry', async () => {
    const list = await createList();
    const tenet = media('Tenet');
    await act(list.id, { action: 'whitelist', mediaItemIds: [tenet.id], scope: 'global' });
    await act(list.id, {
      action: 'whitelist',
      mediaItemIds: [tenet.id],
      scope: 'list',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const row = (await items(list.id, 'whitelisted')).find((r) => r.media.id === tenet.id)!;
    expect(row.exclusion).toMatchObject({ global: true });
  });

  it('unwhitelisting puts the item back on the list', async () => {
    const list = await createList();
    const tenet = media('Tenet');
    await act(list.id, { action: 'whitelist', mediaItemIds: [tenet.id], scope: 'global' });
    await act(list.id, { action: 'unwhitelist', mediaItemIds: [tenet.id] });
    expect((await items(list.id)).find((r) => r.media.id === tenet.id)?.status).toBe('active');
    expect(ctx.db.select().from(exclusion).all()).toHaveLength(0);
    expect(logs().map((l) => l.action)).toEqual(['whitelist', 'unwhitelist']);
  });

  it('expired whitelists stop applying', async () => {
    const list = await createList();
    const tenet = media('Tenet');
    await act(list.id, {
      action: 'whitelist',
      mediaItemIds: [tenet.id],
      scope: 'list',
      expiresAt: new Date(Date.now() + 1000).toISOString(),
    });
    ctx.db
      .update(exclusion)
      .set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
      .run();
    await app.inject({ method: 'POST', url: `/api/lists/${list.id}/evaluate` });
    expect((await items(list.id)).find((r) => r.media.id === tenet.id)?.status).toBe('active');
  });

  it('resets timers of active items', async () => {
    const list = await createList({ actionConfig: { deleteAfterDays: 10 } });
    const tenet = media('Tenet');
    ctx.db
      .update(listItem)
      .set({ deleteAt: new Date().toISOString() })
      .where(eq(listItem.mediaItemId, tenet.id))
      .run();
    const res = await act(list.id, { action: 'resetTimer', mediaItemIds: [tenet.id] });
    expect(res.json().succeeded).toBe(1);
    const row = (await items(list.id)).find((r) => r.media.id === tenet.id)!;
    expect(Date.parse(row.deleteAt!)).toBeGreaterThan(Date.now() + 9 * 86_400_000);
    expect(logs().at(-1)).toMatchObject({ action: 'reset_timer' });
  });
});

describe('delete', () => {
  it('only logs in dry run (the default) and never calls Sonarr/Radarr', async () => {
    const list = await createList();
    const inception = media('Inception', services.radarr.id);
    const res = await act(list.id, {
      action: 'delete',
      mediaItemIds: [inception.id],
      addImportExclusion: true,
    });
    expect(res.json()).toMatchObject({ dryRun: true, succeeded: 1, failed: 0 });
    expect(requestLog).toHaveLength(0);
    expect(logs()).toEqual([
      expect.objectContaining({
        action: 'dry_run_delete',
        dryRun: true,
        success: true,
        details: expect.objectContaining({
          wouldRequest: `DELETE ${f.RADARR_URL}/api/v3/movie/1?deleteFiles=true&addImportExclusion=true`,
        }),
      }),
    ]);
    expect(media('Inception', services.radarr.id).removedAt).toBeNull();
    expect((await items(list.id, 'active')).some((r) => r.media.id === inception.id)).toBe(true);
  });

  it('deletes through Radarr with deleteFiles=true when dry run is off', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const list = await createList();
    const inception = media('Inception', services.radarr.id);
    const res = await act(list.id, {
      action: 'delete',
      mediaItemIds: [inception.id],
      addImportExclusion: true,
    });
    expect(res.json()).toMatchObject({ dryRun: false, succeeded: 1, failed: 0 });

    const [del] = deleteRequests();
    expect(deleteRequests()).toHaveLength(1);
    const url = new URL(del!.url);
    expect(url.origin + url.pathname).toBe(`${f.RADARR_URL}/api/v3/movie/1`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      deleteFiles: 'true',
      addImportExclusion: 'true',
    });
    expect(del!.headers.get('x-api-key')).toBe(f.RADARR_KEY);

    const [attempt, done] = logs();
    expect(logs()).toHaveLength(2);
    expect(attempt).toMatchObject({ action: 'delete_attempt', dryRun: false, success: false });
    expect(done).toMatchObject({
      action: 'delete',
      dryRun: false,
      success: true,
      arrId: 1,
      sizeBytes: 12e9,
      details: expect.objectContaining({ attemptId: attempt!.id }),
    });
    expect(media('Inception', services.radarr.id).removedAt).not.toBeNull();
    expect((await items(list.id, 'deleted')).map((r) => r.media.id)).toEqual([inception.id]);
  });

  it('uses addImportListExclusion for Sonarr', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const list = await createList({
      mediaType: 'series',
      rules: {
        kind: 'group',
        combinator: 'and',
        children: [{ kind: 'condition', field: 'arr.status', op: 'eq', value: 'ended' }],
      },
    });
    const wire = media('The Wire'); // 30 GB, under the default 100 GB cap
    await act(list.id, { action: 'delete', mediaItemIds: [wire.id], addImportExclusion: false });
    const url = new URL(deleteRequests()[0]!.url);
    expect(url.pathname).toBe('/api/v3/series/2');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      deleteFiles: 'true',
      addImportListExclusion: 'false',
    });
  });

  it('keeps deleted items deleted when they reappear in a sync', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const list = await createList();
    const inception = media('Inception', services.radarr.id);
    await act(list.id, {
      action: 'delete',
      mediaItemIds: [inception.id],
      addImportExclusion: false,
    });
    // The fixtures still contain Inception, like Plex before it notices the files are gone.
    await ctx.scheduler.trigger('sync', 'manual');
    expect((await items(list.id)).find((r) => r.media.id === inception.id)?.status).toBe('deleted');
  });

  it('refuses the whole request when it exceeds the item cap', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false, 'deletion.maxItemsPerRun': 1 });
    const list = await createList();
    const ids = (await items(list.id)).map((r) => r.media.id);
    const res = await act(list.id, {
      action: 'delete',
      mediaItemIds: ids.slice(0, 2),
      addImportExclusion: false,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/at most 1 may be deleted per run/);
    expect(requestLog).toHaveLength(0);
    expect(logs()).toHaveLength(0);
  });

  it('refuses the whole request when it exceeds the size cap, in dry run too', async () => {
    setSettings(ctx.db, { 'deletion.maxGbPerRun': 50 });
    const list = await createList();
    const big = media('Inception', services.radarr4k.id); // 60 GB
    const res = await act(list.id, {
      action: 'delete',
      mediaItemIds: [big.id],
      addImportExclusion: false,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/at most 50 GB/);
  });

  it('refuses unmatched and ambiguous items, and logs the refusal', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const list = await createList();
    const dune = media('Dune');
    const res = await act(list.id, {
      action: 'delete',
      mediaItemIds: [dune.id],
      addImportExclusion: false,
    });
    expect(res.json()).toMatchObject({
      succeeded: 0,
      failed: 1,
      results: [{ message: expect.stringMatching(/Several Plex or Sonarr\/Radarr items/) }],
    });
    expect(deleteRequests()).toHaveLength(0);
    expect(logs()).toEqual([expect.objectContaining({ action: 'delete', success: false })]);
  });

  it('refuses when the Radarr id now belongs to a different movie', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    server.use(
      http.get(`${f.RADARR_URL}/api/v3/movie/1`, () =>
        HttpResponse.json({ id: 1, title: 'Something Else', tmdbId: 42 }),
      ),
    );
    const list = await createList();
    const inception = media('Inception', services.radarr.id);
    const res = await act(list.id, {
      action: 'delete',
      mediaItemIds: [inception.id],
      addImportExclusion: false,
    });
    expect(res.json().results[0].message).toMatch(
      /Radarr movie 1 is now "Something Else" \(tmdbId 42\), not tmdbId 27205/,
    );
    expect(deleteRequests()).toHaveLength(0);
    expect(media('Inception', services.radarr.id).removedAt).toBeNull();
  });

  it('records Radarr errors and leaves the item on the list', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    server.use(
      http.delete(`${f.RADARR_URL}/api/v3/movie/:id`, () =>
        HttpResponse.json({ message: 'boom' }, { status: 500 }),
      ),
    );
    const list = await createList();
    const inception = media('Inception', services.radarr.id);
    const res = await act(list.id, {
      action: 'delete',
      mediaItemIds: [inception.id],
      addImportExclusion: false,
    });
    // A 500 after the DELETE went out may still have deleted the files: result unknown.
    const message =
      'Radarr returned HTTP 500; it may have been deleted anyway (the next sync shows), so it counts against the limits';
    expect(res.json()).toMatchObject({ failed: 1, results: [{ message }] });
    const [attempt] = logs();
    expect(logs()).toEqual([
      expect.objectContaining({ action: 'delete_attempt' }),
      expect.objectContaining({
        action: 'delete',
        success: false,
        details: expect.objectContaining({
          error: message,
          outcomeUnknown: true,
          attemptId: attempt!.id,
        }),
      }),
    ]);
    expect((await items(list.id, 'active')).some((r) => r.media.id === inception.id)).toBe(true);
  });

  it('refuses items whose service is disabled', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const list = await createList();
    await app.inject({
      method: 'PUT',
      url: `/api/services/${services.radarr.id}`,
      payload: { name: 'Radarr', url: f.RADARR_URL, apiKey: '', enabled: false },
    });
    const inception = media('Inception', services.radarr.id);
    const res = await act(list.id, {
      action: 'delete',
      mediaItemIds: [inception.id],
      addImportExclusion: false,
    });
    expect(res.json().results[0].message).toBe('Radarr is disabled');
    expect(deleteRequests()).toHaveLength(0);
  });
});

describe('delete refusals', () => {
  beforeEach(() => setSettings(ctx.db, { 'deletion.dryRun': false }));

  const del = (listId: number, ids: number[], over: Record<string, unknown> = {}) =>
    act(listId, { action: 'delete', mediaItemIds: ids, addImportExclusion: false, ...over });

  it('never deletes an item whitelisted on every list, even from a stale page of another list', async () => {
    const a = await createList({ name: 'A' });
    const b = await createList({ name: 'B' });
    const tenet = media('Tenet');
    await act(a.id, { action: 'whitelist', mediaItemIds: [tenet.id], scope: 'global' });
    // List B still has Tenet as active until it is re-evaluated.
    const res = await del(b.id, [tenet.id]);
    expect(res.json()).toMatchObject({
      succeeded: 0,
      results: [{ message: 'Whitelisted, so it is never deleted' }],
    });
    expect(requestLog).toHaveLength(0);
    expect(logs().at(-1)).toMatchObject({ action: 'delete', success: false });
  });

  it('never deletes an item whitelisted on this list', async () => {
    const list = await createList();
    const tenet = media('Tenet');
    await act(list.id, { action: 'whitelist', mediaItemIds: [tenet.id], scope: 'list' });
    const res = await del(list.id, [tenet.id]);
    expect(res.json().results[0].message).toMatch(/Whitelisted/);
    expect(requestLog).toHaveLength(0);
  });

  it('refuses items that are not active on the list', async () => {
    const list = await createList();
    const matrix = media('The Matrix'); // 8 GB, not a "big movie"
    const res = await del(list.id, [matrix.id]);
    expect(res.json().results[0].message).toMatch(/Not on this list/);
    expect(requestLog).toHaveLength(0);
  });

  it('refuses items that are no longer in the library', async () => {
    const list = await createList();
    const tenet = media('Tenet');
    ctx.db
      .update(mediaItem)
      .set({ removedAt: new Date().toISOString() })
      .where(eq(mediaItem.id, tenet.id))
      .run();
    const res = await del(list.id, [tenet.id]);
    expect(res.json().results[0].message).toBe('Item is no longer in the library');
    expect(requestLog).toHaveLength(0);
  });

  it('logs ids that do not exist', async () => {
    const list = await createList();
    const res = await del(list.id, [999_999]);
    expect(res.json().results[0].message).toBe('Item not found');
    expect(logs()).toEqual([
      expect.objectContaining({ mediaItemId: 999_999, success: false, dryRun: false }),
    ]);
  });

  it('refuses with 409 when dry run changed since the user confirmed, and does nothing', async () => {
    const list = await createList();
    const tenet = media('Tenet');
    // The dialog still showed "dry run", but it has been turned off since.
    const res = await del(list.id, [tenet.id], { expectDryRun: true });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/Dry run was turned off/);
    expect(requestLog).toHaveLength(0);
    expect(logs()).toHaveLength(0);
  });

  it('refuses items with an unknown size', async () => {
    const list = await createList();
    const tenet = media('Tenet');
    ctx.db.update(mediaItem).set({ sizeBytes: null }).where(eq(mediaItem.id, tenet.id)).run();
    await app.inject({ method: 'POST', url: `/api/lists/${list.id}/evaluate` });
    const res = await del(list.id, [tenet.id]);
    expect(res.json().results[0].message).toMatch(/size is unknown|Not on this list/);
    expect(deleteRequests()).toHaveLength(0);
  });

  it('checks the GB limit against the size Radarr reports now, not the cached one', async () => {
    setSettings(ctx.db, { 'deletion.maxGbPerRun': 50 });
    server.use(
      http.get(`${f.RADARR_URL}/api/v3/movie/1`, () =>
        HttpResponse.json({
          id: 1,
          title: 'Inception',
          tmdbId: 27205,
          imdbId: 'tt1375666',
          path: '/movies/Inception (2010)',
          sizeOnDisk: 80e9, // grew since the last sync (cached: 12 GB)
        }),
      ),
    );
    const list = await createList();
    const inception = media('Inception', services.radarr.id);
    const res = await del(list.id, [inception.id]);
    expect(res.json().results[0].message).toMatch(/would exceed the 50 GB limit/);
    expect(deleteRequests()).toHaveLength(0);
  });

  it('refuses when the Sonarr id now belongs to a different series', async () => {
    server.use(
      http.get(`${f.SONARR_URL}/api/v3/series/2`, () =>
        HttpResponse.json({ id: 2, title: 'Something Else', tvdbId: 1 }),
      ),
    );
    const list = await createList({
      mediaType: 'series',
      rules: {
        kind: 'group',
        combinator: 'and',
        children: [{ kind: 'condition', field: 'arr.status', op: 'eq', value: 'ended' }],
      },
    });
    const res = await del(list.id, [media('The Wire').id]);
    expect(res.json().results[0].message).toMatch(/Sonarr series 2 is now "Something Else"/);
    expect(deleteRequests()).toHaveLength(0);
  });

  it('refuses when the Sonarr series has moved to another folder', async () => {
    const wire = f.sonarrSeries.find((x) => x.title === 'The Wire')!;
    server.use(
      http.get(`${f.SONARR_URL}/api/v3/series/2`, () =>
        HttpResponse.json({ ...wire, path: '/tv-archive/The Wire' }),
      ),
    );
    const list = await createList({
      mediaType: 'series',
      rules: {
        kind: 'group',
        combinator: 'and',
        children: [{ kind: 'condition', field: 'arr.status', op: 'eq', value: 'ended' }],
      },
    });
    const res = await del(list.id, [media('The Wire').id]);
    expect(res.json().results[0].message).toMatch(/has moved to \/tv-archive\/The Wire/);
    expect(deleteRequests()).toHaveLength(0);
  });

  it('refuses while a sync or another delete holds the media lock', async () => {
    const list = await createList();
    let release!: () => void;
    const held = mediaLock.run(() => new Promise<void>((r) => (release = r)));
    const res = await del(list.id, [media('Tenet').id]);
    release();
    await held;
    expect(res.statusCode).toBe(409);
    expect(requestLog).toHaveLength(0);
  });

  it('a sync started during a delete waits, and does not bring the item back', async () => {
    const list = await createList();
    const inception = media('Inception', services.radarr.id);
    // Called directly so the delete takes the lock synchronously, before the sync asks for it.
    const deleting = deleteMediaItems(ctx.db, {
      mediaItemIds: [inception.id],
      listId: list.id,
      actor: 'test',
      addImportExclusion: false,
    });
    const syncing = runSync(ctx.db);
    await Promise.all([deleting, syncing]);
    expect(media('Inception', services.radarr.id)?.removedAt ?? 'gone').not.toBeNull();
    expect((await items(list.id)).find((r) => r.media.id === inception.id)?.status).toBe('deleted');
  });
});

describe('delete attempts', () => {
  beforeEach(() => setSettings(ctx.db, { 'deletion.dryRun': false }));

  it('writes the attempt row before the DELETE reaches Radarr', async () => {
    const seen: string[][] = [];
    server.use(
      http.delete(`${f.RADARR_URL}/api/v3/movie/:id`, () => {
        seen.push(logs().map((l) => l.action));
        return new HttpResponse(null, { status: 200 });
      }),
    );
    const list = await createList();
    await act(list.id, {
      action: 'delete',
      mediaItemIds: [media('Inception', services.radarr.id).id],
      addImportExclusion: false,
    });
    expect(seen).toEqual([['delete_attempt']]);
  });

  it('writes no attempt when the delete is refused before the request', async () => {
    const list = await createList();
    await act(list.id, {
      action: 'delete',
      mediaItemIds: [media('Home Video').id],
      addImportExclusion: false,
    });
    expect(logs().map((l) => l.action)).toEqual(['delete']);
  });

  it('activity hides attempts with an outcome and shows ones without', async () => {
    const list = await createList();
    await act(list.id, {
      action: 'delete',
      mediaItemIds: [media('Inception', services.radarr.id).id],
      addImportExclusion: false,
    });
    // As if the process had stopped right after sending a DELETE.
    ctx.db
      .insert(actionLog)
      .values({
        action: 'delete_attempt',
        actor: 'job:auto-delete',
        title: 'Tenet (2020)',
        dryRun: false,
        success: false,
        details: { service: 'Radarr' },
      })
      .run();
    const res = (await app.inject('/api/activity')).json();
    expect(res.map((r: { action: string; title: string }) => `${r.action} ${r.title}`)).toEqual([
      'delete_attempt Tenet (2020)',
      'delete Inception (2010)',
    ]);
  });
});

describe('activity', () => {
  it('lists the audit log newest first with list names', async () => {
    const list = await createList();
    const tenet = media('Tenet');
    await act(list.id, { action: 'whitelist', mediaItemIds: [tenet.id], scope: 'list' });
    await act(list.id, { action: 'unwhitelist', mediaItemIds: [tenet.id] });
    const res = (await app.inject('/api/activity')).json();
    expect(res.map((r: { action: string }) => r.action)).toEqual(['unwhitelist', 'whitelist']);
    expect(res[0]).toMatchObject({ listName: 'Big movies', title: 'Tenet (2020)' });
  });
});

describe('facets', () => {
  it('lists libraries, instances and known values', async () => {
    const res = (await app.inject('/api/media/facets')).json();
    expect(res.libraries.map((l: { title: string }) => l.title)).toEqual(['Movies', 'TV Shows']);
    expect(res.instances.map((i: { name: string }) => i.name).sort()).toEqual([
      'Radarr',
      'Radarr 4K',
      'Sonarr',
    ]);
    expect(res.values['arr.tags']).toEqual(['family', 'keep']);
    expect(res.values['arr.genres']).toContain('Science Fiction');
    expect(res.values['seerr.requestedBy']).toEqual([]);
  });
});

describe('Seerr requests', () => {
  beforeEach(async () => {
    await addFixtureSeerr(ctx);
    await runSync(ctx.db);
  });

  it('lists requesters in the facets', async () => {
    const res = (await app.inject('/api/media/facets')).json();
    expect(res.values['seerr.requestedBy']).toEqual(['Alice', 'Bob', 'carol', 'Dave']);
  });

  it('puts requests and the Seerr link on media, without the key', async () => {
    const res = await app.inject('/api/media');
    expect(res.body).not.toContain(f.SEERR_KEY);
    const all = res.json() as {
      title: string;
      matchStatus: string;
      requests: unknown[] | null;
      links: { service: string; url: string }[];
    }[];
    const inception = all.find((m) => m.title === 'Inception' && m.matchStatus === 'matched')!;
    expect(inception.requests).toEqual([
      { user: 'Alice', requestedAt: '2023-01-05T10:00:00.000Z', is4k: false },
    ]);
    expect(inception.links.find((l) => l.service === 'seerr')?.url).toBe(
      `${f.SEERR_URL}/movie/27205`,
    );
    expect(all.find((m) => m.title === 'The Wire')!.requests).toEqual([]);
  });

  it('previews a list on the latest request date', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/lists/preview',
      payload: listBody({
        mediaType: 'series',
        rules: {
          kind: 'group',
          combinator: 'and',
          children: [
            { kind: 'condition', field: 'seerr.requestedBy', op: 'contains', value: ['carol'] },
          ],
        },
      }),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().items.map((m: { title: string }) => m.title)).toEqual(['Breaking Bad']);

    const old = await app.inject({
      method: 'POST',
      url: '/api/lists/preview',
      payload: listBody({
        rules: {
          kind: 'group',
          combinator: 'or',
          children: [
            { kind: 'condition', field: 'seerr.requestedAt', op: 'olderThanDays', value: 90 },
            { kind: 'condition', field: 'seerr.requested', op: 'eq', value: false },
          ],
        },
      }),
    });
    expect(old.statusCode, old.body).toBe(200);
    // Every movie: all requests are years old; The Matrix (declined), Home Video and Dune have none.
    expect(
      old
        .json()
        .items.map((m: { title: string }) => m.title)
        .sort(),
    ).toEqual(['Dune', 'Home Video', 'Inception', 'Inception', 'Tenet', 'The Matrix']);
  });
});
