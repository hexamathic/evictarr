import { beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import type { AppContext } from '../src/context.js';
import { actionLog, jobRun, mediaItem, service } from '../src/db/schema.js';
import { createService } from '../src/services/service-repo.js';
import { cacheNeedsResync, runSync, tautulliGaps, upsertMedia } from '../src/sync/sync-job.js';
import {
  JobAlreadyRunningError,
  failInterruptedRuns,
  isJobRunning,
  runJob,
} from '../src/jobs/runner.js';
import type { MediaRecord } from '../src/sync/match.js';
import { server } from './msw/server.js';
import {
  allHandlers,
  plexHandlers,
  radarrHandlers,
  requestLog,
  seerrHandlers,
  tautulliHandlers,
} from './msw/handlers.js';
import * as f from './msw/fixtures.js';
import { addFixtureSeerr, createTestContext } from './helpers.js';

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

describe('tautulliGaps', () => {
  const sec = (sectionId: string, sectionType: string, keys: string[]) => ({
    sectionId,
    sectionTitle: sectionId,
    sectionType,
    items: keys.map((ratingKey) => ({ ratingKey, title: ratingKey })),
  });
  it.each([
    ['row present', [sec('1', 'movie', ['a'])], ['a'], [1], []],
    [
      'row missing',
      [sec('1', 'movie', ['a', 'b'])],
      ['a'],
      [1],
      [{ ratingKey: 'b', type: 'movie' }],
    ],
    ['show', [sec('2', 'show', ['s'])], [], [2], [{ ratingKey: 's', type: 'series' }]],
    ['library Tautulli does not track', [sec('3', 'movie', ['x'])], [], [1], []],
    ['not a movie or show library', [sec('1', 'artist', ['m'])], [], [1], []],
  ] as const)('%s', (_name, plex, keys, libs, expected) => {
    const gaps = tautulliGaps(plex as never, {
      rows: keys.map((rating_key) => ({ rating_key })),
      libraries: libs.map((sectionId) => ({ sectionId, name: '', count: 0 })),
    });
    expect(gaps).toEqual(expected);
  });
});

describe('runSync', () => {
  it('builds the media cache from all services', async () => {
    const { radarr } = addAllServices();
    const stats = await runSync(ctx.db);
    expect(stats).toMatchObject({
      plexItems: 6,
      arrItems: 10,
      // 4 media info rows + 2 Plex items without one (104, 202), read from history.
      tautulliRows: 6,
      matched: 3,
      unmatched: 2,
      ambiguous: 1,
      arrOnly: 3,
      removed: 0,
      warnings: [
        'Tautulli "Tautulli" had no library entry for 2 Plex item(s); their plays were read from its history instead',
      ],
    });
    const inception = active().find((r) => r.plexRatingKey === '101');
    expect(inception).toMatchObject({
      arrServiceId: radarr.id,
      arrId: 1,
      tautulliPlayCount: 3,
      matchStatus: 'matched',
    });
  });

  it("stores Plex's machine identifier for links", async () => {
    addAllServices();
    await runSync(ctx.db);
    const plex = ctx.db.select().from(service).where(eq(service.type, 'plex')).get();
    expect(plex?.settings).toEqual({
      machineIdentifier: f.plexServerRoot.MediaContainer.machineIdentifier,
    });
  });

  it("still syncs when Plex's server identity cannot be read", async () => {
    addAllServices();
    server.use(http.get(`${f.PLEX_URL}/`, () => new HttpResponse(null, { status: 500 })));
    const stats = await runSync(ctx.db);
    expect(stats).toMatchObject({ plexItems: 6, matched: 3 });
    expect(stats.warnings).toContain(
      'Plex "Plex": could not read its server identity, so links into Plex may be missing',
    );
    const plex = ctx.db.select().from(service).where(eq(service.type, 'plex')).get();
    expect(plex?.settings).toBeNull();
  });

  it('asks Tautulli to rebuild its stale library cache', async () => {
    // Tautulli's cached media info has no row for Breaking Bad (Plex re-keyed or added it after
    // the cache was built): only a refresh returns it. It used to look never watched.
    const stale = { ...f.tautulliMediaInfo, '2': [] };
    server.use(
      http.get(`${f.TAUTULLI_URL}/api/v2`, ({ request }) => {
        const params = new URL(request.url).searchParams;
        if (params.get('cmd') !== 'get_library_media_info' || params.get('refresh') === 'true')
          return undefined;
        requestLog.push(request.clone());
        const rows = stale[(params.get('section_id') ?? '') as keyof typeof stale] ?? [];
        return HttpResponse.json({
          response: {
            result: 'success',
            message: null,
            data: { recordsTotal: rows.length, recordsFiltered: rows.length, data: rows },
          },
        });
      }),
    );
    addAllServices();
    await runSync(ctx.db);
    const bb = active().find((r) => r.plexRatingKey === '201')!;
    expect(bb).toMatchObject({ tautulliPlayCount: 41 });
    expect(bb.tautulliLastPlayed).toBe('2023-08-01T20:00:00.000Z');
    const mediaInfo = requestLog
      .map((r) => new URL(r.url).searchParams)
      .filter((q) => q.get('cmd') === 'get_library_media_info');
    expect(mediaInfo.map((q) => q.get('refresh'))).toEqual(['true', 'true']);
  });

  it('reads plays from history for a Plex item Tautulli has no row for', async () => {
    // Even after a refresh (e.g. Plex added it between the two fetches).
    server.use(
      ...tautulliHandlers(f.TAUTULLI_URL, f.TAUTULLI_KEY, { ...f.tautulliMediaInfo, '2': [] }),
    );
    addAllServices();
    await runSync(ctx.db);
    const bb = active().find((r) => r.plexRatingKey === '201')!;
    expect(bb).toMatchObject({ tautulliPlayCount: 1 });
    expect(bb.tautulliLastPlayed).toBe('2023-08-01T20:00:00.000Z');
    const lookup = requestLog
      .map((r) => new URL(r.url).searchParams)
      .find((q) => q.get('cmd') === 'get_history' && q.get('grandparent_rating_key') === '201');
    expect(lookup).toBeDefined();
  });

  it('aborts the sync when a history lookup for a gap fails', async () => {
    addAllServices();
    await runSync(ctx.db);
    const before = active().find((r) => r.plexRatingKey === '201')!;
    server.use(
      http.get(`${f.TAUTULLI_URL}/api/v2`, ({ request }) => {
        const params = new URL(request.url).searchParams;
        if (params.get('cmd') === 'get_library_media_info' && params.get('section_id') === '2')
          return HttpResponse.json({
            response: {
              result: 'success',
              message: null,
              data: { recordsTotal: 0, recordsFiltered: 0, data: [] },
            },
          });
        if (params.get('cmd') === 'get_history') return HttpResponse.error();
        return undefined;
      }),
    );
    const err = await runSync(ctx.db, { force: true }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(
      /^Sync aborted, the cache was not changed: Could not reach Tautulli/,
    );
    expect((err as Error).message).not.toContain(f.TAUTULLI_KEY);
    expect(active().find((r) => r.plexRatingKey === '201')).toEqual(before);
  });

  it('refuses a shrunk Tautulli library before looking up its items one by one', async () => {
    addAllServices();
    expect((await ctx.scheduler.trigger('sync', 'manual')).status).toBe('success');
    requestLog.length = 0;
    // Tautulli's refresh came back empty for the TV library (Plex was briefly unreachable).
    server.use(
      ...tautulliHandlers(f.TAUTULLI_URL, f.TAUTULLI_KEY, { ...f.tautulliMediaInfo, '2': [] }),
    );
    const stopped = await ctx.scheduler.trigger('sync', 'manual');
    expect(stopped.status).toBe('failed');
    expect(stopped.error).toMatch(/^Sync stopped: Tautulli library "TV Shows" returned 0 items/);
    const lookups = requestLog.filter(
      (r) => new URL(r.url).searchParams.get('cmd') === 'get_history',
    );
    expect(lookups).toEqual([]);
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

  it('stops when one Plex library comes back empty, even if the total looks fine', async () => {
    addAllServices();
    const first = await ctx.scheduler.trigger('sync', 'manual');
    expect(first.status).toBe('success');
    const before = active().length;

    // Plex lost access to the TV library only: the shows would look removed and unwatched.
    server.use(...plexHandlers(f.PLEX_URL, f.PLEX_TOKEN, { '1': f.plexMovies, '2': [] }));
    const stopped = await ctx.scheduler.trigger('sync', 'manual');
    expect(stopped.status).toBe('failed');
    expect(stopped.error).toMatch(
      /^Sync stopped: Plex library "TV Shows" returned 0 items, 2 last time/,
    );
    expect(stopped.error).toMatch(/Tautulli library "TV Shows"|TV Shows/);
    expect(active()).toHaveLength(before);

    const forced = await ctx.scheduler.trigger('sync', 'manual', { force: true });
    expect(forced.status).toBe('success');
    expect(
      active()
        .filter((r) => r.type === 'series')
        .every((r) => r.plexRatingKey === null),
    ).toBe(true);
  });

  it('stores Seerr requests in facts.seerr, and only while Seerr is configured', async () => {
    addAllServices();
    await runSync(ctx.db);
    expect(active().every((r) => r.facts.seerr === undefined)).toBe(true);

    const seerr = await addFixtureSeerr(ctx);
    const stats = await runSync(ctx.db);
    expect(stats.sources[`seerr:${seerr.id}`]).toEqual({
      label: 'Seerr requested titles',
      // Media entries, not requests: Inception and Breaking Bad have two requests each.
      count: 5,
    });
    const bb = active().find((r) => r.title === 'Breaking Bad')!;
    expect(bb.facts.seerr).toMatchObject({
      mediaId: 11,
      requests: [{ user: 'carol' }, { user: 'Alice' }],
    });
    expect(active().find((r) => r.title === 'Unknown Show')!.facts.seerr).toEqual({
      mediaId: null,
      tmdbId: null,
      requests: [],
    });
    // Only GETs, and never the settings endpoints (they hold the Sonarr/Radarr keys).
    const seerrCalls = requestLog.filter((r) => r.url.startsWith(f.SEERR_URL));
    expect(seerrCalls.length).toBeGreaterThan(0);
    expect(seerrCalls.every((r) => r.method === 'GET' && !r.url.includes('/settings'))).toBe(true);
  });

  it('aborts without touching the cache when Seerr fails (items would look never requested)', async () => {
    addAllServices();
    await addFixtureSeerr(ctx);
    await runSync(ctx.db);
    const before = JSON.stringify(active());
    server.use(
      http.get(`${f.SEERR_URL}/api/v1/request`, () => HttpResponse.json({}, { status: 500 })),
    );
    await expect(runSync(ctx.db)).rejects.toThrow(
      /Sync aborted, the cache was not changed: Seerr returned HTTP 500/,
    );
    expect(JSON.stringify(active())).toBe(before);
  });

  it('stops when Seerr suddenly returns no requests, unless Seerr was disabled', async () => {
    addAllServices();
    const seerr = await addFixtureSeerr(ctx);
    expect((await ctx.scheduler.trigger('sync', 'manual')).status).toBe('success');
    server.use(...seerrHandlers(f.SEERR_URL, f.SEERR_KEY, []));
    const stopped = await ctx.scheduler.trigger('sync', 'manual');
    expect(stopped.status).toBe('failed');
    expect(stopped.error).toMatch(
      /^Sync stopped: Seerr requested titles returned 0 items, 5 last time/,
    );

    ctx.db.update(service).set({ enabled: false }).where(eq(service.id, seerr.id)).run();
    const run = await ctx.scheduler.trigger('sync', 'manual');
    expect(run.status, run.error ?? '').toBe('success');
    expect(active().every((r) => r.facts.seerr === undefined)).toBe(true);
  });

  it("does not count the user's own deletes as a shrinking source", async () => {
    const { radarr4k } = addAllServices();
    await ctx.scheduler.trigger('sync', 'manual');
    // Both Radarr 4K movies were deleted through Evictarr (logged), and are gone from Radarr 4K.
    for (const m of f.radarr4kMovies) {
      ctx.db
        .insert(actionLog)
        .values({
          action: 'delete',
          actor: 'test',
          title: m.title,
          arrServiceId: radarr4k.id,
          arrId: m.id,
          dryRun: false,
          success: true,
        })
        .run();
    }
    server.use(...radarrHandlers(f.RADARR4K_URL, f.RADARR4K_KEY, []));
    const run = await ctx.scheduler.trigger('sync', 'manual');
    expect(run.status, run.error ?? '').toBe('success');
  });

  it('accepts force through the API', async () => {
    addAllServices();
    await ctx.scheduler.trigger('sync', 'manual');
    server.use(...plexHandlers(f.PLEX_URL, f.PLEX_TOKEN, { '1': f.plexMovies, '2': [] }));
    const app = await buildApp(ctx);
    const res = await app.inject({
      method: 'POST',
      url: '/api/jobs/sync/run',
      payload: { force: true },
    });
    expect(res.statusCode).toBe(202);
    await vi.waitFor(() => expect(ctx.scheduler.info()[0]!.running).toBe(false));
    expect(ctx.scheduler.info()[0]!.lastRun).toMatchObject({ status: 'success' });
    const bad = await app.inject({
      method: 'POST',
      url: '/api/jobs/sync/run',
      payload: { force: true, extra: 1 },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('notices a cache from before arr ids were stored, until the next sync', async () => {
    addAllServices();
    expect(cacheNeedsResync(ctx.db)).toBe(false); // empty cache
    await runSync(ctx.db);
    expect(cacheNeedsResync(ctx.db)).toBe(false);
    const tenet = active().find((r) => r.title === 'Tenet')!;
    const { arrIds: _ids, ...facts } = tenet.facts;
    ctx.db.update(mediaItem).set({ facts }).where(eq(mediaItem.id, tenet.id)).run();
    expect(cacheNeedsResync(ctx.db)).toBe(true);
    await runSync(ctx.db);
    expect(cacheNeedsResync(ctx.db)).toBe(false);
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

  it('a deferred step that throws synchronously becomes a warning, and later steps still run', async () => {
    let laterRan = false;
    const run = await runJob(ctx.db, 'sync', 'manual', async (_beat, defer) => {
      // Not async: it throws before returning a promise.
      defer((() => {
        throw new Error('sync boom');
      }) as () => Promise<string[]>);
      defer(async () => {
        laterRan = true;
        return ['later warning'];
      });
      return { ok: 1 };
    });
    expect(run).toMatchObject({
      status: 'success',
      stats: { ok: 1, warnings: ['Follow-up step failed: sync boom', 'later warning'] },
    });
    expect(laterRan).toBe(true);
  });

  it('a run with recent progress keeps blocking; one without progress for 30 minutes does not', () => {
    const hourAgo = new Date(Date.now() - 3600_000).toISOString();
    const row = ctx.db
      .insert(jobRun)
      .values({
        job: 'sync',
        status: 'running',
        trigger: 'manual',
        startedAt: hourAgo,
        heartbeatAt: new Date(Date.now() - 60_000).toISOString(),
      })
      .returning()
      .get();
    // Started an hour ago but beat a minute ago: alive, however long the sync takes.
    expect(isJobRunning(ctx.db, 'sync')).toBe(true);
    expect(isJobRunning(ctx.db, 'sync', Date.now() + 28 * 60_000)).toBe(true);
    expect(isJobRunning(ctx.db, 'sync', Date.now() + 30 * 60_000)).toBe(false);
    // Rows from before heartbeats fall back to the start time.
    ctx.db.update(jobRun).set({ heartbeatAt: null }).where(eq(jobRun.id, row.id)).run();
    expect(isJobRunning(ctx.db, 'sync')).toBe(false);
  });

  it('jobs beat while they make progress', async () => {
    addAllServices();
    await ctx.scheduler.trigger('sync', 'manual');
    const run = ctx.db
      .select()
      .from(jobRun)
      .all()
      .find((r) => r.job === 'sync')!;
    expect(run.heartbeatAt).not.toBeNull();
    expect(run.heartbeatAt! >= run.startedAt).toBe(true);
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
      links: [
        { service: 'radarr', label: 'Radarr', url: `${f.RADARR_URL}/movie/27205` },
        {
          service: 'plex',
          label: 'Plex',
          url: 'https://app.plex.tv/desktop#!/server/abc123machine/details?key=%2Flibrary%2Fmetadata%2F101',
        },
        {
          service: 'tautulli',
          label: 'Tautulli',
          url: `${f.TAUTULLI_URL}/info?rating_key=101&source=history`,
        },
      ],
    });
    expect(JSON.stringify(media)).not.toMatch(
      new RegExp([f.PLEX_TOKEN, f.TAUTULLI_KEY, f.RADARR_KEY, f.SONARR_KEY].join('|')),
    );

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
