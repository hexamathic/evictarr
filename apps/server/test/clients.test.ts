import { beforeEach, describe, expect, it } from 'vitest';
import { delay, http, HttpResponse } from 'msw';
import {
  IntegrationError,
  PlexClient,
  RadarrClient,
  SeerrClient,
  SonarrClient,
  TautulliClient,
  testConnection,
} from '../src/integrations/index.js';
import { describeFetchError } from '../src/integrations/http.js';
import { server } from './msw/server.js';
import * as f from './msw/fixtures.js';
import {
  plexHandlers,
  radarrHandlers,
  requestLog,
  seerrHandlers,
  sonarrHandlers,
  tautulliHandlers,
} from './msw/handlers.js';

beforeEach(() => {
  requestLog.length = 0;
});

describe('SonarrClient', () => {
  beforeEach(() => server.use(...sonarrHandlers()));

  it('sends the API key header and parses series', async () => {
    const client = new SonarrClient({ url: `${f.SONARR_URL}/`, apiKey: f.SONARR_KEY });
    const series = await client.getSeries();
    expect(series).toHaveLength(3);
    expect(series[0]).toMatchObject({ title: 'Breaking Bad', tvdbId: 81189 });
    expect(series[0]?.statistics?.sizeOnDisk).toBe(150_000_000_000);
    expect(requestLog[0]?.headers.get('x-api-key')).toBe(f.SONARR_KEY);
    // Trailing slash in the configured URL is handled.
    expect(requestLog[0]?.url).toBe(`${f.SONARR_URL}/api/v3/series`);
  });

  it('reads tags and quality profiles', async () => {
    const client = new SonarrClient({ url: f.SONARR_URL, apiKey: f.SONARR_KEY });
    expect(await client.getTags()).toEqual(f.arrTags);
    expect((await client.getQualityProfiles()).map((p) => p.name)).toEqual([
      'HD-1080p',
      'Ultra-HD',
    ]);
  });

  it('maps 401 to an IntegrationError with a hint', async () => {
    const client = new SonarrClient({ url: f.SONARR_URL, apiKey: 'wrong' });
    await expect(client.getSeries()).rejects.toThrow(IntegrationError);
    await expect(client.getSeries()).rejects.toThrow(/HTTP 401 \(check the API key/);
  });
});

describe('RadarrClient', () => {
  it('parses movies including files and ratings', async () => {
    server.use(...radarrHandlers());
    const movies = await new RadarrClient({ url: f.RADARR_URL, apiKey: f.RADARR_KEY }).getMovies();
    expect(movies).toHaveLength(5);
    expect(movies[0]).toMatchObject({ tmdbId: 27205, hasFile: true, sizeOnDisk: 12_000_000_000 });
    expect(movies[0]?.movieFile?.path).toContain('Inception');
  });

  it('rejects responses with an unexpected shape', async () => {
    server.use(
      http.get(`${f.RADARR_URL}/api/v3/movie`, () => HttpResponse.json({ not: 'a list' })),
    );
    await expect(
      new RadarrClient({ url: f.RADARR_URL, apiKey: f.RADARR_KEY }).getMovies(),
    ).rejects.toThrow(/Unexpected response from Radarr/);
  });

  it('reports non-JSON responses (wrong URL)', async () => {
    server.use(
      http.get(`${f.RADARR_URL}/api/v3/movie`, () => HttpResponse.text('<html>login</html>')),
    );
    await expect(
      new RadarrClient({ url: f.RADARR_URL, apiKey: f.RADARR_KEY }).getMovies(),
    ).rejects.toThrow(/did not return JSON/);
  });
});

describe('TautulliClient', () => {
  beforeEach(() => server.use(...tautulliHandlers()));

  it('passes the apikey as a query param and parses libraries', async () => {
    const libs = await new TautulliClient({
      url: f.TAUTULLI_URL,
      apiKey: f.TAUTULLI_KEY,
    }).getLibraries();
    expect(libs.map((l) => l.section_id)).toEqual([1, 2]);
    const url = new URL(requestLog[0]!.url);
    expect(url.searchParams.get('apikey')).toBe(f.TAUTULLI_KEY);
    expect(url.searchParams.get('cmd')).toBe('get_libraries');
  });

  it('pages through get_library_media_info and normalises numbers', async () => {
    const client = new TautulliClient({ url: f.TAUTULLI_URL, apiKey: f.TAUTULLI_KEY, pageSize: 2 });
    const rows = await client.getLibraryMediaInfo(1);
    expect(rows.map((r) => r.rating_key)).toEqual(['101', '102', '103']);
    expect(rows[0]?.play_count).toBe(3);
    expect(rows[1]?.year).toBe(1999);
    expect(rows[2]?.last_played).toBeNull();
    const starts = requestLog.map((r) => new URL(r.url).searchParams.get('start'));
    expect(starts).toEqual(['0', '2']);
  });

  it('refreshes the library cache on the first page only, with the longer timeout', async () => {
    server.use(
      http.get(`${f.TAUTULLI_URL}/api/v2`, async ({ request }) => {
        // The refreshing request is slower than the normal timeout.
        if (new URL(request.url).searchParams.get('refresh') === 'true') await delay(150);
        return undefined;
      }),
    );
    const client = new TautulliClient({
      url: f.TAUTULLI_URL,
      apiKey: f.TAUTULLI_KEY,
      pageSize: 2,
      timeoutMs: 100,
      refreshTimeoutMs: 2000,
    });
    const rows = await client.getLibraryMediaInfo(1, { refresh: true });
    expect(rows).toHaveLength(3);
    const q = requestLog.map((r) => new URL(r.url).searchParams);
    expect(q.map((p) => [p.get('start'), p.get('refresh')])).toEqual([
      ['0', 'true'],
      ['2', null],
    ]);
  });

  it('finds plays by exact title, for plays under an older ratingKey', async () => {
    const d = (n: number) => 1_700_000_000 + n;
    const history = (rows: Record<string, unknown>[]) =>
      http.get(`${f.TAUTULLI_URL}/api/v2`, ({ request }) => {
        requestLog.push(request.clone());
        const q = new URL(request.url).searchParams;
        const start = Number(q.get('start'));
        const page = rows.slice(start, start + Number(q.get('length')));
        return HttpResponse.json({
          response: { result: 'success', data: { recordsFiltered: rows.length, data: page } },
        });
      });
    const client = new TautulliClient({ url: f.TAUTULLI_URL, apiKey: f.TAUTULLI_KEY, pageSize: 2 });

    server.use(
      history([
        { date: d(9), grandparent_title: 'The Rookie: Feds', title: 'Ep' },
        { date: d(8), grandparent_title: 'The Rookie', title: 'Ep' },
        { date: d(7), grandparent_title: 'THE ROOKIE', title: 'Ep' },
        { date: d(6), grandparent_title: null, title: 'The Rookie' },
        { date: d(5), grandparent_title: 'The Rookie', title: 'Ep' },
      ]),
    );
    expect(await client.getTitleHistory('The Rookie', 'series', 2018)).toEqual({
      plays: 3,
      lastPlayed: d(8),
    });
    const q = requestLog.map((r) => new URL(r.url).searchParams);
    expect(q[0]?.get('search')).toBe('The Rookie');
    expect(q[0]?.get('media_type')).toBe('episode');
    expect(q.map((p) => p.get('start'))).toEqual(['0', '2', '4']);

    requestLog.length = 0;
    server.use(
      history([
        { date: d(3), title: 'Dune', year: 1984 },
        { date: d(2), title: 'Dune', year: null },
        { date: d(1), title: 'Dune', year: 2021 },
      ]),
    );
    expect(await client.getTitleHistory('Dune', 'movie', 2021)).toEqual({
      plays: 2,
      lastPlayed: d(2),
    });
    expect(new URL(requestLog[0]!.url).searchParams.get('media_type')).toBe('movie');

    // Page cap: a lower bound on plays, but the newest play is still found.
    server.use(history(Array.from({ length: 6 }, (_, i) => ({ date: d(100 - i), title: 'X' }))));
    expect(await client.getTitleHistory('X', 'movie', null, 2)).toEqual({
      plays: 4,
      lastPlayed: d(100),
    });
  });

  it('reads the newest play and the play count of one item', async () => {
    const client = new TautulliClient({ url: f.TAUTULLI_URL, apiKey: f.TAUTULLI_KEY });
    expect(await client.getItemHistory('101', 'movie')).toEqual({
      lastPlayed: Date.parse('2024-06-15T21:00:00Z') / 1000,
      plays: 3,
    });
    expect(await client.getItemHistory('201', 'series')).toMatchObject({ plays: 1 });
    expect(await client.getItemHistory('102', 'movie')).toEqual({ lastPlayed: null, plays: 0 });
    const q = requestLog.map((r) => new URL(r.url).searchParams);
    expect(q[0]?.get('cmd')).toBe('get_history');
    expect(q[0]?.get('rating_key')).toBe('101');
    expect(q[0]?.get('order_column')).toBe('date');
    expect(q[0]?.get('order_dir')).toBe('desc');
    // Shows: every episode, by the show's key.
    expect(q[1]?.get('grandparent_rating_key')).toBe('201');
    expect(q[1]?.has('rating_key')).toBe(false);
  });

  it('turns a Tautulli error envelope into an IntegrationError', async () => {
    server.use(
      http.get(`${f.TAUTULLI_URL}/api/v2`, () =>
        HttpResponse.json({ response: { result: 'error', message: 'Bad section_id', data: {} } }),
      ),
    );
    await expect(
      new TautulliClient({ url: f.TAUTULLI_URL, apiKey: f.TAUTULLI_KEY }).getLibraryMediaInfo(9),
    ).rejects.toThrow(/Bad section_id/);
  });
});

describe('PlexClient', () => {
  beforeEach(() => server.use(...plexHandlers()));

  it('sends the token header and returns movie/show sections only', async () => {
    const sections = await new PlexClient({ url: f.PLEX_URL, apiKey: f.PLEX_TOKEN }).getSections();
    expect(sections.map((s) => s.title)).toEqual(['Movies', 'TV Shows']);
    expect(requestLog[0]?.headers.get('x-plex-token')).toBe(f.PLEX_TOKEN);
    expect(requestLog[0]?.headers.get('accept')).toBe('application/json');
  });

  it('pages through section items and requests GUIDs', async () => {
    const client = new PlexClient({ url: f.PLEX_URL, apiKey: f.PLEX_TOKEN, pageSize: 3 });
    const items = await client.getSectionItems('1');
    expect(items.map((i) => i.ratingKey)).toEqual(['101', '102', '103', '104']);
    const q = requestLog.map((r) => new URL(r.url).searchParams);
    expect(q.map((p) => p.get('X-Plex-Container-Start'))).toEqual(['0', '3']);
    expect(q[0]?.get('includeGuids')).toBe('1');
  });

  it('fetches one item by ratingKey, or null when Plex no longer has it', async () => {
    const client = new PlexClient({ url: f.PLEX_URL, apiKey: f.PLEX_TOKEN });
    expect(await client.getMetadata('101')).toMatchObject({ title: 'Inception', viewCount: 2 });
    expect(await client.getMetadata('999')).toBeNull();
    expect(new URL(requestLog[0]!.url).pathname).toBe('/library/metadata/101');
  });

  it('fetches thumbnails through the transcoder', async () => {
    const res = await new PlexClient({ url: f.PLEX_URL, apiKey: f.PLEX_TOKEN }).getThumb(
      '/library/metadata/101/thumb/1',
    );
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(new URL(requestLog[0]!.url).searchParams.get('url')).toBe(
      '/library/metadata/101/thumb/1',
    );
  });
});

describe('SeerrClient', () => {
  const client = () => new SeerrClient({ url: f.SEERR_URL, apiKey: f.SEERR_KEY });

  it('reads every request page by page, oldest first, with the key header', async () => {
    const many = Array.from({ length: 1203 }, (_, i) => ({
      ...f.seerrRequests[0]!,
      id: i + 1,
      media: { ...f.seerrRequests[0]!.media, id: i + 1 },
    }));
    server.use(...seerrHandlers(f.SEERR_URL, f.SEERR_KEY, many));
    const pages: number[] = [];
    const requests = await client().getRequests(() => pages.push(1));
    expect(requests).toHaveLength(1203);
    expect(pages).toHaveLength(3);
    const urls = requestLog.map((r) => new URL(r.url));
    expect(urls.map((u) => u.searchParams.get('skip'))).toEqual(['0', '500', '1000']);
    expect(urls[0]!.searchParams.get('take')).toBe('500');
    expect(urls[0]!.searchParams.get('filter')).toBe('all');
    expect(urls[0]!.searchParams.get('sortDirection')).toBe('asc');
    expect(requestLog.every((r) => r.headers.get('x-api-key') === f.SEERR_KEY)).toBe(true);
  });

  it('parses requests with users and media ids', async () => {
    server.use(...seerrHandlers());
    const [first] = await client().getRequests();
    expect(first).toMatchObject({
      id: 1,
      status: 5,
      is4k: false,
      media: { id: 10, tmdbId: 27205, externalServiceId: 1, externalServiceId4k: 7 },
      requestedBy: { id: 1, displayName: 'Alice' },
    });
  });

  it('asks Seerr to run its availability sync, reading only the job id and name', async () => {
    const state = { jobRuns: [] as string[] };
    server.use(...seerrHandlers(f.SEERR_URL, f.SEERR_KEY, f.seerrRequests, state));
    expect(await client().runAvailabilitySync()).toEqual({
      id: 'availability-sync',
      name: 'Media Availability Sync',
    });
    expect(state.jobRuns).toEqual(['availability-sync']);
    const [req] = requestLog;
    expect(req!.method).toBe('POST');
    expect(new URL(req!.url).pathname).toBe('/api/v1/settings/jobs/availability-sync/run');
    expect(req!.headers.get('x-api-key')).toBe(f.SEERR_KEY);
  });

  it('accepts an odd or empty answer from the job endpoint', async () => {
    server.use(
      http.post(`${f.SEERR_URL}/api/v1/settings/jobs/:id/run`, () => new HttpResponse(null)),
    );
    expect(await client().runAvailabilitySync()).toEqual({ id: 'availability-sync', name: null });
  });

  it('reports a fork without the job as a 404', async () => {
    server.use(
      http.post(`${f.SEERR_URL}/api/v1/settings/jobs/:id/run`, () =>
        HttpResponse.json({ message: 'Job not found.' }, { status: 404 }),
      ),
    );
    await expect(client().runAvailabilitySync()).rejects.toMatchObject({ status: 404 });
  });

  it('never puts the key into an error', async () => {
    server.use(...seerrHandlers());
    const bad = new SeerrClient({ url: f.SEERR_URL, apiKey: 'wrong-seerr-key' });
    const err = await bad.getRequests().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IntegrationError);
    expect((err as Error).message).toMatch(/Seerr returned HTTP 401/);
    expect((err as Error).message).not.toContain('wrong-seerr-key');
  });
});

describe('testConnection', () => {
  beforeEach(() =>
    server.use(...sonarrHandlers(), ...radarrHandlers(), ...tautulliHandlers(), ...plexHandlers()),
  );

  it('reports versions on success', async () => {
    await expect(
      testConnection('sonarr', { url: f.SONARR_URL, apiKey: f.SONARR_KEY }),
    ).resolves.toEqual({
      ok: true,
      message: 'Sonarr 4.0.10.2544',
      version: '4.0.10.2544',
    });
    await expect(
      testConnection('tautulli', { url: f.TAUTULLI_URL, apiKey: f.TAUTULLI_KEY }),
    ).resolves.toMatchObject({ ok: true, message: 'Tautulli v2.14.6' });
    await expect(
      testConnection('plex', { url: f.PLEX_URL, apiKey: f.PLEX_TOKEN }),
    ).resolves.toMatchObject({
      ok: true,
      message: 'Plex Media Server 1.41.3.9314-a0bfb8370 (TestPlex)',
    });
  });

  it('checks the Seerr key too, since its status endpoint is public', async () => {
    server.use(...seerrHandlers());
    await expect(
      testConnection('seerr', { url: f.SEERR_URL, apiKey: f.SEERR_KEY }),
    ).resolves.toEqual({ ok: true, message: 'Seerr 2.7.3', version: '2.7.3' });
    const bad = await testConnection('seerr', { url: f.SEERR_URL, apiKey: 'nope-key' });
    expect(bad).toMatchObject({ ok: false, message: expect.stringMatching(/401/) });
    expect(bad.message).not.toContain('nope-key');
  });

  it('detects a Radarr URL configured as Sonarr', async () => {
    const r = await testConnection('sonarr', { url: f.RADARR_URL, apiKey: f.RADARR_KEY });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/points to Radarr/) });
  });

  it('never throws, and reports auth failures', async () => {
    const r = await testConnection('plex', { url: f.PLEX_URL, apiKey: 'bad' });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/401/);
  });

  it('reports network errors without leaking the key', async () => {
    server.use(http.get(`${f.SONARR_URL}/api/v3/system/status`, () => HttpResponse.error()));
    const r = await testConnection('sonarr', { url: f.SONARR_URL, apiKey: f.SONARR_KEY });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Could not reach Sonarr at http:\/\/sonarr.test:8989/);
    expect(r.message).not.toContain(f.SONARR_KEY);
  });
});

describe('MSW safety net', () => {
  it('fails requests that have no handler instead of hitting the network', async () => {
    await expect(fetch('http://real-sonarr.invalid/api/v3/series')).rejects.toThrow();
  });
});

describe('URLs', () => {
  it('calls Tautulli at exactly /api/v2 (no trailing slash)', async () => {
    server.use(...tautulliHandlers());
    await new TautulliClient({ url: `${f.TAUTULLI_URL}/`, apiKey: f.TAUTULLI_KEY }).getInfo();
    expect(new URL(requestLog.at(-1)!.url).pathname).toBe('/api/v2');
  });
});

describe('HttpClient safety', () => {
  it('does not follow redirects, so keys and deletes never go elsewhere', async () => {
    server.use(
      http.get(`${f.SONARR_URL}/api/v3/series`, () =>
        HttpResponse.text('', {
          status: 307,
          headers: { Location: 'http://evil.test/api/v3/series' },
        }),
      ),
    );
    const client = new SonarrClient({ url: f.SONARR_URL, apiKey: f.SONARR_KEY });
    await expect(client.getSeries()).rejects.toThrow(
      'Sonarr redirected to http://evil.test; enter the final URL instead',
    );
    // Had it followed, MSW would have failed on the unmocked evil.test request instead.
  });

  it('never puts URLs (with the Tautulli apikey) into network error messages', () => {
    const err = new TypeError(
      `Request cannot be constructed from a URL that includes credentials: http://u:p@t.test/api/v2?apikey=${f.TAUTULLI_KEY}&cmd=x`,
    );
    const msg = describeFetchError(err);
    expect(msg).not.toContain(f.TAUTULLI_KEY);
    expect(msg).toContain('<url>');
  });
});
