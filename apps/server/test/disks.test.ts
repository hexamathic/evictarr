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
  it('merges disks across instances and puts media disks first', async () => {
    const { json } = await getDisks();
    expect(json.errors).toEqual([]);
    const media = json.disks.filter((d) => d.isMedia);
    expect(media).toEqual([
      expect.objectContaining({
        path: '/data',
        label: 'tank',
        totalBytes: 8 * TB,
        // The lower of Sonarr's and Radarr's readings.
        freeBytes: 2.35 * TB,
        rootFolders: ['/data/movies', '/data/tv'],
        services: [
          { id: services.sonarr.id, name: 'Sonarr', type: 'sonarr' },
          { id: services.radarr.id, name: 'Radarr', type: 'radarr' },
        ],
      }),
      expect.objectContaining({
        path: '/data4k',
        rootFolders: ['/data4k/movies'],
        services: [{ id: services.radarr4k.id, name: 'Radarr 4K', type: 'radarr' }],
      }),
    ]);
    expect(json.disks.slice(0, 2).every((d) => d.isMedia)).toBe(true);
    // Junk mounts are shown as other mounts; zero-size ones are dropped.
    expect(json.disks.filter((d) => !d.isMedia).map((d) => d.path)).toEqual([
      '/',
      '/config',
      '/etc/hosts',
    ]);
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
    expect(json.disks.map((d) => d.path)).toContain('/data');
    expect(json.disks.map((d) => d.path)).not.toContain('/data4k');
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
    expect(json.disks.map((d) => d.path)).not.toContain('/data4k');
  });

  it('forgets the answer when a service is deleted', async () => {
    await getDisks();
    await app.inject({ method: 'DELETE', url: `/api/services/${services.radarr4k.id}` });
    const { json } = await getDisks();
    expect(json.disks.map((d) => d.path)).not.toContain('/data4k');
  });
});

describe('disk snapshots', () => {
  const at = (iso: string) => new Date(iso);
  const rows = () => ctx.db.select().from(diskSnapshot).all();

  it('records media disks only, and writes no job_run', async () => {
    const result = await recordDiskSnapshot(ctx.db, at('2027-01-01T10:00:00Z'));
    expect(result).toEqual({ recorded: 2, pruned: 0 });
    expect(rows().map((r) => r.path)).toEqual(['/data', '/data4k']);
    expect(rows()[0]).toMatchObject({
      diskKey: `/data|${8 * TB}`,
      totalBytes: 8 * TB,
      freeBytes: 2.35 * TB,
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
      recorded: 2,
    });
    expect(rows()).toHaveLength(4);
  });

  it('records nothing without media disks', async () => {
    server.use(
      http.get(`${f.SONARR_URL}/api/v3/rootfolder`, () => HttpResponse.json([])),
      http.get(`${f.RADARR_URL}/api/v3/rootfolder`, () => HttpResponse.json([])),
      http.get(`${f.RADARR4K_URL}/api/v3/rootfolder`, () => HttpResponse.json([])),
    );
    expect(await recordDiskSnapshot(ctx.db)).toEqual({ skipped: 'no-media-disks' });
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
      recorded: 2,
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
    expect(rows().map((r) => r.path)).toEqual(['/data', '/data4k']);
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
    expect(body.map((d: { path: string }) => d.path)).toEqual(['/data', '/data4k']);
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
