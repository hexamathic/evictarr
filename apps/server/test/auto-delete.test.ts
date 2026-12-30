import { beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { and, eq, inArray } from 'drizzle-orm';
import { buildApp, type App } from '../src/app.js';
import type { AppContext } from '../src/context.js';
import {
  actionLog,
  exclusion,
  jobRun,
  list,
  listItem,
  mediaItem,
  service,
  setting,
} from '../src/db/schema.js';
import { runSync } from '../src/sync/sync-job.js';
import { setSettings } from '../src/settings.js';
import {
  AUTO_DELETE_ACTOR,
  autoDeletePause,
  runAutoDelete,
  usedBudget,
} from '../src/jobs/auto-delete.js';
import { mediaLock } from '../src/jobs/media-lock.js';
import { isJobRunning, STALE_AFTER_MS } from '../src/jobs/runner.js';
import { server } from './msw/server.js';
import { allHandlers, requestLog } from './msw/handlers.js';
import * as f from './msw/fixtures.js';
import { addFixtureSeerr, addFixtureServices, createTestContext } from './helpers.js';

let ctx: AppContext;
let app: App;
let services: Awaited<ReturnType<typeof addFixtureServices>>;

const DAY = 86_400_000;
const GB = 1024 ** 3;
const bigMovies = {
  kind: 'group',
  combinator: 'and',
  children: [{ kind: 'condition', field: 'arr.sizeOnDisk', op: 'gt', value: 10 * GB }],
};
const neverWatched = {
  kind: 'group',
  combinator: 'and',
  children: [{ kind: 'condition', field: 'watch.lastWatched', op: 'isEmpty' }],
};

async function createList(over: Record<string, unknown> = {}) {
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
}

/** Make every active item of a list overdue (joined 10 days ago, due an hour ago). */
function makeDue(listId: number) {
  ctx.db
    .update(listItem)
    .set({
      addedAt: new Date(Date.now() - 10 * DAY).toISOString(),
      deleteAt: new Date(Date.now() - 3600_000).toISOString(),
    })
    .where(and(eq(listItem.listId, listId), eq(listItem.status, 'active')))
    .run();
}

const media = (title: string, arrServiceId?: number) =>
  ctx.db
    .select()
    .from(mediaItem)
    .all()
    .find(
      (m) => m.title === title && (arrServiceId === undefined || m.arrServiceId === arrServiceId),
    )!;

const logs = () => ctx.db.select().from(actionLog).all();
const jobLogs = () => logs().filter((l) => l.actor === AUTO_DELETE_ACTOR);
const deleteRequests = () => requestLog.filter((r) => r.method === 'DELETE');
const live = () => setSettings(ctx.db, { 'deletion.dryRun': false });
const statusOf = (listId: number, mediaItemId: number) =>
  ctx.db
    .select()
    .from(listItem)
    .where(and(eq(listItem.listId, listId), eq(listItem.mediaItemId, mediaItemId)))
    .get()?.status;

/** Run a normal sync as a job, so the pause check sees a successful run in job_run. */
const syncJob = (force = false) => ctx.scheduler.trigger('sync', 'manual', { force });

beforeEach(async () => {
  ctx = createTestContext();
  server.use(...allHandlers());
  services = await addFixtureServices(ctx);
  app = await buildApp(ctx);
  await syncJob();
  requestLog.length = 0;
});

describe('auto-delete in dry run (the default)', () => {
  it('only logs what it would delete, sends no DELETE, and reports each item once', async () => {
    const list = await createList();
    makeDue(list.id);
    const stats = await runAutoDelete(ctx.db);
    expect(stats).toMatchObject({ dryRun: true, paused: null, wouldDelete: 3, deleted: 0 });
    expect(deleteRequests()).toHaveLength(0);
    // Only reads (fresh re-check, identity is not needed in dry run).
    expect(requestLog.every((r) => r.method === 'GET')).toBe(true);
    const dry = jobLogs().filter((l) => l.action === 'dry_run_delete' && l.success);
    expect(dry.map((l) => l.title).sort()).toEqual([
      'Inception (2010)',
      'Inception (2010)',
      'Tenet (2020)',
    ]);
    expect(dry.every((l) => l.listId === list.id && l.dryRun)).toBe(true);
    // Dune is ambiguous: never attempted, only reported in the job's warnings.
    expect(jobLogs().some((l) => l.title.startsWith('Dune'))).toBe(false);
    expect(stats.warnings).toContain(
      '"Dune" is not matched to exactly one Sonarr/Radarr item, so it is not deleted automatically',
    );
    expect(statusOf(list.id, media('Tenet').id)).toBe('active');

    const before = logs().length;
    const again = await runAutoDelete(ctx.db);
    expect(again).toMatchObject({ wouldDelete: 0, alreadyReported: 3, skipped: 0 });
    expect(logs()).toHaveLength(before);
  });

  it('reports and charges an item due on several lists once, as a real run would delete it once', async () => {
    const tenetOnly = {
      kind: 'group',
      combinator: 'and',
      children: [{ kind: 'condition', field: 'media.title', op: 'eq', value: 'Tenet' }],
    };
    const a = await createList({ name: 'A', rules: tenetOnly });
    const b = await createList({ name: 'B', rules: tenetOnly });
    makeDue(a.id);
    makeDue(b.id);
    const dryRows = () => jobLogs().filter((l) => l.action === 'dry_run_delete' && l.success);
    expect(await runAutoDelete(ctx.db)).toMatchObject({ wouldDelete: 1 });
    expect(dryRows()).toHaveLength(1);
    const again = await runAutoDelete(ctx.db);
    expect(again).toMatchObject({ wouldDelete: 0, alreadyReported: 1 });
    expect(again.items).toEqual([]);
    expect(dryRows()).toHaveLength(1);
    expect(usedBudget(ctx.db, true, Date.now())).toEqual({ items: 1, bytes: 15_000_000_000 });
  });

  it('re-checks watch history with Tautulli and Plex for each item in Plex', async () => {
    const list = await createList();
    makeDue(list.id);
    await runAutoDelete(ctx.db);
    const paths = requestLog.map((r) => {
      const u = new URL(r.url);
      return u.searchParams.get('cmd') ?? u.pathname;
    });
    expect(paths).toContain('/library/metadata/101');
    expect(paths).toContain('get_history');
  });
});

describe('auto-delete for real', () => {
  beforeEach(live);

  it('deletes due items through Sonarr/Radarr with the list id, after an attempt row', async () => {
    const list = await createList({
      actionConfig: { autoDelete: true, deleteAfterDays: 7, addImportExclusion: true },
    });
    makeDue(list.id);
    const stats = await runAutoDelete(ctx.db);
    expect(stats).toMatchObject({ dryRun: false, deleted: 3, skipped: 0 });
    const urls = deleteRequests().map((r) => new URL(r.url));
    expect(urls.map((u) => u.origin + u.pathname).sort()).toEqual([
      `${f.RADARR_URL}/api/v3/movie/1`,
      `${f.RADARR_URL}/api/v3/movie/3`,
      `${f.RADARR4K_URL}/api/v3/movie/7`,
    ]);
    for (const u of urls) {
      expect(u.searchParams.get('deleteFiles')).toBe('true');
      expect(u.searchParams.get('addImportExclusion')).toBe('true');
    }
    const attempts = jobLogs().filter((l) => l.action === 'delete_attempt');
    const done = jobLogs().filter((l) => l.action === 'delete' && l.success);
    expect(attempts).toHaveLength(3);
    expect(done.map((d) => d.details?.attemptId).sort()).toEqual(attempts.map((a) => a.id).sort());
    expect(done.every((d) => d.listId === list.id)).toBe(true);
    expect(statusOf(list.id, media('Tenet').id)).toBe('deleted');
  });

  it('does nothing before the deletion date, or within 7 days of joining', async () => {
    const list = await createList();
    expect(await runAutoDelete(ctx.db)).toMatchObject({ due: 0, deleted: 0 });
    // Overdue but joined yesterday (e.g. a date edited in the database): still not deleted.
    ctx.db
      .update(listItem)
      .set({
        addedAt: new Date(Date.now() - DAY).toISOString(),
        deleteAt: new Date(Date.now() - 3600_000).toISOString(),
      })
      .run();
    expect(await runAutoDelete(ctx.db)).toMatchObject({ due: 0, deleted: 0 });
    expect(deleteRequests()).toHaveLength(0);
    expect(list.id).toBeGreaterThan(0);
  });

  it('ignores lists without auto-delete, and disabled lists', async () => {
    const manual = await createList({ actionConfig: { autoDelete: false, deleteAfterDays: 7 } });
    const disabled = await createList({ enabled: false });
    makeDue(manual.id);
    makeDue(disabled.id);
    expect(await runAutoDelete(ctx.db)).toMatchObject({ lists: 0, deleted: 0 });
    expect(deleteRequests()).toHaveLength(0);
  });
});

describe('auto-delete caps', () => {
  beforeEach(live);

  it('stops at the item cap; the rest waits for the budget of the next 24 hours', async () => {
    setSettings(ctx.db, { 'deletion.maxItemsPerRun': 1 });
    const list = await createList();
    makeDue(list.id);
    // Three deletable items are due (Dune is ambiguous and never counts).
    expect(await runAutoDelete(ctx.db)).toMatchObject({ deleted: 1, waiting: 2 });
    expect(await runAutoDelete(ctx.db)).toMatchObject({
      deleted: 0,
      waiting: 2,
      budget: { items: 0 },
    });
    expect(deleteRequests()).toHaveLength(1);
    // A day later the budget is back, and the next one goes.
    expect(await runAutoDelete(ctx.db, Date.now() + DAY + 60_000)).toMatchObject({
      deleted: 1,
      waiting: 1,
      budget: { items: 1 },
    });
    expect(deleteRequests()).toHaveLength(2);
  });

  it('never exceeds the GB cap across lists; what does not fit waits', async () => {
    // Inception 12e9 B, Inception 4K 60e9 B, Tenet 15e9 B due (Dune is never deletable). With
    // 26 GiB, Inception and Tenet (25.1 GiB) fit and 4K is over the limit on its own.
    setSettings(ctx.db, { 'deletion.maxGbPerRun': 26 });
    const a = await createList({ name: 'A' });
    const b = await createList({
      name: 'B',
      rules: {
        kind: 'group',
        combinator: 'and',
        children: [{ kind: 'condition', field: 'media.title', op: 'eq', value: 'Tenet' }],
      },
    });
    makeDue(a.id);
    makeDue(b.id);
    const stats = await runAutoDelete(ctx.db);
    const deletedBytes = jobLogs()
      .filter((l) => l.action === 'delete' && l.success)
      .reduce((n, l) => n + (l.sizeBytes ?? 0), 0);
    expect(deletedBytes).toBeLessThanOrEqual(26 * GB);
    expect(stats.warnings.some((w) => w.includes('larger than the 26 GB limit'))).toBe(true);
    expect(stats.deleted).toBe(2);
    // Tenet is on both lists and deleted once, from the list it was due on first.
    expect(statusOf(a.id, media('Tenet').id)).toBe('deleted');
  });

  it('an item refused by its first list is tried on the next one, and charged once', async () => {
    const matrixOnly = (extra: Record<string, unknown>[] = []) => ({
      kind: 'group',
      combinator: 'and',
      children: [
        { kind: 'condition', field: 'media.title', op: 'eq', value: 'The Matrix' },
        ...extra,
      ],
    });
    // A: "never watched"; B: any Matrix. A is due first.
    const a = await createList({
      name: 'A',
      rules: matrixOnly([{ kind: 'condition', field: 'watch.lastWatched', op: 'isEmpty' }]),
    });
    const b = await createList({ name: 'B', rules: matrixOnly() });
    makeDue(a.id);
    makeDue(b.id);
    const matrix = media('The Matrix');
    ctx.db
      .update(listItem)
      .set({ deleteAt: new Date(Date.now() - 2 * DAY).toISOString() })
      .where(eq(listItem.listId, a.id))
      .run();
    // Watched since the last sync: A's rules no longer match, B's still do.
    const watched = Math.floor(Date.now() / 1000) - 3600;
    server.use(
      http.get(`${f.TAUTULLI_URL}/api/v2`, ({ request }) => {
        const q = new URL(request.url).searchParams;
        if (q.get('cmd') !== 'get_history') return;
        return HttpResponse.json({
          response: {
            result: 'success',
            data: { recordsFiltered: 1, data: [{ date: watched, user_id: 3 }] },
          },
        });
      }),
    );
    const stats = await runAutoDelete(ctx.db);
    expect(stats).toMatchObject({ deleted: 1, skipped: 0 });
    expect(stats.items).toEqual([expect.objectContaining({ listName: 'B', outcome: 'deleted' })]);
    expect(deleteRequests()).toHaveLength(1);
    expect(
      jobLogs().find((l) => l.listId === a.id && l.mediaItemId === matrix.id)?.details,
    ).toMatchObject({
      error: expect.stringMatching(/watched since the last sync/),
    });
    expect(statusOf(b.id, matrix.id)).toBe('deleted');
    expect(usedBudget(ctx.db, false, Date.now()).items).toBe(1);
  });

  describe('end-of-run re-evaluation', () => {
    const matrix = (extra: Record<string, unknown>[]) => ({
      kind: 'group',
      combinator: 'and',
      children: [
        { kind: 'condition', field: 'media.title', op: 'eq', value: 'The Matrix' },
        ...extra,
      ],
    });
    const notWatchedFor = (days: number) => ({
      kind: 'group',
      combinator: 'or',
      children: [
        { kind: 'condition', field: 'watch.lastWatched', op: 'olderThanDays', value: days },
        { kind: 'condition', field: 'watch.lastWatched', op: 'isEmpty' },
      ],
    });
    /** Tautulli reports a play an hour ago (after the last sync). */
    const watchedSinceSync = () => {
      const watched = Math.floor(Date.now() / 1000) - 3600;
      server.use(
        http.get(`${f.TAUTULLI_URL}/api/v2`, ({ request }) => {
          const q = new URL(request.url).searchParams;
          if (q.get('cmd') !== 'get_history') return;
          return HttpResponse.json({
            response: {
              result: 'success',
              data: { recordsFiltered: 1, data: [{ date: watched, user_id: 3 }] },
            },
          });
        }),
      );
    };

    it('re-evaluates the fallback list too, so a watched item drops off it', async () => {
      // A is due first; both stop matching once the fresh play is known.
      const a = await createList({ name: 'A', rules: matrix([notWatchedFor(365)]) });
      const b = await createList({ name: 'B', rules: matrix([notWatchedFor(30)]) });
      makeDue(a.id);
      makeDue(b.id);
      const m = media('The Matrix');
      expect(statusOf(a.id, m.id)).toBe('active');
      expect(statusOf(b.id, m.id)).toBe('active');
      ctx.db
        .update(listItem)
        .set({ deleteAt: new Date(Date.now() - 2 * DAY).toISOString() })
        .where(eq(listItem.listId, a.id))
        .run();
      watchedSinceSync();
      const stats = await runAutoDelete(ctx.db);
      expect(deleteRequests()).toHaveLength(0);
      expect(stats.evaluations.map((e) => e.listId).sort()).toEqual([a.id, b.id].sort());
      expect(statusOf(a.id, m.id)).toBe('removed');
      expect(statusOf(b.id, m.id)).toBe('removed');
    });

    it('leaves a list disabled during the run alone', async () => {
      const a = await createList({ name: 'A', rules: matrix([notWatchedFor(365)]) });
      makeDue(a.id);
      const m = media('The Matrix');
      watchedSinceSync();
      // Disabled while the item is being re-checked.
      server.use(
        http.get(`${f.PLEX_URL}/library/metadata/:key`, ({ params }) => {
          ctx.db.update(list).set({ enabled: false }).where(eq(list.id, a.id)).run();
          return HttpResponse.json({
            MediaContainer: { Metadata: [f.plexMovies.find((p) => p.ratingKey === params.key)] },
          });
        }),
      );
      const stats = await runAutoDelete(ctx.db);
      expect(deleteRequests()).toHaveLength(0);
      expect(stats.evaluations).toEqual([]);
      expect(statusOf(a.id, m.id)).toBe('active');
    });
  });

  it('lets a smaller item through when a big one does not fit; the big one waits', async () => {
    setSettings(ctx.db, { 'deletion.maxGbPerRun': 70 });
    const list = await createList();
    makeDue(list.id);
    // Inception 4K (55.9 GiB) first, so Inception (11.2) fits too but Tenet (14) waits.
    const k4 = media('Inception', services.radarr4k.id);
    ctx.db
      .update(listItem)
      .set({ deleteAt: new Date(Date.now() - 2 * DAY).toISOString() })
      .where(eq(listItem.mediaItemId, k4.id))
      .run();
    const stats = await runAutoDelete(ctx.db);
    expect(stats).toMatchObject({ deleted: 2, waiting: 1 });
    expect(statusOf(list.id, media('Tenet').id)).toBe('active');
  });

  it('charges a delete to the budget at the size Sonarr/Radarr reported, not the cached one', async () => {
    const list = await createList();
    makeDue(list.id);
    const tenet = f.radarrMovies.find((m) => m.title === 'Tenet')!;
    // Grew since the last sync (cached: 15e9 B).
    server.use(
      http.get(`${f.RADARR_URL}/api/v3/movie/${tenet.id}`, () =>
        HttpResponse.json({ ...tenet, sizeOnDisk: 18_000_000_000 }),
      ),
    );
    const before = usedBudget(ctx.db, false, Date.now()).bytes;
    await runAutoDelete(ctx.db);
    const done = jobLogs().find(
      (l) => l.action === 'delete' && l.success && l.mediaItemId === media('Tenet').id,
    );
    expect(done?.sizeBytes).toBe(18_000_000_000);
    const charged = usedBudget(ctx.db, false, Date.now()).bytes - before;
    expect(charged).toBe(12_000_000_000 + 60_000_000_000 + 18_000_000_000);
  });

  it.each([
    ['a 503', () => HttpResponse.json({}, { status: 503 }), true],
    ['a network error', () => HttpResponse.error(), true],
    [
      'a 408 (proxy timeout, may still be deleting)',
      () => HttpResponse.json({}, { status: 408 }),
      true,
    ],
    ['a 404 (clearly refused)', () => HttpResponse.json({}, { status: 404 }), false],
    ['a 400 (clearly refused)', () => HttpResponse.json({}, { status: 400 }), false],
  ])('after %s from the DELETE, charges the budget: %s', async (_case, answer, charged) => {
    const list = await createList({
      rules: {
        kind: 'group',
        combinator: 'and',
        children: [{ kind: 'condition', field: 'media.title', op: 'eq', value: 'Tenet' }],
      },
    });
    makeDue(list.id);
    server.use(http.delete(`${f.RADARR_URL}/api/v3/movie/3`, answer));
    const stats = await runAutoDelete(ctx.db);
    expect(stats).toMatchObject(
      charged ? { deleted: 0, unconfirmed: 1, skipped: 0 } : { deleted: 0, skipped: 1 },
    );
    expect(usedBudget(ctx.db, false, Date.now())).toEqual(
      charged ? { items: 1, bytes: 15_000_000_000 } : { items: 0, bytes: 0 },
    );
    const row = jobLogs().find((l) => l.action === 'delete')!;
    expect(row).toMatchObject({ success: false, sizeBytes: 15_000_000_000 });
    expect(row.details?.outcomeUnknown === true).toBe(charged);
    // Not marked deleted: the next sync shows whether it is gone.
    expect(statusOf(list.id, media('Tenet').id)).toBe('active');
  });

  it.each([
    ['a 409', 409],
    ['a 400', 400],
    ['a 429', 429],
    ['a 302 (never followed)', 302],
  ])(
    'after %s answer to a DELETE, does not send it again on the next list in the same run',
    async (_case, status) => {
      const tenetOnly = {
        kind: 'group',
        combinator: 'and',
        children: [{ kind: 'condition', field: 'media.title', op: 'eq', value: 'Tenet' }],
      };
      const a = await createList({ name: 'A', rules: tenetOnly });
      const b = await createList({ name: 'B', rules: tenetOnly });
      makeDue(a.id);
      makeDue(b.id);
      server.use(
        http.delete(`${f.RADARR_URL}/api/v3/movie/3`, ({ request }) => {
          requestLog.push(request.clone());
          return new HttpResponse(null, { status, headers: { location: 'http://elsewhere/' } });
        }),
      );
      const stats = await runAutoDelete(ctx.db);
      expect(deleteRequests()).toHaveLength(1);
      expect(stats).toMatchObject({ deleted: 0, skipped: 1, unconfirmed: 0 });
      expect(jobLogs().filter((l) => l.action === 'delete_attempt')).toHaveLength(1);
      // A clear refusal frees the budget.
      expect(usedBudget(ctx.db, false, Date.now()).items).toBe(0);
    },
  );

  it('does not send DELETE again for a result-unknown item before the next sync, nor charge it twice', async () => {
    const tenetOnly = {
      kind: 'group',
      combinator: 'and',
      children: [{ kind: 'condition', field: 'media.title', op: 'eq', value: 'Tenet' }],
    };
    const list = await createList({ rules: tenetOnly });
    makeDue(list.id);
    const tenet = media('Tenet');
    server.use(
      http.delete(
        `${f.RADARR_URL}/api/v3/movie/3`,
        ({ request }) => {
          requestLog.push(request.clone());
          return HttpResponse.json({}, { status: 504 });
        },
        { once: true },
      ),
    );
    expect(await runAutoDelete(ctx.db)).toMatchObject({ unconfirmed: 1 });
    expect(deleteRequests()).toHaveLength(1);

    // An hour later, no sync in between: not sent again, not charged again.
    const again = await runAutoDelete(ctx.db, Date.now() + 3600_000);
    expect(deleteRequests()).toHaveLength(1);
    expect(again).toMatchObject({ unconfirmed: 0, deleted: 0, skipped: 0 });
    expect(again.warnings).toContain(
      '"Tenet" was sent a DELETE without a clear result; it waits for the next library sync to show whether it is gone',
    );
    expect(usedBudget(ctx.db, false, Date.now())).toEqual({ items: 1, bytes: 15_000_000_000 });

    // By hand too: refused before anything is sent.
    const manual = await app.inject({
      method: 'POST',
      url: `/api/lists/${list.id}/items/actions`,
      payload: {
        action: 'delete',
        mediaItemIds: [tenet.id],
        addImportExclusion: false,
        expectDryRun: false,
      },
    });
    expect(manual.json()).toMatchObject({
      succeeded: 0,
      results: [{ ok: false, message: expect.stringMatching(/until the next library sync/) }],
    });
    expect(deleteRequests()).toHaveLength(1);

    // The sync shows it is still there; the job after it deletes it, charged once in 24 h.
    await syncJob();
    expect(deleteRequests()).toHaveLength(2);
    expect(statusOf(list.id, tenet.id)).toBe('deleted');
    expect(usedBudget(ctx.db, false, Date.now())).toEqual({ items: 1, bytes: 15_000_000_000 });
  });

  it('a sync queued behind a result-unknown DELETE settles it, as it fetched after the DELETE', async () => {
    const tenetOnly = {
      kind: 'group',
      combinator: 'and',
      children: [{ kind: 'condition', field: 'media.title', op: 'eq', value: 'Tenet' }],
    };
    const list = await createList({ rules: tenetOnly });
    makeDue(list.id);
    const tenet = media('Tenet');
    let identitySeen!: () => void;
    const seen = new Promise<void>((r) => (identitySeen = r));
    let openGate!: () => void;
    const gate = new Promise<void>((r) => (openGate = r));
    server.use(
      // Hold the identity check (before the attempt row) until the sync job has been queued.
      http.get(
        `${f.RADARR_URL}/api/v3/movie/3`,
        async () => {
          identitySeen();
          await gate;
          // Falls through to the normal handler.
        },
        { once: true },
      ),
      http.delete(
        `${f.RADARR_URL}/api/v3/movie/3`,
        ({ request }) => {
          requestLog.push(request.clone());
          return HttpResponse.json({}, { status: 504 });
        },
        { once: true },
      ),
    );
    const del = runAutoDelete(ctx.db);
    await seen;
    // The sync job's run starts now, then waits for the media lock behind the delete.
    const sync = syncJob();
    await new Promise((r) => setTimeout(r, 20));
    openGate();
    expect(await del).toMatchObject({ unconfirmed: 1 });
    expect(await sync).toMatchObject({ status: 'success' });
    const syncRun = ctx.db.select().from(jobRun).where(eq(jobRun.job, 'sync')).all().at(-1)!;
    const attempt = jobLogs().find((l) => l.action === 'delete_attempt')!;
    expect(attempt.ts > syncRun.startedAt).toBe(true);
    // That sync fetched after the DELETE and saw Tenet still there, so the follow-up job sends it
    // again instead of waiting for yet another sync.
    expect(deleteRequests()).toHaveLength(2);
    expect(statusOf(list.id, tenet.id)).toBe('deleted');
  });

  it('the shrink check does not count a delete twice when a sync waited for the lock behind it', async () => {
    const list = await createList({
      rules: {
        kind: 'group',
        combinator: 'and',
        children: [
          { kind: 'condition', field: 'media.title', op: 'eq', value: 'Inception' },
          { kind: 'condition', field: 'arr.instance', op: 'eq', value: 'Radarr 4K' },
        ],
      },
    });
    makeDue(list.id);
    let fourK = f.radarr4kMovies;
    let identitySeen!: () => void;
    const seen = new Promise<void>((r) => (identitySeen = r));
    let openGate!: () => void;
    const gate = new Promise<void>((r) => (openGate = r));
    server.use(
      http.get(`${f.RADARR4K_URL}/api/v3/movie`, () => HttpResponse.json(fourK)),
      http.get(
        `${f.RADARR4K_URL}/api/v3/movie/7`,
        async () => {
          identitySeen();
          await gate;
        },
        { once: true },
      ),
      http.delete(`${f.RADARR4K_URL}/api/v3/movie/7`, () => {
        fourK = fourK.filter((m) => m.id !== 7);
        return new HttpResponse(null, { status: 200 });
      }),
    );
    const del = runAutoDelete(ctx.db);
    await seen;
    // Queued before the delete, run after it: it sees Radarr 4K with 1 item (2 before).
    const sync = syncJob();
    await new Promise((r) => setTimeout(r, 20));
    openGate();
    expect(await del).toMatchObject({ deleted: 1 });
    expect(await sync).toMatchObject({ status: 'success' });
    // Radarr 4K now returns nothing: that sync already saw the delete, so it is not expected.
    fourK = [];
    const broken = await syncJob();
    expect(broken).toMatchObject({ status: 'failed' });
    expect(broken.error).toMatch(/Radarr 4K returned 0 items, 1 last time/);
  });

  it('counts dry-run entries against the dry-run budget only', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': true, 'deletion.maxItemsPerRun': 2 });
    const list = await createList();
    makeDue(list.id);
    expect(await runAutoDelete(ctx.db)).toMatchObject({ budget: { items: 2 } });
    live();
    expect((await runAutoDelete(ctx.db)).budget.items).toBe(2);
  });
});

describe('auto-delete re-checks every item', () => {
  beforeEach(live);

  it('skips an item whitelisted while the run is under way', async () => {
    const list = await createList();
    makeDue(list.id);
    const inception = media('Inception', services.radarr.id);
    server.use(
      http.get(`${f.PLEX_URL}/library/metadata/:key`, ({ params }) => {
        if (params.key === '101') {
          ctx.db.insert(exclusion).values({ mediaItemId: inception.id, listId: null }).run();
        }
        return HttpResponse.json({
          MediaContainer: { Metadata: [f.plexMovies.find((m) => m.ratingKey === params.key)] },
        });
      }),
    );
    await runAutoDelete(ctx.db);
    expect(deleteRequests().some((r) => r.url.includes(`${f.RADARR_URL}/api/v3/movie/1`))).toBe(
      false,
    );
    expect(jobLogs().find((l) => l.mediaItemId === inception.id)).toMatchObject({
      success: false,
      details: expect.objectContaining({ error: 'Whitelisted, so it is never deleted' }),
    });
  });

  it("honours the list's own whitelist entries", async () => {
    const list = await createList();
    makeDue(list.id);
    const tenet = media('Tenet');
    // Not re-evaluated yet, so the list item is still active.
    ctx.db.insert(exclusion).values({ mediaItemId: tenet.id, listId: list.id }).run();
    await runAutoDelete(ctx.db);
    expect(deleteRequests().some((r) => r.url.includes(`${f.RADARR_URL}/api/v3/movie/3`))).toBe(
      false,
    );
    expect(statusOf(list.id, tenet.id)).toBe('active');
  });

  it('skips an item watched since the last sync, and takes it off the list', async () => {
    const list = await createList({ rules: neverWatched });
    makeDue(list.id);
    const matrix = media('The Matrix');
    expect(statusOf(list.id, matrix.id)).toBe('active');
    const watched = Math.floor(Date.now() / 1000) - 3600;
    server.use(
      http.get(`${f.TAUTULLI_URL}/api/v2`, ({ request }) => {
        const q = new URL(request.url).searchParams;
        if (q.get('cmd') !== 'get_history') return;
        return HttpResponse.json({
          response: {
            result: 'success',
            data: {
              recordsFiltered: 1,
              data: q.get('rating_key') === '102' ? [{ date: watched, user_id: 3 }] : [],
            },
          },
        });
      }),
    );
    const stats = await runAutoDelete(ctx.db);
    expect(deleteRequests().some((r) => r.url.includes('/api/v3/movie/2'))).toBe(false);
    expect(jobLogs().find((l) => l.mediaItemId === matrix.id)?.details).toMatchObject({
      error: expect.stringMatching(/watched since the last sync/),
      skipped: true,
    });
    expect(media('The Matrix').tautulliLastPlayed).toBe(new Date(watched * 1000).toISOString());
    expect(statusOf(list.id, matrix.id)).toBe('removed');
    expect(stats.skipped).toBeGreaterThanOrEqual(1);
  });

  it('skips an item whose plays Tautulli recorded under an older ratingKey', async () => {
    // Plex re-keyed the movie (Fix Match, agent change): get_history by the current key is
    // empty, the plays are only found by title.
    const list = await createList({ rules: neverWatched });
    makeDue(list.id);
    const matrix = media('The Matrix');
    expect(matrix.year).toBe(1999);
    const watched = Math.floor(Date.now() / 1000) - 7200;
    server.use(
      http.get(`${f.TAUTULLI_URL}/api/v2`, ({ request }) => {
        const q = new URL(request.url).searchParams;
        if (q.get('cmd') !== 'get_history') return;
        const rows =
          q.get('search') === 'The Matrix' && q.get('media_type') === 'movie'
            ? [
                // Search matches substrings and other years; only the first row counts.
                { date: watched + 50, user_id: 3, title: 'The Matrix Reloaded', year: 2003 },
                { date: watched + 10, user_id: 3, title: 'The Matrix', year: 2030 },
                { date: watched, user_id: 3, title: 'the matrix ', year: 1999 },
              ]
            : [];
        return HttpResponse.json({
          response: { result: 'success', data: { recordsFiltered: rows.length, data: rows } },
        });
      }),
    );
    await runAutoDelete(ctx.db);
    expect(deleteRequests().some((r) => r.url.includes('/api/v3/movie/2'))).toBe(false);
    expect(jobLogs().find((l) => l.mediaItemId === matrix.id)?.details).toMatchObject({
      error: expect.stringMatching(/watched since the last sync/),
      skipped: true,
    });
    expect(media('The Matrix')).toMatchObject({
      tautulliLastPlayed: new Date(watched * 1000).toISOString(),
      tautulliPlayCount: 1,
    });
  });

  it('keeps an empty Plex view count empty, so an isEmpty rule still matches', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': true });
    const list = await createList({
      rules: {
        kind: 'group',
        combinator: 'and',
        children: [
          { kind: 'condition', field: 'plex.viewCount', op: 'isEmpty' },
          { kind: 'condition', field: 'media.title', op: 'eq', value: 'The Matrix' },
        ],
      },
    });
    makeDue(list.id);
    const matrix = media('The Matrix');
    expect(matrix.plexViewCount).toBeNull();
    const stats = await runAutoDelete(ctx.db);
    expect(stats).toMatchObject({ wouldDelete: 1, skipped: 0 });
    expect(media('The Matrix').plexViewCount).toBeNull();
    expect(statusOf(list.id, matrix.id)).toBe('active');
  });

  it('skips items it cannot re-check (Tautulli down), and logs that once', async () => {
    const list = await createList({ rules: neverWatched });
    makeDue(list.id);
    server.use(http.get(`${f.TAUTULLI_URL}/api/v2`, () => HttpResponse.json({}, { status: 503 })));
    await runAutoDelete(ctx.db);
    await runAutoDelete(ctx.db);
    expect(deleteRequests().some((r) => r.url.includes('/api/v3/movie/2'))).toBe(false);
    const rows = jobLogs().filter((l) => l.mediaItemId === media('The Matrix').id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.details?.error).toMatch(/Could not re-check.*Tautulli returned HTTP 503/);
  });

  it.each([
    [
      'Plex is disabled and the rule reads Plex',
      'plex',
      'plex.viewCount',
      /Plex fields but Plex is disabled/,
    ],
    [
      'Tautulli is disabled and the rule reads Tautulli',
      'tautulli',
      'tautulli.playCount',
      /Tautulli fields but Tautulli is disabled/,
    ],
    [
      'Tautulli is disabled and the item had Tautulli data',
      'tautulli',
      'watch.playCount',
      /came from Tautulli/,
    ],
  ] as const)('skips items when %s (fail closed)', async (_case, disabled, field, message) => {
    const inception = media('Inception', services.radarr.id);
    // As the last sync saw it: unwatched.
    ctx.db
      .update(mediaItem)
      .set({ plexViewCount: null, tautulliPlayCount: null })
      .where(eq(mediaItem.id, inception.id))
      .run();
    if (field === 'watch.playCount') {
      ctx.db
        .update(mediaItem)
        .set({ tautulliLastPlayed: '2020-01-01T00:00:00.000Z' })
        .where(eq(mediaItem.id, inception.id))
        .run();
    }
    const list = await createList({
      rules: {
        kind: 'group',
        combinator: 'and',
        children: [
          { kind: 'condition', field: 'media.title', op: 'eq', value: 'Inception' },
          { kind: 'condition', field: 'arr.instance', op: 'eq', value: 'Radarr' },
          { kind: 'condition', field, op: 'isEmpty' },
        ],
      },
    });
    makeDue(list.id);
    ctx.db
      .update(service)
      .set({ enabled: false })
      .where(eq(service.id, services[disabled].id))
      .run();
    const stats = await runAutoDelete(ctx.db);
    expect(deleteRequests()).toHaveLength(0);
    expect(stats.deleted).toBe(0);
    const refusals = jobLogs().filter((l) => l.action === 'delete' && !l.success);
    expect(refusals.length).toBeGreaterThan(0);
    for (const r of refusals)
      expect(r.details).toMatchObject({ error: expect.stringMatching(message), skipped: true });
  });

  it('skips items in Plex when Plex and Tautulli are both disabled (fail closed)', async () => {
    const list = await createList();
    makeDue(list.id);
    ctx.db
      .update(service)
      .set({ enabled: false })
      .where(inArray(service.id, [services.plex.id, services.tautulli.id]))
      .run();
    const stats = await runAutoDelete(ctx.db);
    // Inception (radarr) is in Plex: refused. Tenet and Inception 4K are only in Radarr, so they
    // have no watch data anywhere and are still judged on the cache (decision 31).
    expect(stats).toMatchObject({ deleted: 2, skipped: 1 });
    expect(deleteRequests().some((r) => r.url.includes(`${f.RADARR_URL}/api/v3/movie/1`))).toBe(
      false,
    );
    const inception = media('Inception', services.radarr.id);
    expect(jobLogs().find((l) => l.mediaItemId === inception.id)?.details).toMatchObject({
      error: expect.stringMatching(/Plex and Tautulli are both disabled/),
      skipped: true,
    });
    expect(statusOf(list.id, inception.id)).toBe('active');
  });

  it.each([
    ['watch.lastWatched', /only match through Plex/],
    ['tautulli.playCount', /only match through Plex/],
  ] as const)(
    'with Plex disabled and Tautulli on, a sync wipes watch data; %s isEmpty never deletes',
    async (field, message) => {
      const list = await createList({
        rules: {
          kind: 'group',
          combinator: 'and',
          children: [{ kind: 'condition', field, op: 'isEmpty' }],
        },
      });
      // Inception was watched (Plex and Tautulli), so it is not on the list yet.
      const inception = media('Inception', services.radarr.id);
      expect(statusOf(list.id, inception.id)).toBeUndefined();
      ctx.db.update(service).set({ enabled: false }).where(eq(service.id, services.plex.id)).run();
      expect(await syncJob()).toMatchObject({ status: 'success' });
      // Every item is now arr_only with no watch data, so the rule matches all of them.
      expect(media('Inception', services.radarr.id)).toMatchObject({
        plexRatingKey: null,
        tautulliPlayCount: null,
        tautulliLastPlayed: null,
      });
      expect(statusOf(list.id, inception.id)).toBe('active');
      makeDue(list.id);
      live();
      requestLog.length = 0;
      const stats = await runAutoDelete(ctx.db);
      expect(deleteRequests()).toHaveLength(0);
      expect(stats).toMatchObject({ deleted: 0, unconfirmed: 0 });
      expect(stats.skipped).toBeGreaterThan(0);
      expect(jobLogs().find((l) => l.mediaItemId === inception.id)?.details).toMatchObject({
        error: expect.stringMatching(message),
        skipped: true,
      });
    },
  );

  it('skips an item whose timer was reset during the run', async () => {
    const list = await createList();
    makeDue(list.id);
    const inception = media('Inception', services.radarr.id);
    server.use(
      http.get(`${f.PLEX_URL}/library/metadata/:key`, ({ params }) => {
        ctx.db
          .update(listItem)
          .set({ deleteAt: new Date(Date.now() + 30 * DAY).toISOString() })
          .where(eq(listItem.mediaItemId, inception.id))
          .run();
        return HttpResponse.json({
          MediaContainer: { Metadata: [f.plexMovies.find((m) => m.ratingKey === params.key)] },
        });
      }),
    );
    await runAutoDelete(ctx.db);
    expect(deleteRequests().some((r) => r.url.includes(`${f.RADARR_URL}/api/v3/movie/1`))).toBe(
      false,
    );
    expect(jobLogs().find((l) => l.mediaItemId === inception.id)?.details?.error).toMatch(
      /deletion date was moved/,
    );
  });

  it('skips the rest of a list that was edited during the run', async () => {
    const list = await createList();
    makeDue(list.id);
    server.use(
      http.get(`${f.PLEX_URL}/library/metadata/:key`, async ({ params }) => {
        await app.inject({
          method: 'PUT',
          url: `/api/lists/${list.id}`,
          payload: {
            name: 'Big movies',
            mediaType: 'movie',
            rules: neverWatched,
            actionConfig: { autoDelete: true, deleteAfterDays: 7 },
          },
        });
        return HttpResponse.json({
          MediaContainer: { Metadata: [f.plexMovies.find((m) => m.ratingKey === params.key)] },
        });
      }),
    );
    const stats = await runAutoDelete(ctx.db);
    expect(stats.deleted).toBe(0);
    expect(deleteRequests()).toHaveLength(0);
    // Inception (watched) dropped off with the edit; Tenet still matches but the run's rules
    // are out of date, so it waits for the next run.
    expect(jobLogs().find((l) => l.mediaItemId === media('Tenet').id)?.details?.error).toBe(
      'The list was edited during the run',
    );
  });

  it('stops deleting when dry run is turned on during the run', async () => {
    const list = await createList();
    makeDue(list.id);
    server.use(
      http.get(`${f.PLEX_URL}/library/metadata/:key`, ({ params }) => {
        ctx.db.update(setting).set({ value: true }).where(eq(setting.key, 'deletion.dryRun')).run();
        return HttpResponse.json({
          MediaContainer: { Metadata: [f.plexMovies.find((m) => m.ratingKey === params.key)] },
        });
      }),
    );
    const stats = await runAutoDelete(ctx.db);
    expect(deleteRequests()).toHaveLength(0);
    // Inception was refused at the last check; the items after it ran in dry run and are
    // counted (and notified) as "would delete", never as deleted.
    expect(stats).toMatchObject({ dryRun: false, deleted: 0, wouldDelete: 2, skipped: 1 });
    expect(stats.items.map((i) => [i.title, i.outcome, i.dryRun])).toEqual([
      ['Inception', 'refused', false],
      ['Tenet', 'wouldDelete', true],
      ['Inception', 'wouldDelete', true],
    ]);
  });
});

describe('auto-delete pauses', () => {
  beforeEach(live);

  it('pauses after a forced sync until one more normal sync', async () => {
    const list = await createList();
    makeDue(list.id);
    await syncJob(true);
    expect(autoDeletePause(ctx.db)).toMatch(/forced/);
    expect(await runAutoDelete(ctx.db)).toMatchObject({ paused: expect.stringMatching(/forced/) });
    expect(deleteRequests()).toHaveLength(0);
    expect(jobLogs()).toHaveLength(0);

    // The next normal sync lifts the pause, and auto-delete runs right after it.
    await syncJob();
    expect(autoDeletePause(ctx.db)).toBeNull();
    expect(deleteRequests().length).toBeGreaterThan(0);
  });

  it('pauses when the last sync failed', async () => {
    const list = await createList();
    makeDue(list.id);
    server.use(
      http.get(`${f.PLEX_URL}/library/sections`, () => HttpResponse.json({}, { status: 503 })),
    );
    await syncJob();
    expect(await runAutoDelete(ctx.db)).toMatchObject({ paused: expect.stringMatching(/failed/) });
    expect(deleteRequests()).toHaveLength(0);
  });

  it('pauses when no sync has run yet', async () => {
    ctx.db.delete(jobRun).run();
    const list = await createList();
    makeDue(list.id);
    expect((await runAutoDelete(ctx.db)).paused).toMatch(/No library sync/);
  });
});

describe('auto-delete scheduling', () => {
  it('runs right after a successful sync, and is idle without auto-delete lists', async () => {
    const runs = () =>
      ctx.db
        .select()
        .from(jobRun)
        .all()
        .filter((r) => r.job === 'auto-delete');
    expect(ctx.scheduler.isDue('auto-delete')).toBe(false);
    await syncJob();
    expect(runs()).toHaveLength(0);

    const list = await createList();
    makeDue(list.id);
    expect(ctx.scheduler.isDue('auto-delete')).toBe(true);
    await syncJob();
    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({ status: 'success' });
    expect(ctx.scheduler.isDue('auto-delete')).toBe(false);
    expect(ctx.scheduler.isDue('auto-delete', Date.now() + 3600_000 + 1)).toBe(true);
    // The Tasks page shows it.
    const info = ctx.scheduler.info().find((j) => j.job === 'auto-delete');
    expect(info).toMatchObject({ label: 'Automatic deletion', note: null });
  });

  it('a forced sync shows auto-delete as paused on the Tasks page', async () => {
    await createList();
    await syncJob(true);
    const info = ctx.scheduler.info().find((j) => j.job === 'auto-delete');
    expect(info?.note).toMatch(/forced/);
  });

  it('a run waiting for the media lock keeps its heartbeat, so it is not started twice', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      let release!: () => void;
      const held = mediaLock.run(() => new Promise<void>((r) => (release = r)));
      const run = ctx.scheduler.trigger('auto-delete', 'manual');
      await vi.advanceTimersByTimeAsync(STALE_AFTER_MS + 5 * 60_000);
      expect(isJobRunning(ctx.db, 'auto-delete')).toBe(true);
      await expect(ctx.scheduler.trigger('auto-delete', 'manual')).rejects.toThrow(
        /already running/,
      );
      release();
      await held;
      expect(await run).toMatchObject({ status: 'success' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('an auto-delete queued behind a real sync job runs after it, not paused by it', async () => {
    const list = await createList();
    makeDue(list.id);
    const sync = syncJob();
    // The sync job holds the media lock while it fetches; this run queues behind it.
    expect(mediaLock.busy).toBe(true);
    const del = ctx.scheduler.trigger('auto-delete', 'manual');
    const [syncRun, delRun] = await Promise.all([sync, del]);
    expect(syncRun.status).toBe('success');
    expect(delRun).toMatchObject({
      status: 'success',
      stats: { paused: null, wouldDelete: 3 },
    });
    // The sync's own follow-up auto-delete found the queued one running and left it the work.
    const runs = ctx.db.select().from(jobRun).where(eq(jobRun.job, 'auto-delete')).all();
    expect(runs).toHaveLength(1);
  });

  it('reads the time after waiting for the media lock, not when the run was queued', async () => {
    const list = await createList();
    makeDue(list.id);
    // Due 100 ms after the run is queued; the lock is free 200 ms later.
    ctx.db
      .update(listItem)
      .set({ deleteAt: new Date(Date.now() + 100).toISOString() })
      .where(eq(listItem.listId, list.id))
      .run();
    let release!: () => void;
    const held = mediaLock.run(() => new Promise<void>((r) => (release = r)));
    const run = ctx.scheduler.trigger('auto-delete', 'manual');
    await new Promise((r) => setTimeout(r, 200));
    release();
    await held;
    expect(await run).toMatchObject({ status: 'success', stats: { due: 4, wouldDelete: 3 } });
  });

  it('does not run inside the sync (the media lock is free again first)', async () => {
    const list = await createList();
    makeDue(list.id);
    const sync = runSync(ctx.db);
    const del = runAutoDelete(ctx.db);
    const [, stats] = await Promise.all([sync, del]);
    // The plain runSync does not record a job run; the pause check still sees the earlier one.
    expect(stats.paused).toBeNull();
  });
});

describe('auto-delete with Seerr rules', () => {
  const requestedByDave = {
    kind: 'group',
    combinator: 'and',
    children: [{ kind: 'condition', field: 'seerr.requestedBy', op: 'contains', value: ['Dave'] }],
  };

  it('asks Seerr to sync after the deletes, with a beat before it', async () => {
    await addFixtureSeerr(ctx);
    await syncJob();
    const list = await createList({ rules: requestedByDave });
    makeDue(list.id);
    live();
    const events: string[] = [];
    server.use(
      http.delete(`${f.RADARR_URL}/api/v3/movie/:id`, () => {
        events.push('delete');
        return new HttpResponse(null, { status: 200 });
      }),
      http.post(`${f.SEERR_URL}/api/v1/settings/jobs/:id/run`, () => {
        events.push('seerr');
        return HttpResponse.json({ id: 'availability-sync' });
      }),
    );
    const stats = await runAutoDelete(ctx.db, undefined, () => events.push('beat'));
    expect(stats).toMatchObject({ deleted: 1, warnings: [] });
    expect(events.slice(events.indexOf('delete'))).toEqual(['delete', 'beat', 'seerr']);
    expect(jobLogs().find((l) => l.action === 'seerr_sync')).toMatchObject({ success: true });
  });

  it('a failed Seerr call is only a warning in the run', async () => {
    const seerr = await addFixtureSeerr(ctx);
    await syncJob();
    const list = await createList({ rules: requestedByDave });
    makeDue(list.id);
    live();
    server.use(
      http.post(`${f.SEERR_URL}/api/v1/settings/jobs/:id/run`, () =>
        HttpResponse.json({}, { status: 503 }),
      ),
    );
    const stats = await runAutoDelete(ctx.db);
    expect(stats).toMatchObject({ deleted: 1, skipped: 0 });
    expect(stats.warnings).toEqual([
      'Deleted, but asking Seerr to check availability failed: Seerr returned HTTP 503. Its next scheduled availability sync will catch up.',
    ]);
    expect(jobLogs().find((l) => l.action === 'seerr_sync')).toMatchObject({
      success: false,
      details: expect.objectContaining({ serviceId: seerr.id, error: 'Seerr returned HTTP 503' }),
    });
  });

  it('refuses items whose rules use Seerr fields while Seerr is disabled', async () => {
    const seerr = await addFixtureSeerr(ctx);
    await syncJob();
    const list = await createList({ rules: requestedByDave });
    makeDue(list.id);
    live();
    ctx.db.update(service).set({ enabled: false }).where(eq(service.id, seerr.id)).run();
    const stats = await runAutoDelete(ctx.db);
    expect(stats).toMatchObject({ deleted: 0, skipped: 1 });
    expect(deleteRequests()).toHaveLength(0);
    expect(jobLogs().at(-1)?.details?.error).toMatch(/Seerr requests but Seerr is disabled/);
  });
});
