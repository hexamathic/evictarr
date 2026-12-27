import { beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import type { AppContext } from '../src/context.js';
import { jobRun, mediaItem } from '../src/db/schema.js';
import { createService } from '../src/services/service-repo.js';
import { runSync, upsertMedia } from '../src/sync/sync-job.js';
import { JobAlreadyRunningError, failInterruptedRuns, runJob } from '../src/jobs/runner.js';
import type { MediaRecord } from '../src/sync/match.js';
import { server } from './msw/server.js';
import { allHandlers, plexHandlers, radarrHandlers, requestLog } from './msw/handlers.js';
import * as f from './msw/fixtures.js';
import { createTestContext } from './helpers.js';

let ctx: AppContext;

function addAllServices() {
  const { db } = ctx;
  createService(db, {
    type: 'plex',
    name: 'Plex',
    url: f.PLEX_URL,
    apiKey: f.PLEX_TOKEN,
    enabled: true,
  });
  createService(db, {
    type: 'tautulli',
    name: 'Tautulli',
    url: f.TAUTULLI_URL,
    apiKey: f.TAUTULLI_KEY,
    enabled: true,
  });
  createService(db, {
    type: 'sonarr',
    name: 'Sonarr',
    url: f.SONARR_URL,
    apiKey: f.SONARR_KEY,
    enabled: true,
  });
  const radarr = createService(db, {
    type: 'radarr',
    name: 'Radarr',
    url: f.RADARR_URL,
    apiKey: f.RADARR_KEY,
    enabled: true,
  });
  const radarr4k = createService(db, {
    type: 'radarr',
    name: 'Radarr 4K',
    url: f.RADARR4K_URL,
    apiKey: f.RADARR4K_KEY,
    enabled: true,
  });
  return { radarr, radarr4k };
}

const active = () =>
  ctx.db
    .select()
    .from(mediaItem)
    .all()
    .filter((r) => !r.removedAt);

beforeEach(() => {
  ctx = createTestContext();
  requestLog.length = 0;
  server.use(...allHandlers());
});

describe('runSync', () => {
  it('builds the media cache from all services', async () => {
    const { radarr } = addAllServices();
    const stats = await runSync(ctx.db);
    expect(stats).toMatchObject({
      plexItems: 6,
      arrItems: 10,
      tautulliRows: 4,
      matched: 3,
      unmatched: 2,
      ambiguous: 1,
      arrOnly: 3,
      removed: 0,
      warnings: [],
    });
    const inception = active().find((r) => r.plexRatingKey === '101');
    expect(inception).toMatchObject({
      arrServiceId: radarr.id,
      arrId: 1,
      tautulliPlayCount: 3,
      matchStatus: 'matched',
    });
  });

  it('only issues GET requests (Phase 2 is read-only)', async () => {
    addAllServices();
    await runSync(ctx.db);
    expect(requestLog.length).toBeGreaterThan(0);
    expect(new Set(requestLog.map((r) => r.method))).toEqual(new Set(['GET']));
  });

  it('is idempotent and keeps ids stable', async () => {
    addAllServices();
    await runSync(ctx.db);
    const before = active().map((r) => [r.id, r.title, r.matchStatus]);
    await runSync(ctx.db);
    expect(active().map((r) => [r.id, r.title, r.matchStatus])).toEqual(before);
  });

  it('soft-removes items that disappear and restores them when they return', async () => {
    addAllServices();
    await runSync(ctx.db);
    const homeVideo = active().find((r) => r.title === 'Home Video')!;

    server.use(
      ...plexHandlers(f.PLEX_URL, f.PLEX_TOKEN, {
        '1': f.plexMovies.filter((m) => m.title !== 'Home Video'),
        '2': f.plexShows,
      }),
    );
    const stats = await runSync(ctx.db);
    expect(stats.removed).toBe(1);
    const gone = ctx.db.select().from(mediaItem).where(eq(mediaItem.id, homeVideo.id)).get()!;
    expect(gone.removedAt).not.toBeNull();
    expect(gone.plexRatingKey).toBeNull();

    server.resetHandlers(...allHandlers());
    await runSync(ctx.db);
    const back = active().find((r) => r.title === 'Home Video')!;
    expect(back.removedAt).toBeNull();
  });

  it('keeps the same row when an arr_only item shows up in Plex', async () => {
    addAllServices();
    await runSync(ctx.db);
    const tenet = active().find((r) => r.title === 'Tenet')!;
    expect(tenet.matchStatus).toBe('arr_only');

    const tenetInPlex = {
      ratingKey: '105',
      type: 'movie',
      title: 'Tenet',
      year: 2020,
      Guid: [{ id: 'tmdb://577922' }],
      Media: [{ Part: [{ file: '/data/media/movies/Tenet (2020)/Tenet.mkv' }] }],
    };
    server.use(
      ...plexHandlers(f.PLEX_URL, f.PLEX_TOKEN, {
        '1': [...f.plexMovies, tenetInPlex],
        '2': f.plexShows,
      }),
    );
    await runSync(ctx.db);
    const after = active().filter((r) => r.title === 'Tenet');
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: tenet.id, plexRatingKey: '105', matchStatus: 'matched' });
  });

  it('aborts without touching the cache when any service fails', async () => {
    addAllServices();
    await runSync(ctx.db);
    const before = active().length;
    server.use(http.get(`${f.TAUTULLI_URL}/api/v2`, () => HttpResponse.json({}, { status: 500 })));
    await expect(runSync(ctx.db)).rejects.toThrow(
      /Sync aborted, the cache was not changed: Tautulli returned HTTP 500/,
    );
    expect(active()).toHaveLength(before);
  });

  it('stops when a source suddenly returns nothing, unless forced', async () => {
    addAllServices();
    const first = await ctx.scheduler.trigger('sync', 'manual');
    expect(first.status).toBe('success');
    const before = active().length;

    // Plex lost access to its libraries: every item would look removed and unwatched.
    server.use(...plexHandlers(f.PLEX_URL, f.PLEX_TOKEN, { '1': [], '2': [] }));
    const stopped = await ctx.scheduler.trigger('sync', 'manual');
    expect(stopped.status).toBe('failed');
    expect(stopped.error).toMatch(/^Sync stopped: Plex returned 0 items, 6 last time/);
    expect(active()).toHaveLength(before);

    const forced = await ctx.scheduler.trigger('sync', 'manual', { force: true });
    expect(forced.status).toBe('success');
    expect(active().every((r) => r.plexRatingKey === null)).toBe(true);
  });

  it('fails clearly with no services, and warns when Plex/Tautulli are missing', async () => {
    await expect(runSync(ctx.db)).rejects.toThrow(/No services/);
    createService(ctx.db, {
      type: 'radarr',
      name: 'Radarr',
      url: f.RADARR_URL,
      apiKey: f.RADARR_KEY,
      enabled: true,
    });
    server.use(...radarrHandlers());
    const stats = await runSync(ctx.db);
    expect(stats.arrOnly).toBe(4);
    expect(stats.warnings).toHaveLength(2);
  });

  it('skips disabled services', async () => {
    addAllServices();
    createService(ctx.db, {
      type: 'sonarr',
      name: 'Old Sonarr',
      url: 'http://disabled.test',
      apiKey: 'x',
      enabled: false,
    });
    await expect(runSync(ctx.db)).resolves.toMatchObject({ matched: 3 });
  });
});

describe('upsertMedia', () => {
  const rec = (over: Partial<MediaRecord>): MediaRecord => ({
    type: 'movie',
    title: 'X',
    year: null,
    tmdbId: 1,
    tvdbId: null,
    imdbId: null,
    plexRatingKey: null,
    plexSectionId: null,
    plexLibraryTitle: null,
    plexGuid: null,
    plexThumb: null,
    plexAddedAt: null,
    plexLastViewedAt: null,
    plexViewCount: null,
    tautulliLastPlayed: null,
    tautulliPlayCount: null,
    arrServiceId: null,
    arrId: null,
    arrPath: null,
    sizeBytes: null,
    arrAddedAt: null,
    releaseDate: null,
    matchStatus: 'unmatched',
    facts: {},
    ...over,
  });

  it('follows an item when Plex gives it a new ratingKey', () => {
    const svc = createService(ctx.db, {
      type: 'radarr',
      name: 'R',
      url: f.RADARR_URL,
      apiKey: 'k',
      enabled: true,
    });
    upsertMedia(ctx.db, [
      rec({ plexRatingKey: '1', arrServiceId: svc.id, arrId: 5, matchStatus: 'matched' }),
    ]);
    const [first] = active();
    upsertMedia(ctx.db, [
      rec({ plexRatingKey: '2', arrServiceId: svc.id, arrId: 5, matchStatus: 'matched' }),
    ]);
    expect(active()).toEqual([expect.objectContaining({ id: first!.id, plexRatingKey: '2' })]);
  });
});

describe('job runner', () => {
  it('records runs and refuses to overlap', async () => {
    let release!: () => void;
    const slow = runJob(
      ctx.db,
      'sync',
      'manual',
      () => new Promise<Record<string, unknown>>((r) => (release = () => r({ ok: 1 }))),
    );
    await expect(runJob(ctx.db, 'sync', 'manual', async () => ({}))).rejects.toThrow(
      JobAlreadyRunningError,
    );
    release();
    await expect(slow).resolves.toMatchObject({ status: 'success', stats: { ok: 1 } });
  });

  it('records failures with the error message', async () => {
    const run = await runJob(ctx.db, 'sync', 'schedule', async () => {
      throw new Error('boom');
    });
    expect(run).toMatchObject({ status: 'failed', error: 'boom', trigger: 'schedule' });
  });

  it('marks runs interrupted by a restart as failed', () => {
    ctx.db.insert(jobRun).values({ job: 'sync', status: 'running', trigger: 'manual' }).run();
    expect(failInterruptedRuns(ctx.db)).toBe(1);
    expect(ctx.db.select().from(jobRun).get()).toMatchObject({ status: 'failed' });
  });
});

describe('scheduler', () => {
  it('is due when never run and services exist, and not due right after a run', async () => {
    expect(ctx.scheduler.isDue('sync')).toBe(false); // no services yet
    addAllServices();
    expect(ctx.scheduler.isDue('sync')).toBe(true);
    await ctx.scheduler.tick();
    expect(ctx.scheduler.isDue('sync')).toBe(false);
    expect(ctx.scheduler.isDue('sync', Date.now() + 6 * 3600_000 + 1)).toBe(true);
    expect(active().length).toBeGreaterThan(0);
  });
});

describe('media, jobs and settings API', () => {
  it('runs a sync on demand and lists media with derived fields', async () => {
    addAllServices();
    const app = await buildApp(ctx);
    const start = await app.inject({ method: 'POST', url: '/api/jobs/sync/run' });
    expect(start.statusCode).toBe(202);
    await vi.waitFor(async () => {
      const jobs = (await app.inject('/api/jobs')).json();
      expect(jobs[0]).toMatchObject({
        job: 'sync',
        running: false,
        lastRun: { status: 'success' },
      });
    });

    const media = (await app.inject('/api/media')).json();
    expect(media).toHaveLength(9);
    const inception = media.find((m: { plexRatingKey: string }) => m.plexRatingKey === '101');
    expect(inception).toMatchObject({
      arrServiceName: 'Radarr',
      lastWatchedAt: '2024-06-15T21:00:00.000Z', // Tautulli is more recent than Plex here
      playCount: 3,
      hasPoster: true,
    });

    const unmatched = (await app.inject('/api/media?status=unmatched')).json();
    expect(unmatched.map((m: { title: string }) => m.title).sort()).toEqual([
      'Home Video',
      'Unknown Show',
    ]);
    const series = (await app.inject('/api/media?type=series&q=break')).json();
    // % and _ are literal in searches, not wildcards.
    ctx.db.update(mediaItem).set({ title: '100% Wolf' }).where(eq(mediaItem.title, 'Tenet')).run();
    const pct = (await app.inject('/api/media?q=100%25')).json();
    expect(pct.map((m: { title: string }) => m.title)).toEqual(['100% Wolf']);
    expect((await app.inject('/api/media?q=_')).json()).toEqual([]);
    expect(series.map((m: { title: string }) => m.title)).toEqual(['Breaking Bad']);

    const runs = (await app.inject('/api/jobs/runs')).json();
    expect(runs[0]).toMatchObject({ job: 'sync', trigger: 'manual', status: 'success' });
  });

  it('proxies posters through the server', async () => {
    addAllServices();
    await runSync(ctx.db);
    const app = await buildApp(ctx);
    const item = active().find((r) => r.plexRatingKey === '101')!;
    const res = await app.inject(`/api/media/${item.id}/poster`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toContain('max-age');
    const noThumb = active().find((r) => r.title === 'Tenet')!;
    expect((await app.inject(`/api/media/${noThumb.id}/poster`)).statusCode).toBe(404);
  });

  it('exposes settings with dry run on by default and keeps unsent settings unchanged', async () => {
    const app = await buildApp(ctx);
    expect((await app.inject('/api/settings')).json()).toMatchObject({
      'deletion.dryRun': true,
      'sync.intervalHours': 6,
    });
    // Turning dry run off needs the confirmation phrase, not only in the UI.
    for (const confirm of [undefined, 'yes']) {
      const refused = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        payload: { 'deletion.dryRun': false, confirm },
      });
      expect(refused.statusCode).toBe(400);
    }
    expect((await app.inject('/api/settings')).json()['deletion.dryRun']).toBe(true);
    const off = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { 'deletion.dryRun': false, confirm: 'Delete for real' },
    });
    expect(off.json()['deletion.dryRun']).toBe(false);
    // Turning it back on never needs confirmation.
    const on = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { 'deletion.dryRun': true },
    });
    expect(on.json()['deletion.dryRun']).toBe(true);
    await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { 'deletion.dryRun': false, confirm: 'delete for real' },
    });
    // Saving another setting must not reset dry run or the caps to their defaults.
    const ok = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { 'sync.intervalHours': 12 },
    });
    expect(ok.json()).toMatchObject({
      'sync.intervalHours': 12,
      'deletion.dryRun': false,
      'deletion.maxItemsPerRun': 10,
    });
    const bad = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { 'deletion.maxItemsPerRun': 0 },
    });
    expect(bad.statusCode).toBe(400);
    const unknown = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { nope: true },
    });
    expect(unknown.statusCode).toBe(400);
  });

  it('rejects starting a job that is already running', async () => {
    ctx.db
      .insert(jobRun)
      .values({
        job: 'sync',
        status: 'running',
        trigger: 'manual',
        startedAt: new Date().toISOString(),
      })
      .run();
    const app = await buildApp(ctx);
    expect((await app.inject({ method: 'POST', url: '/api/jobs/sync/run' })).statusCode).toBe(409);
  });
});

describe('scheduler retries', () => {
  it('retries a failed run after an hour instead of the full interval', async () => {
    addAllServices();
    server.use(
      http.get(`${f.PLEX_URL}/library/sections`, () => HttpResponse.json({}, { status: 503 })),
    );
    await ctx.scheduler.tick();
    const now = Date.now();
    expect(ctx.scheduler.isDue('sync', now + 30 * 60_000)).toBe(false);
    expect(ctx.scheduler.isDue('sync', now + 61 * 60_000)).toBe(true);
  });
});
