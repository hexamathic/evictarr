import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { JobName, type DisksResponse } from '@evictarr/shared';
import { buildApp, type App } from '../src/app.js';
import type { AppContext } from '../src/context.js';
import { diskSnapshot, jobRun } from '../src/db/schema.js';
import { clearDiskUsageCache } from '../src/disks/disk-usage.js';
import { recordDiskSnapshot } from '../src/disks/history.js';
import { server } from './msw/server.js';
import {
  allHandlers,
  radarr4kHandlers,
  radarrHandlers,
  requestLog,
  sonarrHandlers,
} from './msw/handlers.js';
import * as f from './msw/fixtures.js';
import { addFixtureServices, createTestContext } from './helpers.js';

const TB = 1000 ** 4;
const GB = 1000 ** 3;

let app: App;
let ctx: AppContext;
let services: Awaited<ReturnType<typeof addFixtureServices>>;
beforeEach(async () => {
  ctx = createTestContext();
  app = await buildApp(ctx);
  services = await addFixtureServices(ctx);
  server.use(...sonarrHandlers(), ...radarrHandlers(), ...radarr4kHandlers());
  requestLog.length = 0;
});

const getDisks = async () => {
  const res = await app.inject('/api/disks');
  expect(res.statusCode).toBe(200);
  return { body: res.body, json: res.json<DisksResponse>() };
};

describe('GET /api/disks', () => {
  it('groups readings into physical disks and places root folders by their own figures', async () => {
    const { json } = await getDisks();
    expect(json.errors).toEqual([]);
    expect(json.unplacedRootFolders).toEqual([]);
    const sonarr = { id: services.sonarr.id, name: 'Sonarr', type: 'sonarr' };
    const radarr = { id: services.radarr.id, name: 'Radarr', type: 'radarr' };
    const radarr4k = { id: services.radarr4k.id, name: 'Radarr 4K', type: 'radarr' };
    expect(json.disks).toEqual([
      expect.objectContaining({
        key: `disk:${12 * TB}`,
        name: '/data4k',
        isMedia: true,
        rootFolders: ['/data4k/movies'],
        services: [radarr4k],
      }),
      // Sonarr's /diskspace never mentions the shares: its root folders are placed by their
      // own free and total space.
      expect.objectContaining({
        key: `disk:${45 * TB}`,
        name: '/movies',
        paths: ['/movies'],
        totalBytes: 45 * TB,
        freeBytes: 2.59 * TB,
        isMedia: true,
        pinned: false,
        rootFolders: ['/movies', '/tv'],
        services: [sonarr, radarr],
      }),
      expect.objectContaining({
        key: `disk:${9.9 * TB}`,
        name: '/movies-flash',
        rootFolders: ['/movies-flash', '/tv-flash'],
        isMedia: true,
        services: [sonarr, radarr],
      }),
      // One system disk, however many paths it is seen at; /proc (no size) is dropped.
      expect.objectContaining({
        key: `disk:${915 * GB}`,
        name: '/',
        paths: ['/', '/config', '/downloads'],
        isMedia: false,
        rootFolders: [],
        services: [sonarr, radarr, radarr4k],
      }),
    ]);
  });

  it('marks pinned disks from the setting, at once despite the cache', async () => {
    await getDisks();
    const put = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { 'disks.pinned': [`disk:${915 * GB}`] },
    });
    expect(put.statusCode).toBe(200);
    const calls = requestLog.length;
    const { json } = await getDisks();
    expect(requestLog).toHaveLength(calls);
    expect(json.disks.filter((d) => d.pinned).map((d) => d.name)).toEqual(['/']);
  });

  it('saving another setting keeps the pins', async () => {
    const pinned = [`disk:${915 * GB}`];
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { 'disks.pinned': pinned } });
    await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { 'sync.intervalHours': 12 },
    });
    const settings = (await app.inject('/api/settings')).json();
    expect(settings['disks.pinned']).toEqual(pinned);
  });

  it.each([[Array.from({ length: 51 }, (_, i) => `disk:${i}`)], [['']], ['disk:1']])(
    'rejects invalid pins %#',
    async (pins) => {
      const res = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        payload: { 'disks.pinned': pins },
      });
      expect(res.statusCode).toBe(400);
    },
  );

  it('reports root folders no disk matches', async () => {
    server.use(
      http.get(`${f.RADARR4K_URL}/api/v3/rootfolder`, () =>
        HttpResponse.json([{ id: 1, path: '/gone', accessible: false, freeSpace: null }]),
      ),
    );
    const { json } = await getDisks();
    expect(json.unplacedRootFolders).toEqual([
      {
        path: '/gone',
        service: { id: services.radarr4k.id, name: 'Radarr 4K', type: 'radarr' },
        freeBytes: null,
      },
    ]);
    expect(json.disks.find((d) => d.name === '/data4k')?.isMedia).toBe(false);
  });

  it('only reads (GET /diskspace and /rootfolder)', async () => {
    await getDisks();
    const calls = requestLog.map((r) => `${r.method} ${new URL(r.url).pathname}`);
    expect(new Set(calls)).toEqual(new Set(['GET /api/v3/diskspace', 'GET /api/v3/rootfolder']));
  });

  it('never returns keys or service URLs', async () => {
    const { body } = await getDisks();
    for (const secret of [f.SONARR_KEY, f.RADARR_KEY, f.RADARR4K_KEY]) {
      expect(body).not.toContain(secret);
    }
    for (const url of [f.SONARR_URL, f.RADARR_URL, f.RADARR4K_URL]) {
      expect(body).not.toContain(new URL(url).host);
    }
  });

  it('shows the other disks when one instance fails', async () => {
    server.use(
      http.get(`${f.RADARR4K_URL}/api/v3/diskspace`, () =>
        HttpResponse.json({ message: 'boom' }, { status: 500 }),
      ),
    );
    const { json, body } = await getDisks();
    expect(json.errors).toEqual([
      expect.objectContaining({ serviceId: services.radarr4k.id, serviceName: 'Radarr 4K' }),
    ]);
    expect(json.disks.map((d) => d.name)).toContain('/movies');
    expect(json.disks.map((d) => d.name)).not.toContain('/data4k');
    expect(body).not.toContain(f.RADARR4K_KEY);
  });

  it('rejects a response of the wrong shape as an error for that instance', async () => {
    server.use(
      http.get(`${f.SONARR_URL}/api/v3/rootfolder`, () => HttpResponse.json({ nope: true })),
    );
    const { json } = await getDisks();
    expect(json.errors.map((e) => e.serviceName)).toEqual(['Sonarr']);
  });

  it('skips disabled instances and answers with nothing when there are none', async () => {
    for (const s of [services.sonarr, services.radarr, services.radarr4k]) {
      await app.inject({
        method: 'PUT',
        url: `/api/services/${s.id}`,
        payload: { name: s.name, url: s.url, enabled: false },
      });
    }
    const { json } = await getDisks();
    expect(json).toMatchObject({ disks: [], errors: [] });
    expect(requestLog).toHaveLength(0);
  });

  it('caches for a minute, and forgets the answer when a service changes', async () => {
    await getDisks();
    const first = requestLog.length;
    await getDisks();
    expect(requestLog).toHaveLength(first);

    await app.inject({
      method: 'PUT',
      url: `/api/services/${services.radarr4k.id}`,
      payload: { name: 'Radarr 4K', url: f.RADARR4K_URL, enabled: false },
    });
    const { json } = await getDisks();
    expect(requestLog.length).toBeGreaterThan(first);
    expect(json.disks.map((d) => d.name)).not.toContain('/data4k');
  });

  it('forgets the answer when a service is deleted', async () => {
    await getDisks();
    await app.inject({ method: 'DELETE', url: `/api/services/${services.radarr4k.id}` });
    const { json } = await getDisks();
    expect(json.disks.map((d) => d.name)).not.toContain('/data4k');
  });
});

describe('disk snapshots', () => {
  const at = (iso: string) => new Date(iso);
  const rows = () => ctx.db.select().from(diskSnapshot).all();

  it('records media disks only, and writes no job_run', async () => {
    const result = await recordDiskSnapshot(ctx.db, at('2027-01-01T10:00:00Z'));
    expect(result).toEqual({ recorded: 3, pruned: 0 });
    expect(rows().map((r) => r.path)).toEqual(['/data4k', '/movies', '/movies-flash']);
    expect(rows()[1]).toMatchObject({
      diskKey: `disk:${45 * TB}`,
      totalBytes: 45 * TB,
      freeBytes: 2.59 * TB,
      takenAt: '2027-01-01T10:00:00.000Z',
    });
    expect(ctx.db.select().from(jobRun).all()).toEqual([]);
  });

  it('skips a snapshot within 55 minutes of the last one', async () => {
    await recordDiskSnapshot(ctx.db, at('2027-01-01T10:00:00Z'));
    expect(await recordDiskSnapshot(ctx.db, at('2027-01-01T10:54:00Z'))).toEqual({
      skipped: 'recent',
    });
    expect(await recordDiskSnapshot(ctx.db, at('2027-01-01T10:55:00Z'))).toMatchObject({
      recorded: 3,
    });
    expect(rows()).toHaveLength(6);
  });

  it('records pinned disks too', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { 'disks.pinned': [`disk:${915 * GB}`] },
    });
    expect(await recordDiskSnapshot(ctx.db, at('2027-01-01T10:00:00Z'))).toMatchObject({
      recorded: 4,
    });
    expect(rows().map((r) => r.path)).toContain('/');
  });

  it('records nothing without media or pinned disks', async () => {
    server.use(
      http.get(`${f.SONARR_URL}/api/v3/rootfolder`, () => HttpResponse.json([])),
      http.get(`${f.RADARR_URL}/api/v3/rootfolder`, () => HttpResponse.json([])),
      http.get(`${f.RADARR4K_URL}/api/v3/rootfolder`, () => HttpResponse.json([])),
    );
    expect(await recordDiskSnapshot(ctx.db)).toEqual({ skipped: 'no-disks' });
    expect(rows()).toEqual([]);
  });

  it('thins rows older than 30 days after recording', async () => {
    const old = ['2026-11-01T01:00:00.000Z', '2026-11-01T02:00:00.000Z'];
    ctx.db
      .insert(diskSnapshot)
      .values(
        old.map((takenAt) => ({
          takenAt,
          diskKey: 'x|1',
          path: '/x',
          totalBytes: 1,
          freeBytes: 1,
        })),
      )
      .run();
    expect(await recordDiskSnapshot(ctx.db, at('2027-01-01T10:00:00Z'))).toEqual({
      recorded: 3,
      pruned: 1,
    });
    expect(
      rows()
        .filter((r) => r.diskKey === 'x|1')
        .map((r) => r.takenAt),
    ).toEqual([old[1]]);
  });

  it('a scheduler tick has recorded the snapshot when it resolves, without a job_run row', async () => {
    // The sync the tick starts needs Plex and Tautulli too.
    server.use(...allHandlers());
    clearDiskUsageCache(ctx.db);
    await ctx.scheduler.tick();
    expect(rows().map((r) => r.path)).toEqual(['/data4k', '/movies', '/movies-flash']);
    // Only the real jobs (the sync and what follows it) wrote job_run rows.
    const jobs = ctx.db
      .select()
      .from(jobRun)
      .all()
      .map((r) => r.job);
    expect(jobs.every((j) => (JobName.options as string[]).includes(j))).toBe(true);
  });

  it('a failing snapshot from the scheduler is swallowed', async () => {
    ctx.db.$client.exec('DROP TABLE disk_snapshot');
    await expect(ctx.scheduler.snapshotDisks()).resolves.toBeUndefined();
  });
});

describe('GET /api/disks/history', () => {
  it('returns recorded media disks, oldest point first', async () => {
    const now = Date.now();
    await recordDiskSnapshot(ctx.db, new Date(now - 2 * 3600_000));
    await recordDiskSnapshot(ctx.db, new Date(now - 3600_000));
    const res = await app.inject('/api/disks/history');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.map((d: { name: string }) => d.name)).toEqual([
      '/data4k',
      '/movies',
      '/movies-flash',
    ]);
    expect(body[0].points).toHaveLength(2);
    expect(Date.parse(body[0].points[0].at)).toBeLessThan(Date.parse(body[0].points[1].at));
  });

  it('only returns the requested days', async () => {
    const now = Date.now();
    await recordDiskSnapshot(ctx.db, new Date(now - 3 * 86_400_000));
    await recordDiskSnapshot(ctx.db, new Date(now - 3600_000));
    const res = await app.inject('/api/disks/history?days=2');
    expect(res.json()[0].points).toHaveLength(1);
  });

  it.each(['0', '731', '1.5', 'abc'])('rejects days=%s', async (days) => {
    const res = await app.inject(`/api/disks/history?days=${days}`);
    expect(res.statusCode).toBe(400);
  });
});
