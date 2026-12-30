import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { http, HttpResponse } from 'msw';
import type { AppContext } from '../src/context.js';
import { actionLog, mediaItem, service } from '../src/db/schema.js';
import { deleteMediaItems } from '../src/actions/delete.js';
import { setSettings } from '../src/settings.js';
import { runSync } from '../src/sync/sync-job.js';
import { server } from './msw/server.js';
import { allHandlers, radarrHandlers, requestLog, seerrHandlers } from './msw/handlers.js';
import * as f from './msw/fixtures.js';
import { addFixtureSeerr, addFixtureServices, createTestContext } from './helpers.js';

let ctx: AppContext;
let services: Awaited<ReturnType<typeof addFixtureServices>>;
let seerr: { deleted: Set<number> };

beforeEach(async () => {
  ctx = createTestContext();
  seerr = { deleted: new Set() };
  // Listed first, so this Seerr (whose deletes the tests check) wins over allHandlers' one.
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

const del = (...ids: number[]) =>
  deleteMediaItems(ctx.db, {
    mediaItemIds: ids,
    listId: null,
    actor: 'user:test',
    addImportExclusion: false,
  });

const seerrCalls = () => requestLog.filter((r) => r.url.startsWith(f.SEERR_URL));
const seerrDeletes = () => seerrCalls().filter((r) => r.method === 'DELETE');
const clears = () =>
  ctx.db.select().from(actionLog).where(eq(actionLog.action, 'seerr_clear')).all();

describe('clearing Seerr after a delete', () => {
  it('clears the media entry after a real delete, checking its id first', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const tenet = media('Tenet', services.radarr.id);
    const res = await del(tenet.id);
    expect(res).toMatchObject({ dryRun: false, succeeded: 1, warnings: [] });
    expect(seerrCalls().map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      'GET /api/v1/movie/577922',
      'DELETE /api/v1/media/13',
    ]);
    expect(seerrDeletes()[0]!.headers.get('x-api-key')).toBe(f.SEERR_KEY);
    expect(seerr.deleted).toEqual(new Set([13]));
    expect(clears()).toEqual([
      expect.objectContaining({
        actor: 'user:test',
        mediaItemId: tenet.id,
        title: 'Tenet (2020)',
        dryRun: false,
        success: true,
        sizeBytes: null,
        details: expect.objectContaining({ mediaId: 13, tmdbId: 577922, requestCount: 1 }),
      }),
    ]);
    expect(JSON.stringify(clears())).not.toContain(f.SEERR_KEY);
  });

  it('keeps the entry while another copy is still in the library', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const res = await del(media('Inception', services.radarr4k.id).id);
    expect(res).toMatchObject({ succeeded: 1, warnings: [] });
    expect(seerrCalls()).toHaveLength(0);
    expect(clears()).toEqual([
      expect.objectContaining({
        success: false,
        details: expect.objectContaining({
          skipped: true,
          error: expect.stringMatching(/Another copy is still in the library \(Inception/),
        }),
      }),
    ]);
  });

  it("finds the other copy by Seerr's TMDB id when the deleted item has none", async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    // A series matched by TVDB id only, whose Seerr entry carries the TMDB id.
    const wire = media('The Wire', services.sonarr.id);
    ctx.db
      .update(mediaItem)
      .set({
        tmdbId: null,
        facts: { ...wire.facts, seerr: { mediaId: 50, tmdbId: 555, requests: [] } },
      })
      .where(eq(mediaItem.id, wire.id))
      .run();
    ctx.db
      .insert(mediaItem)
      .values({
        type: 'series',
        title: 'The Wire (other copy)',
        tmdbId: 555,
        matchStatus: 'unmatched',
      })
      .run();
    await del(wire.id);
    expect(seerrCalls()).toHaveLength(0);
    expect(clears()[0]!.details).toMatchObject({
      skipped: true,
      error: expect.stringMatching(
        /Another copy is still in the library \(The Wire \(other copy\)/,
      ),
    });
  });

  it('clears once when every copy is deleted in the same batch', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    await del(
      media('Inception', services.radarr.id).id,
      media('Inception', services.radarr4k.id).id,
    );
    expect(seerrDeletes().map((r) => new URL(r.url).pathname)).toEqual(['/api/v1/media/10']);
    expect(clears().map((c) => c.success)).toEqual([true]);
  });

  it('does not clear when Seerr now has a different entry for the title', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    server.use(
      http.get(`${f.SEERR_URL}/api/v1/movie/577922`, () =>
        HttpResponse.json({ id: 577922, mediaInfo: { id: 99 } }),
      ),
    );
    const res = await del(media('Tenet', services.radarr.id).id);
    expect(res.succeeded).toBe(1);
    expect(res.warnings).toEqual([
      expect.stringMatching(
        /"Tenet \(2020\)" was deleted, but not cleared from Seerr: .*media 99, not 13/,
      ),
    ]);
    expect(seerrDeletes()).toHaveLength(0);
    expect(clears()).toEqual([
      expect.objectContaining({
        success: false,
        details: expect.objectContaining({ skipped: true }),
      }),
    ]);
  });

  it('skips quietly when Seerr no longer has the title', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    seerr.deleted.add(13);
    const res = await del(media('Tenet', services.radarr.id).id);
    expect(res.warnings).toEqual([]);
    expect(seerrDeletes()).toHaveLength(0);
    expect(clears()[0]!.details).toMatchObject({
      skipped: true,
      error: 'Seerr no longer has an entry for it',
    });
  });

  it('a Seerr error is only a warning: the delete stands and is logged', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    server.use(
      http.delete(`${f.SEERR_URL}/api/v1/media/:id`, () =>
        HttpResponse.json({ message: 'boom' }, { status: 500 }),
      ),
    );
    const tenet = media('Tenet', services.radarr.id);
    const res = await del(tenet.id);
    expect(res).toMatchObject({ dryRun: false, succeeded: 1, failed: 0 });
    expect(res.outcomes[0]!.outcome).toBe('deleted');
    expect(res.warnings).toEqual([
      '"Tenet (2020)" was deleted, but clearing it from Seerr failed: Seerr returned HTTP 500',
    ]);
    expect(res.warnings.join()).not.toContain(f.SEERR_KEY);
    expect(media('Tenet', services.radarr.id).removedAt).not.toBeNull();
    expect(clears()).toEqual([
      expect.objectContaining({
        success: false,
        details: expect.objectContaining({ error: 'Seerr returned HTTP 500' }),
      }),
    ]);
    expect(clears()[0]!.details?.skipped).toBeUndefined();
  });

  it('a Seerr that cannot be reached is only a warning too', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    server.use(http.get(`${f.SEERR_URL}/api/v1/movie/:id`, () => HttpResponse.error()));
    const res = await del(media('Tenet', services.radarr.id).id);
    expect(res.succeeded).toBe(1);
    expect(res.warnings).toEqual([expect.stringMatching(/Could not reach Seerr/)]);
  });

  it('sends nothing to Seerr in dry run', async () => {
    const res = await del(media('Tenet', services.radarr.id).id);
    expect(res).toMatchObject({ dryRun: true, succeeded: 1, warnings: [] });
    expect(seerrCalls()).toHaveLength(0);
    expect(clears()).toHaveLength(0);
  });

  it('sends nothing to Seerr when the delete was rejected or its result is unknown', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    server.use(
      http.delete(`${f.RADARR_URL}/api/v3/movie/:id`, ({ params }) =>
        params.id === '3'
          ? HttpResponse.json({}, { status: 409 })
          : HttpResponse.json({}, { status: 500 }),
      ),
    );
    const res = await del(
      media('Tenet', services.radarr.id).id,
      media('The Matrix', services.radarr.id).id,
    );
    expect(res.outcomes.map((o) => o.outcome)).toEqual(['rejected', 'unknown']);
    expect(seerrCalls()).toHaveLength(0);
    expect(clears()).toHaveLength(0);
  });

  it('sends nothing when the option is off or Seerr is disabled', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const [row] = ctx.db.select().from(service).where(eq(service.type, 'seerr')).all();
    ctx.db
      .update(service)
      .set({ settings: { clearAfterDelete: false } })
      .where(eq(service.id, row!.id))
      .run();
    await del(media('Tenet', services.radarr.id).id);
    ctx.db
      .update(service)
      .set({ settings: {}, enabled: false })
      .where(eq(service.id, row!.id))
      .run();
    server.use(...radarrHandlers());
    await del(media('The Matrix', services.radarr.id).id);
    expect(seerrCalls()).toHaveLength(0);
    expect(clears()).toHaveLength(0);
  });

  it('does nothing for a title Seerr never had', async () => {
    setSettings(ctx.db, { 'deletion.dryRun': false });
    const res = await del(media('The Wire', services.sonarr.id).id);
    expect(res.outcomes[0]!.outcome).toBe('deleted');
    expect(seerrCalls()).toHaveLength(0);
    expect(clears()).toHaveLength(0);
  });

  it('the next sync expects a cleared title to be gone, declined requests and all (shrink check)', async () => {
    const tenetRequest = f.seerrRequests.find((r) => r.media.tmdbId === 577922)!;
    // One approved and one declined request: the clear removes both from Seerr.
    const requests = [tenetRequest, { ...tenetRequest, id: 100, status: 3 }];
    server.use(...seerrHandlers(f.SEERR_URL, f.SEERR_KEY, requests, seerr));
    const first = await ctx.scheduler.trigger('sync', 'manual');
    expect(first.status).toBe('success');
    expect(
      (first.stats as { sources: Record<string, { count: number }> }).sources[
        `seerr:${ctx.db.select().from(service).where(eq(service.type, 'seerr')).get()!.id}`
      ]?.count,
    ).toBe(1);
    setSettings(ctx.db, { 'deletion.dryRun': false });
    await del(media('Tenet', services.radarr.id).id);
    expect(clears()[0]).toMatchObject({
      success: true,
      details: expect.objectContaining({ requestCount: 1 }),
    });
    // Seerr now returns no requests at all, which is expected after the clear.
    const run = await ctx.scheduler.trigger('sync', 'manual');
    expect(run.status, run.error ?? '').toBe('success');
  });
});
