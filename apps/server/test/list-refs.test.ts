import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { and, eq } from 'drizzle-orm';
import { buildApp, type App } from '../src/app.js';
import type { AppContext } from '../src/context.js';
import { actionLog, exclusion, list, listItem, mediaItem, service } from '../src/db/schema.js';
import { setSettings } from '../src/settings.js';
import { runAutoDelete } from '../src/jobs/auto-delete.js';
import { runSync } from '../src/sync/sync-job.js';
import { deleteMediaItems } from '../src/actions/delete.js';
import { recheckItem } from '../src/actions/recheck.js';
import { server } from './msw/server.js';
import { allHandlers, requestLog } from './msw/handlers.js';
import * as f from './msw/fixtures.js';
import { addFixtureServices, createTestContext } from './helpers.js';

/** "In list" conditions (decision 69). */

let ctx: AppContext;
let app: App;
let services: Awaited<ReturnType<typeof addFixtureServices>>;

const GB = 1024 ** 3;
const group = (...children: unknown[]) => ({ kind: 'group', combinator: 'and', children });
const anyOf = (...children: unknown[]) => ({ kind: 'group', combinator: 'or', children });
const titleIs = (value: string) => ({ kind: 'condition', field: 'media.title', op: 'eq', value });
const big = { kind: 'condition', field: 'arr.sizeOnDisk', op: 'gt', value: 10 * GB };
const neverWatched = { kind: 'condition', field: 'watch.lastWatched', op: 'isEmpty' };
const inList = (listId: number) => ({ kind: 'list', op: 'inList', listId });
const notInList = (listId: number) => ({ kind: 'list', op: 'notInList', listId });

const body = (name: string, rules: unknown, over: Record<string, unknown> = {}) => ({
  name,
  mediaType: 'movie',
  rules,
  actionConfig: { deleteAfterDays: 30 },
  ...over,
});

async function createList(name: string, rules: unknown, over: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/lists',
    payload: body(name, rules, over),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: number; name: string };
}

const put = (id: number, name: string, rules: unknown, over: Record<string, unknown> = {}) =>
  app.inject({ method: 'PUT', url: `/api/lists/${id}`, payload: body(name, rules, over) });

const media = (title: string) =>
  ctx.db
    .select()
    .from(mediaItem)
    .all()
    .find((m) => m.title === title)!;

type Item = {
  status: string;
  exclusion: { global: boolean; viaList: { id: number; name: string } | null } | null;
  media: { id: number; title: string };
};
const items = async (listId: number) =>
  ((await app.inject(`/api/lists/${listId}/items`)).json() as Item[]).filter(
    (i) => i.status === 'active' || i.status === 'whitelisted',
  );
const titles = async (listId: number, status = 'active') =>
  (await items(listId))
    .filter((i) => i.status === status)
    .map((i) => i.media.title)
    .sort();

const listRow = (id: number) => ctx.db.select().from(list).where(eq(list.id, id)).get()!;

beforeEach(async () => {
  ctx = createTestContext();
  server.use(...allHandlers());
  services = await addFixtureServices(ctx);
  await runSync(ctx.db);
  requestLog.length = 0;
  app = await buildApp(ctx);
});

describe('evaluation', () => {
  it('a combined list holds what its referenced lists match', async () => {
    const tenet = await createList('Tenet', group(titleIs('Tenet')));
    const matrix = await createList('Matrix', group(titleIs('The Matrix')));
    const combined = await createList('Combined', anyOf(inList(tenet.id), inList(matrix.id)));
    expect(await titles(combined.id)).toEqual(['Tenet', 'The Matrix']);
  });

  it('"not in list" leaves out what the referenced list matches', async () => {
    const tenet = await createList('Tenet', group(titleIs('Tenet')));
    const combined = await createList('Big, not Tenet', group(big, notInList(tenet.id)));
    expect(await titles(combined.id)).toEqual(['Dune', 'Inception', 'Inception']);
  });

  it('uses the referenced list’s scope', async () => {
    const radarr4k = services.radarr4k;
    const scoped = await createList('Big 4K', group(big), {
      scope: { arrServiceIds: [radarr4k.id] },
    });
    const combined = await createList('Combined', group(inList(scoped.id)));
    expect(await titles(combined.id)).toEqual(['Inception']);
  });

  it('a disabled referenced list still counts', async () => {
    const tenet = await createList('Tenet', group(titleIs('Tenet')), { enabled: false });
    const combined = await createList('Combined', group(inList(tenet.id)));
    expect(await titles(combined.id)).toEqual(['Tenet']);
  });

  it('explains a reference with the referenced rules', async () => {
    const tenet = await createList('Tenet', group(titleIs('Tenet')));
    const combined = await createList('Combined', group(inList(tenet.id)));
    const res = await app.inject(`/api/lists/${combined.id}/items/${media('Tenet').id}/explain`);
    expect(res.json()).toMatchObject({
      result: true,
      children: [
        {
          kind: 'list',
          name: 'Tenet',
          inScope: true,
          result: true,
          rules: { children: [{ field: 'media.title', result: true }] },
        },
      ],
    });
  });

  it('saving a referenced list re-evaluates the lists that use it, transitively', async () => {
    const a = await createList('A', group(titleIs('Tenet')));
    const b = await createList('B', group(inList(a.id)));
    const c = await createList('C', group(inList(b.id)));
    expect(await titles(c.id)).toEqual(['Tenet']);
    expect((await put(a.id, 'A', group(titleIs('The Matrix')))).statusCode).toBe(200);
    expect(await titles(b.id)).toEqual(['The Matrix']);
    expect(await titles(c.id)).toEqual(['The Matrix']);
  });
});

describe('whitelists on referenced lists', () => {
  it('an item whitelisted on a referenced list is whitelisted on the combined list at once', async () => {
    const tenet = await createList('Tenet', group(titleIs('Tenet')));
    const combined = await createList('Combined', group(big, notInList(tenet.id)));
    const keep = await createList('Keep', group(big));
    const uses = await createList('Uses keep', group(inList(keep.id)));
    const dune = media('Dune');
    const res = await app.inject({
      method: 'POST',
      url: `/api/lists/${keep.id}/items/actions`,
      payload: { action: 'whitelist', mediaItemIds: [dune.id], scope: 'list' },
    });
    expect(res.statusCode).toBe(200);
    const row = (await items(uses.id)).find((i) => i.media.id === dune.id);
    expect(row).toMatchObject({
      status: 'whitelisted',
      exclusion: { global: false, viaList: { id: keep.id, name: 'Keep' } },
    });
    // Whatever the operator: a whitelist on "Tenet" would protect items of "Big, not Tenet" too.
    await app.inject({
      method: 'POST',
      url: `/api/lists/${tenet.id}/items/actions`,
      payload: { action: 'whitelist', mediaItemIds: [dune.id], scope: 'list' },
    });
    expect((await items(combined.id)).find((i) => i.media.id === dune.id)?.status).toBe(
      'whitelisted',
    );
  });

  it('unwhitelisting on the combined list keeps the referenced list’s entry, and says so', async () => {
    const keep = await createList('Keep', group(titleIs('Tenet')));
    const uses = await createList('Uses keep', group(inList(keep.id)));
    const tenet = media('Tenet');
    await app.inject({
      method: 'POST',
      url: `/api/lists/${keep.id}/items/actions`,
      payload: { action: 'whitelist', mediaItemIds: [tenet.id], scope: 'list' },
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/lists/${uses.id}/items/actions`,
      payload: { action: 'unwhitelist', mediaItemIds: [tenet.id] },
    });
    expect(res.json().results[0].message).toMatch(/still whitelisted on "Keep"/);
    expect((await items(uses.id)).find((i) => i.media.id === tenet.id)?.status).toBe('whitelisted');
    // Lifting it on the referenced list frees it on the combined one at once.
    await app.inject({
      method: 'POST',
      url: `/api/lists/${keep.id}/items/actions`,
      payload: { action: 'unwhitelist', mediaItemIds: [tenet.id] },
    });
    expect((await items(uses.id)).find((i) => i.media.id === tenet.id)?.status).toBe('active');
  });

  it('deleteMediaItems for the combined list refuses an item whitelisted on a referenced list', async () => {
    const keep = await createList('Keep', group(titleIs('Tenet')));
    const uses = await createList('Uses keep', group(inList(keep.id)));
    const tenet = media('Tenet');
    // Written behind the list's back: still active on the combined list, so only the
    // whitelist check can stop it.
    ctx.db.insert(exclusion).values({ mediaItemId: tenet.id, listId: keep.id }).run();
    const result = await deleteMediaItems(ctx.db, {
      mediaItemIds: [tenet.id],
      listId: uses.id,
      actor: 'test',
      addImportExclusion: false,
    });
    expect(result.results[0]).toMatchObject({
      ok: false,
      message: 'Whitelisted, so it is never deleted',
    });
    expect(requestLog.some((r) => r.method === 'DELETE')).toBe(false);
  });
});

describe('fresh re-check', () => {
  it('evaluates referenced rules with fresh watch data', async () => {
    const unwatched = await createList('Unwatched', group(neverWatched));
    const combined = await createList('Combined', group(inList(unwatched.id)));
    const matrix = media('The Matrix');
    expect(await recheckItem(ctx.db, listRow(combined.id), matrix)).toMatchObject({
      problem: null,
    });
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
    const outcome = await recheckItem(ctx.db, listRow(combined.id), matrix);
    expect(outcome.problem).toMatch(/watched since the last sync/);
  });

  it('counts the referenced lists’ fields for the source check', async () => {
    const unwatched = await createList('Unwatched', group(neverWatched));
    const combined = await createList('Combined', group(inList(unwatched.id)));
    ctx.db.update(service).set({ enabled: false }).where(eq(service.type, 'tautulli')).run();
    const outcome = await recheckItem(ctx.db, listRow(combined.id), media('Inception'));
    expect(outcome.problem).toMatch(/Tautulli is disabled/);
  });

  it('refuses the item when a reference is broken', async () => {
    const tenet = await createList('Tenet', group(titleIs('Tenet')));
    const combined = await createList('Combined', group(inList(tenet.id)));
    // Behind the routes' back (they refuse this): the referenced list is gone.
    ctx.db.delete(list).where(eq(list.id, tenet.id)).run();
    const outcome = await recheckItem(ctx.db, listRow(combined.id), media('Tenet'));
    expect(outcome.problem).toMatch(/refer to other lists that cannot be used.*does not exist/);
  });
});

describe('save-time checks', () => {
  it('rejects a reference to a list of another media type', async () => {
    const shows = await createList('Shows', group(titleIs('Breaking Bad')), {
      mediaType: 'series',
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/lists',
      payload: body('Movies', group(inList(shows.id))),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe(
      '"Shows" is a series list; only lists of the same type can be used',
    );
  });

  it('rejects an unknown list in a preview', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/lists/preview',
      payload: { mediaType: 'movie', rules: group(inList(999)) },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/does not exist \(#999\)/);
  });

  it('rejects a self reference and a loop', async () => {
    const a = await createList('A', group(titleIs('Tenet')));
    const self = await put(a.id, 'A', group(inList(a.id)));
    expect(self.statusCode).toBe(400);
    expect(self.json().message).toBe('A list cannot refer to itself ("A")');

    const b = await createList('B', group(inList(a.id)));
    const loop = await put(a.id, 'A', group(inList(b.id)));
    expect(loop.statusCode).toBe(400);
    expect(loop.json().message).toMatch(/loop: "A" refers back to itself \(through "B"\)/);
  });

  it('rejects an edit down the chain that makes a list using it chain too deep', async () => {
    // A → B → C → D is three references deep: fine.
    const d = await createList('D', group(titleIs('Tenet')));
    const c = await createList('C', group(inList(d.id)));
    const b = await createList('B', group(inList(c.id)));
    await createList('A', group(inList(b.id)));
    const e = await createList('E', group(titleIs('Tenet')));
    // D → E would make A chain four deep.
    const res = await put(d.id, 'D', group(inList(e.id)));
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/^"A": List references can chain at most 3 lists deep/);
    expect(listRow(d.id).rules).toEqual(group(titleIs('Tenet')));
  });

  it('a preview of an edited list knows its id, so a loop back to it is rejected', async () => {
    const b = await createList('B', group(titleIs('Tenet')));
    const a = await createList('A', group(inList(b.id)));
    const res = await app.inject({
      method: 'POST',
      url: '/api/lists/preview',
      payload: { id: b.id, mediaType: 'movie', rules: group(inList(a.id)) },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/loop: "B" refers back to itself \(through "A"\)/);
    const self = await app.inject({
      method: 'POST',
      url: '/api/lists/preview',
      payload: { id: b.id, mediaType: 'movie', rules: group(inList(b.id)) },
    });
    expect(self.statusCode).toBe(400);
  });

  it('refuses to delete a list other lists use, naming them', async () => {
    const a = await createList('A', group(titleIs('Tenet')));
    await createList('Uses A', group(inList(a.id)));
    const res = await app.inject({ method: 'DELETE', url: `/api/lists/${a.id}` });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe(
      'This list is used in the rules of "Uses A"; remove it from there first',
    );
    expect(listRow(a.id)).toBeDefined();
  });

  it('refuses to change the media type of a list other lists use', async () => {
    const a = await createList('A', group(titleIs('Tenet')));
    await createList('Uses A', group(inList(a.id)));
    const res = await put(a.id, 'A', group(titleIs('Tenet')), { mediaType: 'series' });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/other lists use this one in their rules: "Uses A"/);
    expect(listRow(a.id).mediaType).toBe('movie');
  });
});

describe('auto-delete through list references', () => {
  const DAY = 86_400_000;
  const makeDue = (listId: number) =>
    ctx.db
      .update(listItem)
      .set({
        addedAt: new Date(Date.now() - 10 * DAY).toISOString(),
        deleteAt: new Date(Date.now() - 3600_000).toISOString(),
      })
      .where(and(eq(listItem.listId, listId), eq(listItem.status, 'active')))
      .run();
  const auto = { actionConfig: { autoDelete: true, deleteAfterDays: 7 } };
  const deletes = () => requestLog.filter((r) => r.method === 'DELETE');
  const errorFor = (mediaItemId: number) =>
    ctx.db
      .select()
      .from(actionLog)
      .all()
      .find((l) => l.mediaItemId === mediaItemId && !l.success)?.details?.error;

  beforeEach(async () => {
    // A successful sync job, so auto-delete is not paused.
    await ctx.scheduler.trigger('sync', 'manual', { force: false });
    requestLog.length = 0;
  });

  it('refuses "not in" a Plex-scoped list while Plex is disabled', async () => {
    // With Plex disabled, a sync leaves items without a Plex section: every item looks outside
    // "Kids", and "not in Kids" would match the Kids movies themselves.
    ctx.db.update(service).set({ enabled: false }).where(eq(service.type, 'plex')).run();
    await ctx.scheduler.trigger('sync', 'manual', { force: false });
    expect(media('Inception').plexSectionId).toBeNull();
    const kids = await createList('Kids', group(titleIs('Inception')), {
      scope: { plexSectionIds: ['1'] },
    });
    const old = { kind: 'condition', field: 'arr.added', op: 'olderThanDays', value: 180 };
    const leaving = await createList('Leaving', group(old, notInList(kids.id)), auto);
    expect(await titles(leaving.id)).toContain('Inception');
    makeDue(leaving.id);
    setSettings(ctx.db, { 'deletion.dryRun': false });
    requestLog.length = 0;
    const stats = await runAutoDelete(ctx.db);
    expect(stats.deleted).toBe(0);
    expect(deletes()).toHaveLength(0);
    expect(errorFor(media('Inception').id)).toBe(
      'A list the rules refer to is limited to Plex libraries but Plex is disabled, so it cannot be re-checked; it was skipped',
    );
  });

  it('refuses when a referenced list is edited during the run', async () => {
    const keep = await createList('Keep', group(titleIs('Inception')));
    const leaving = await createList('Leaving', group(titleIs('Tenet'), notInList(keep.id)), {
      actionConfig: { autoDelete: true, deleteAfterDays: 7, stickyItems: true },
    });
    expect(await titles(leaving.id)).toEqual(['Tenet']);
    makeDue(leaving.id);
    setSettings(ctx.db, { 'deletion.dryRun': false });
    // Radarr's identity check before the DELETE: "Keep" now includes Tenet.
    server.use(
      http.get(`${f.RADARR_URL}/api/v3/movie/:id`, async () => {
        await put(keep.id, 'Keep', anyOf(titleIs('Inception'), titleIs('Tenet')));
        return undefined;
      }),
    );
    requestLog.length = 0;
    const stats = await runAutoDelete(ctx.db);
    expect(stats.deleted).toBe(0);
    expect(deletes()).toHaveLength(0);
    expect(errorFor(media('Tenet').id)).toBe(
      "A list this list's rules use was edited during the run",
    );
  });
});
