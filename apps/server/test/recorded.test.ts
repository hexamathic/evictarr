/**
 * The real clients and a full sync against responses recorded from real Plex, Tautulli, Sonarr
 * and Radarr (test/msw/recorded.ts). The expected values follow the dev stack's catalogue
 * (scripts/dev-stack/catalogue.ts); "days ago" is relative to when the responses were recorded.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/context.js';
import { mediaItem, service } from '../src/db/schema.js';
import {
  IntegrationError,
  PlexClient,
  RadarrClient,
  SonarrClient,
  TautulliClient,
  testConnection,
} from '../src/integrations/index.js';
import { createService } from '../src/services/service-repo.js';
import { runSync } from '../src/sync/sync-job.js';
import { createTestContext } from './helpers.js';
import { RECORDED, loadRecorded, recordedHandlers } from './msw/recorded.js';
import { server } from './msw/server.js';

let ctx: AppContext;

const recordedAt = Date.parse(loadRecorded('plex').recordedAt);
const daysAgo = (date: Date | string | null | undefined) =>
  date ? Math.round((recordedAt - new Date(date).getTime()) / 86_400_000) : null;

const conn = (name: keyof typeof RECORDED) => ({
  url: RECORDED[name].url,
  apiKey: RECORDED[name].key,
});

beforeEach(() => {
  ctx = createTestContext();
  server.use(...recordedHandlers());
});

describe('recorded responses: connection tests', () => {
  it.each([
    ['plex', 'plex'],
    ['tautulli', 'tautulli'],
    ['sonarr', 'sonarr'],
    ['radarr', 'radarr'],
    ['radarr', 'radarr-4k'],
  ] as const)('%s (%s) connects and reports the recorded version', async (type, name) => {
    const result = await testConnection(type, conn(name));
    expect(result).toMatchObject({ ok: true });
    expect(result.version).toBe(loadRecorded(name).version);
  });

  it.each([
    ['plex', 'plex'],
    ['tautulli', 'tautulli'],
    ['sonarr', 'sonarr'],
    ['radarr', 'radarr'],
  ] as const)('%s with a wrong key fails with the real 401', async (type, name) => {
    const result = await testConnection(type, { url: RECORDED[name].url, apiKey: 'nope' });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/401/);
    expect(result.message).not.toContain('nope');
  });
});

describe('recorded responses: single items', () => {
  it('reads a movie and a series by id, and a missing id is a 404', async () => {
    const radarr = new RadarrClient(conn('radarr'));
    // The recorder looks up the first movie with a file (Oppenheimer has none).
    const withFile = (await radarr.getMovies()).find((m) => m.hasFile)!;
    expect(await radarr.getMovie(withFile.id)).toMatchObject({ id: withFile.id, hasFile: true });
    await expect(radarr.getMovie(999999)).rejects.toMatchObject({ status: 404 });
    const sonarr = new SonarrClient(conn('sonarr'));
    const series = (await sonarr.getSeries()).find(
      (s) => (s.statistics?.episodeFileCount ?? 0) > 0,
    )!;
    expect(await sonarr.getSeriesById(series.id)).toMatchObject({ id: series.id });
    await expect(sonarr.getSeriesById(999999)).rejects.toBeInstanceOf(IntegrationError);
  });

  it('Plex metadata for the re-check, and null for a missing item', async () => {
    const plex = new PlexClient(conn('plex'));
    const keys = new Map<string, string[]>();
    for (const s of await plex.getSections()) {
      for (const item of await plex.getSectionItems(s.key)) {
        keys.set(item.title, [...(keys.get(item.title) ?? []), item.ratingKey]);
      }
    }
    // Plex keeps view state per title: both Interstellar copies show the latest play.
    for (const key of keys.get('Interstellar')!) {
      const item = await plex.getMetadata(key);
      expect(item?.viewCount).toBe(2);
      expect(daysAgo(new Date(item!.lastViewedAt! * 1000))).toBe(5);
    }
    const arrival = await plex.getMetadata(keys.get('Arrival')![0]!);
    expect(arrival?.viewCount ?? 0).toBe(0);
    expect(await plex.getMetadata('999999')).toBeNull();
  });

  it('Tautulli history per movie copy and per show', async () => {
    const plex = new PlexClient(conn('plex'));
    const taut = new TautulliClient(conn('tautulli'));
    const found: Record<string, { plays: number; days: number | null }[]> = {};
    for (const s of await plex.getSections()) {
      for (const item of await plex.getSectionItems(s.key)) {
        const h = await taut.getItemHistory(item.ratingKey, s.type === 'show' ? 'series' : 'movie');
        const days = h.lastPlayed ? daysAgo(new Date(h.lastPlayed * 1000)) : null;
        (found[item.title] ??= []).push({ plays: h.plays, days });
      }
    }
    expect(found['Breaking Bad']).toEqual([{ plays: 3, days: 20 }]);
    expect(found['Severance']).toEqual([{ plays: 0, days: null }]);
    // Unlike Plex, Tautulli counts each copy on its own.
    expect(found['Interstellar']).toEqual(
      expect.arrayContaining([
        { plays: 2, days: 3 },
        { plays: 1, days: 250 },
      ]),
    );
  });
});

describe('recorded responses: full sync', () => {
  it('matches the catalogue', async () => {
    const add = (type: 'plex' | 'tautulli' | 'sonarr' | 'radarr', name: keyof typeof RECORDED) =>
      createService(ctx.db, { type, name, ...conn(name), enabled: true });
    add('plex', 'plex');
    add('tautulli', 'tautulli');
    add('sonarr', 'sonarr');
    add('radarr', 'radarr');
    add('radarr', 'radarr-4k');

    const stats = await runSync(ctx.db);
    expect(stats).toMatchObject({
      plexItems: 17,
      arrItems: 20,
      matched: 16,
      unmatched: 1,
      ambiguous: 0,
      arrOnly: 2,
      warnings: [],
    });

    // [title, instance, Plex library, match, Plex views, Plex days ago, Tautulli plays, days ago]
    const instance = new Map([
      [3, 'sonarr'],
      [4, 'radarr'],
      [5, 'radarr-4k'],
    ]);
    const table = ctx.db
      .select()
      .from(mediaItem)
      .all()
      .map((r) => [
        r.title,
        r.arrServiceId ? instance.get(r.arrServiceId) : null,
        r.plexLibraryTitle,
        r.matchStatus,
        r.plexViewCount,
        daysAgo(r.plexLastViewedAt),
        r.tautulliPlayCount,
        daysAgo(r.tautulliLastPlayed),
      ])
      .sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`));
    // prettier-ignore
    expect(table).toEqual([
      ['Arrival', 'radarr', 'Movies', 'matched', null, null, 0, null],
      ['Blade Runner 2049', 'radarr', 'Movies', 'matched', null, null, 1, 200],
      ['Breaking Bad', 'sonarr', 'TV Shows', 'matched', 2, 499, 3, 20],
      ['Chernobyl', 'sonarr', 'TV Shows', 'matched', 3, 298, 3, 298],
      ['Dune', 'radarr-4k', 'Movies 4K', 'matched', null, null, 0, null],
      ['Evictarr Home Video', null, 'Movies', 'unmatched', null, null, 0, null],
      ['Heat', 'radarr', 'Movies', 'matched', null, null, 0, null],
      // Same title in two instances: the file path picks the instance. Plex shares view state.
      ['Inception', 'radarr', 'Movies', 'matched', 1, 400, 2, 30],
      ['Inception', 'radarr-4k', 'Movies 4K', 'matched', 1, 400, 0, null],
      ['Interstellar', 'radarr', 'Movies', 'matched', 2, 5, 2, 3],
      ['Interstellar', 'radarr-4k', 'Movies 4K', 'matched', 2, 5, 1, 250],
      // Plex only has the admin's play; Tautulli has every user's.
      ['Mad Max: Fury Road', 'radarr', 'Movies', 'matched', 1, 90, 3, 45],
      ['Parasite', 'radarr', 'Movies', 'matched', null, null, 0, null],
      ['Severance', 'sonarr', 'TV Shows', 'matched', null, null, 0, null],
      // In Radarr/Sonarr with files, in no Plex library.
      ['Tenet', 'radarr', null, 'arr_only', null, null, null, null],
      ['The Matrix', 'radarr', 'Movies', 'matched', 1, 720, 1, 720],
      ['The Office (US)', 'sonarr', 'TV Shows', 'matched', null, null, 1, 10],
      ['The Prestige', 'radarr', 'Movies', 'matched', 1, 1, 1, 1],
      ['The Wire', 'sonarr', null, 'arr_only', null, null, null, null],
    ]);

    // Links (media/links.ts) need the UI slugs and Plex's machine identifier.
    const slug = (title: string) =>
      ctx.db
        .select()
        .from(mediaItem)
        .all()
        .find((r) => r.title === title)?.facts.titleSlug;
    expect(slug('Breaking Bad')).toBe('breaking-bad');
    expect(slug('Tenet')).toMatch(/^\d+$/);
    const plex = ctx.db
      .select()
      .from(service)
      .all()
      .find((s) => s.type === 'plex');
    expect(plex?.settings?.machineIdentifier).toEqual(expect.any(String));
  });
});
