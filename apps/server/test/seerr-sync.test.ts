import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { http, HttpResponse } from 'msw';
import type { AppContext } from '../src/context.js';
import { actionLog, mediaItem, service } from '../src/db/schema.js';
import { deleteMediaItems } from '../src/actions/delete.js';
import { setSettings } from '../src/settings.js';
import { runSync } from '../src/sync/sync-job.js';
import { server } from './msw/server.js';
import { allHandlers, requestLog, seerrHandlers } from './msw/handlers.js';
import * as f from './msw/fixtures.js';
import { addFixtureSeerr, addFixtureServices, createTestContext } from './helpers.js';

let ctx: AppContext;
let services: Awaited<ReturnType<typeof addFixtureServices>>;
let seerr: { jobRuns: string[] };

beforeEach(async () => {
  ctx = createTestContext();
  seerr = { jobRuns: [] };
  // Listed first, so this Seerr (whose job runs the tests check) wins over allHandlers' one.
  server.use(...seerrHandlers(f.SEERR_URL, f.SEERR_KEY, f.seerrRequests, seerr), ...allHandlers());
  services = await addFixtureServices(ctx);
  await addFixtureSeerr(ctx);
  await runSync(ctx.db);
  requestLog.length = 0;
});

const media = (title: string, arrServiceId: number) =>
  ctx.db
    .select()
    .from(mediaItem)
    .all()
    .find((m) => m.title === title && m.arrServiceId === arrServiceId)!;

const del = (ids: number[], extra: { onProgress?: () => void } = {}) =>
  deleteMediaItems(ctx.db, {
    mediaItemIds: ids,
    listId: null,
    actor: 'user:test',
    addImportExclusion: false,
    ...extra,
  });

const seerrCalls = () => requestLog.filter((r) => r.url.startsWith(f.SEERR_URL));
const syncRows = () =>
  ctx.db.select().from(actionLog).where(eq(actionLog.action, 'seerr_sync')).all();
const live = () => setSettings(ctx.db, { 'deletion.dryRun': false, 'deletion.maxGbPerRun': 1000 });
const seerrRow = () => ctx.db.select().from(service).where(eq(service.type, 'seerr')).get()!;
/** A job endpoint answering `respond`, recording its requests like the fixture handlers. */
const jobAnswers = (respond: () => Response) =>
  server.use(
    http.post(`${f.SEERR_URL}/api/v1/settings/jobs/:id/run`, ({ request }) => {
      requestLog.push(request.clone());
      return respond();
    }),
  );

describe('asking Seerr to check availability after deletes', () => {
  it('a real delete sends exactly one POST and logs it; Seerr data is never changed', async () => {
    live();
    const res = await del([media('Tenet', services.radarr.id).id]);
    expect(res).toMatchObject({ dryRun: false, succeeded: 1, warnings: [] });
    expect(seerrCalls().map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      'POST /api/v1/settings/jobs/availability-sync/run',
    ]);
    expect(seerrCalls()[0]!.headers.get('x-api-key')).toBe(f.SEERR_KEY);
    expect(seerr.jobRuns).toEqual(['availability-sync']);
    expect(syncRows()).toEqual([
      expect.objectContaining({
        actor: 'user:test',
        title: 'Seerr availability sync',
        dryRun: false,
        success: true,
        mediaItemId: null,
        details: {
          service: 'Seerr',
          serviceId: seerrRow().id,
          deletedTitles: 1,
          job: 'availability-sync',
          jobName: 'Media Availability Sync',
        },
      }),
    ]);
  });

  it('a batch with several deletes still makes one call', async () => {
    live();
    const res = await del([
      media('Tenet', services.radarr.id).id,
      media('Inception', services.radarr.id).id,
      media('Inception', services.radarr4k.id).id,
    ]);
    expect(res.outcomes.map((o) => o.outcome)).toEqual(['deleted', 'deleted', 'deleted']);
    expect(seerrCalls()).toHaveLength(1);
    expect(syncRows().map((r) => r.details?.deletedTitles)).toEqual([3]);
  });

  it('sends nothing in dry run', async () => {
    const res = await del([media('Tenet', services.radarr.id).id]);
    expect(res).toMatchObject({ dryRun: true, succeeded: 1, warnings: [] });
    expect(seerrCalls()).toHaveLength(0);
    expect(syncRows()).toHaveLength(0);
  });

  it('sends nothing when no item was deleted (rejected, unknown or refused)', async () => {
    live();
    server.use(
      http.delete(`${f.RADARR_URL}/api/v3/movie/:id`, ({ params }) =>
        params.id === '3'
          ? HttpResponse.json({}, { status: 409 })
          : HttpResponse.json({}, { status: 500 }),
      ),
    );
    const res = await del([
      media('Tenet', services.radarr.id).id,
      media('The Matrix', services.radarr.id).id,
      999_999,
    ]);
    expect(res.outcomes.map((o) => o.outcome)).toEqual(['rejected', 'unknown', 'refused']);
    expect(seerrCalls()).toHaveLength(0);
    expect(syncRows()).toHaveLength(0);
  });

  it('sends nothing when the option is off (also the rc.1 key) or Seerr is disabled', async () => {
    live();
    const set = (values: Partial<typeof service.$inferInsert>) =>
      ctx.db.update(service).set(values).where(eq(service.id, seerrRow().id)).run();
    set({ settings: { syncAfterDelete: false } });
    await del([media('Tenet', services.radarr.id).id]);
    set({ settings: { clearAfterDelete: false } });
    await del([media('The Matrix', services.radarr.id).id]);
    set({ settings: {}, enabled: false });
    await del([media('Inception', services.radarr4k.id).id]);
    expect(seerrCalls()).toHaveLength(0);
    expect(syncRows()).toHaveLength(0);
  });

  it.each<[string, () => Response, RegExp]>([
    ['a 500', () => HttpResponse.json({}, { status: 500 }), /Seerr returned HTTP 500/],
    ['a network error', () => HttpResponse.error(), /Could not reach Seerr/],
    [
      'a 404 (a fork without the job)',
      () => HttpResponse.json({ message: 'Job not found.' }, { status: 404 }),
      /HTTP 404 \(not found\) \(this Seerr has no availability-sync job\)/,
    ],
    ['a 401', () => HttpResponse.json({}, { status: 401 }), /HTTP 401 \(check the API key/],
  ])('%s is only a warning; the delete result stands', async (_name, respond, message) => {
    live();
    jobAnswers(respond);
    const res = await del([media('Tenet', services.radarr.id).id]);
    expect(res).toMatchObject({ dryRun: false, succeeded: 1, failed: 0 });
    expect(res.outcomes[0]!.outcome).toBe('deleted');
    expect(media('Tenet', services.radarr.id).removedAt).not.toBeNull();
    expect(res.warnings).toEqual([
      expect.stringMatching(/^Deleted, but asking Seerr to check availability failed: /),
    ]);
    expect(res.warnings[0]).toMatch(message);
    expect(res.warnings[0]).toMatch(/next scheduled availability sync will catch up/);
    expect(syncRows()).toEqual([
      expect.objectContaining({
        success: false,
        details: expect.objectContaining({ error: expect.stringMatching(message) }),
      }),
    ]);
    // Never the key, in the warning or the log.
    expect(JSON.stringify({ w: res.warnings, rows: syncRows() })).not.toContain(f.SEERR_KEY);
  });

  it('never stores the job answer beyond its id and name', async () => {
    live();
    jobAnswers(() =>
      HttpResponse.json({ id: 'availability-sync', name: 'Sync', apiKey: 'leaked-secret-1234' }),
    );
    await del([media('Tenet', services.radarr.id).id]);
    expect(JSON.stringify(syncRows())).not.toContain('leaked-secret-1234');
  });

  it('beats before the call', async () => {
    live();
    const beat = vi.fn();
    await del([media('Tenet', services.radarr.id).id], { onProgress: beat });
    expect(beat).toHaveBeenCalledTimes(1);
  });

  it('the next sync is not stopped by it (Seerr keeps every request)', async () => {
    expect((await ctx.scheduler.trigger('sync', 'manual')).status).toBe('success');
    live();
    await del([media('Tenet', services.radarr.id).id]);
    const run = await ctx.scheduler.trigger('sync', 'manual');
    expect(run.status, run.error ?? '').toBe('success');
  });
});
