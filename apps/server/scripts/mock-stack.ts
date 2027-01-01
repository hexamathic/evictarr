/**
 * A fake Plex / Tautulli / Sonarr / Radarr / Seerr stack for trying Evictarr locally without real
 * servers. Serves the test fixtures over HTTP. Sonarr/Radarr DELETE /series/:id and /movie/:id are
 * simulated in memory (the item disappears until the mock restarts); nothing touches disk. Seerr
 * answers POST /api/v1/settings/jobs/availability-sync/run (it only logs it) and changes nothing.
 * Every other non-GET method gets 405. A webhook receiver on
 * BASE+5 accepts POST /hook/<anything> and lists what it received at GET /received, for trying
 * notifications. Seerr is on BASE+6.
 *
 *   pnpm dev:mock        then add the services printed below in Settings -> Services
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import * as f from '../test/msw/fixtures.js';

const generated = Number(process.env.MOCK_ITEMS ?? 0);
/**
 * Plex on BASE, Tautulli +1, Sonarr +2, Radarr +3, Radarr 4K +4, webhook +5, Seerr +6. e2e uses
 * 7491.
 */
const BASE = Number(process.env.MOCK_PORT_BASE ?? 7481);

/** Optional extra generated movies (MOCK_ITEMS=5000) to try the virtualised table. */
function extraMovies() {
  const plex: unknown[] = [];
  const radarr: unknown[] = [];
  const tautulli: unknown[] = [];
  const now = Math.floor(Date.now() / 1000);
  for (let i = 0; i < generated; i++) {
    const tmdb = 900000 + i;
    const title = `Generated Movie ${String(i + 1).padStart(5, '0')}`;
    const added = now - (i % 900) * 86400;
    plex.push({
      ratingKey: String(10000 + i),
      type: 'movie',
      title,
      year: 1980 + (i % 45),
      thumb: `/library/metadata/${10000 + i}/thumb/1`,
      addedAt: added,
      Guid: [{ id: `tmdb://${tmdb}` }],
      Media: [
        {
          Part: [{ file: `/data/media/movies/${title}/${title}.mkv`, size: (1 + (i % 40)) * 1e9 }],
        },
      ],
    });
    if (i % 10 !== 0) {
      radarr.push({
        id: 1000 + i,
        title,
        tmdbId: tmdb,
        path: `/movies/${title}`,
        hasFile: true,
        sizeOnDisk: (1 + (i % 40)) * 1e9,
        added: new Date(added * 1000).toISOString(),
      });
    }
    // Watched at some point between being added and now (never for every third item).
    const watched = added + Math.floor(((now - added) * ((i * 7) % 10)) / 10);
    tautulli.push({
      rating_key: String(10000 + i),
      last_played: i % 3 === 0 ? null : watched,
      play_count: i % 3 === 0 ? 0 : 1 + (i % 7),
    });
  }
  return { plex, radarr, tautulli };
}
const extra = extraMovies();

type Handler = (url: URL, req: IncomingMessage) => unknown;

/** Per-port in-memory item lists that DELETE removes from. */
const deletes: Record<number, { kind: 'series' | 'movie'; items: unknown[] }> = {};
/** Per-port POST handlers (Seerr's job runs): [status, body]. */
const posts: Record<number, (url: URL) => [number, unknown]> = {};

function serve(
  name: string,
  port: number,
  auth: (url: URL, req: IncomingMessage) => boolean,
  routes: Record<string, Handler>,
) {
  createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    const send = (status: number, body: unknown, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    const del = deletes[port];
    if (req.method === 'DELETE' && del) {
      if (!auth(url, req)) return send(401, { error: 'Unauthorized' });
      const m = new RegExp(`^/api/v3/${del.kind}/(\\d+)$`).exec(url.pathname);
      const idx = m ? del.items.findIndex((i) => (i as { id: number }).id === Number(m[1])) : -1;
      if (idx < 0) return send(404, { message: 'NotFound' });
      const [gone] = del.items.splice(idx, 1);
      console.log(
        `${name}: simulated delete of "${(gone as { title: string }).title}" (${url.search})`,
      );
      return send(200, {});
    }
    const post = posts[port];
    if (req.method === 'POST' && post) {
      if (!auth(url, req)) return send(401, { error: 'Unauthorized' });
      const [status, body] = post(url);
      return send(status, body);
    }
    if (req.method !== 'GET')
      return send(405, { error: 'mock stack only supports GET, simulated deletes and Seerr jobs' });
    if (!auth(url, req)) return send(401, { error: 'Unauthorized' });
    const route = Object.keys(routes).find((r) => new RegExp(`^${r}$`).test(url.pathname));
    if (!route) return send(404, { error: `no mock for ${url.pathname}` });
    const body = routes[route]!(url, req);
    if (body === null) return send(404, { message: 'NotFound' });
    if (typeof body === 'string' && body.startsWith('<svg'))
      return send(200, body, 'image/svg+xml');
    return send(200, body);
  }).listen(port, () => console.log(`${name.padEnd(10)} http://localhost:${port}`));
}

const page = <T>(all: T[], url: URL, startKey: string, sizeKey: string) => {
  const start = Number(url.searchParams.get(startKey) ?? 0);
  const size = Number(url.searchParams.get(sizeKey) ?? all.length);
  return all.slice(start, start + size);
};

const poster = (seed: string) => {
  const hue = [...seed].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="hsl(${hue} 45% 35%)"/><text x="100" y="160" font-size="28" text-anchor="middle" fill="white" font-family="sans-serif">${seed.replace(/\D/g, '').slice(-5)}</text></svg>`;
};

const sections: Record<string, unknown[]> = {
  '1': [...f.plexMovies, ...extra.plex],
  '2': f.plexShows,
};
serve('Plex', BASE, (_u, r) => r.headers['x-plex-token'] === f.PLEX_TOKEN, {
  '/': () => f.plexServerRoot,
  '/library/sections': () => f.plexSections,
  '/library/sections/(\\d+)/all': (url) => {
    const all = sections[url.pathname.split('/')[3]!] ?? [];
    const items = page(all, url, 'X-Plex-Container-Start', 'X-Plex-Container-Size');
    return { MediaContainer: { size: items.length, totalSize: all.length, Metadata: items } };
  },
  '/library/metadata/(\\d+)': (url) => {
    const key = url.pathname.split('/').pop();
    const item = Object.values(sections)
      .flat()
      .find((m) => (m as { ratingKey: string }).ratingKey === key);
    return item ? { MediaContainer: { size: 1, Metadata: [item] } } : null;
  },
  '/photo/:/transcode': (url) => poster(url.searchParams.get('url') ?? ''),
});

const mediaInfo: Record<string, unknown[]> = {
  '1': [...f.tautulliMediaInfo['1']!, ...extra.tautulli],
  '2': f.tautulliMediaInfo['2']!,
};
serve('Tautulli', BASE + 1, (u) => u.searchParams.get('apikey') === f.TAUTULLI_KEY, {
  '/api/v2': (url) => {
    const ok = (data: unknown) => ({ response: { result: 'success', message: null, data } });
    switch (url.searchParams.get('cmd')) {
      case 'get_tautulli_info':
        return ok({ tautulli_version: 'v2.14.6-mock' });
      case 'get_libraries':
        return ok(f.tautulliLibraries);
      case 'get_library_media_info': {
        const rows = mediaInfo[url.searchParams.get('section_id') ?? ''] ?? [];
        return ok({
          recordsTotal: rows.length,
          recordsFiltered: rows.length,
          data: page(rows, url, 'start', 'length'),
        });
      }
      case 'get_history': {
        const key =
          url.searchParams.get('rating_key') ?? url.searchParams.get('grandparent_rating_key');
        const rows = [...(f.tautulliHistory[key ?? ''] ?? [])].sort((a, b) => b.date - a.date);
        return ok({
          recordsTotal: rows.length,
          recordsFiltered: rows.length,
          data: page(rows, url, 'start', 'length'),
        });
      }
      default:
        return { response: { result: 'error', message: 'unknown cmd', data: {} } };
    }
  },
});

function arr(
  port: number,
  name: string,
  appName: string,
  key: string,
  kind: 'series' | 'movie',
  initial: unknown[],
  disks: { diskspace: unknown[]; rootfolder: unknown[] },
) {
  const items = structuredClone(initial);
  deletes[port] = { kind, items };
  serve(name, port, (_u, r) => r.headers['x-api-key'] === key, {
    '/api/v3/system/status': () => ({
      appName,
      version: appName === 'Sonarr' ? '4.0.10-mock' : '5.14.0-mock',
    }),
    [`/api/v3/${kind}`]: () => items,
    [`/api/v3/${kind}/(\\d+)`]: (url) =>
      items.find((i) => (i as { id: number }).id === Number(url.pathname.split('/').pop())) ?? null,
    '/api/v3/tag': () => f.arrTags,
    '/api/v3/qualityprofile': () => f.arrQualityProfiles,
    '/api/v3/diskspace': () => disks.diskspace,
    '/api/v3/rootfolder': () => disks.rootfolder,
  });
}

arr(BASE + 2, 'Sonarr', 'Sonarr', f.SONARR_KEY, 'series', f.sonarrSeries, f.arrDisks.sonarr);
arr(
  BASE + 3,
  'Radarr',
  'Radarr',
  f.RADARR_KEY,
  'movie',
  [...f.radarrMovies, ...extra.radarr],
  f.arrDisks.radarr,
);
arr(
  BASE + 4,
  'Radarr 4K',
  'Radarr',
  f.RADARR4K_KEY,
  'movie',
  f.radarr4kMovies,
  f.arrDisks.radarr4k,
);

/** Seerr: requests from the fixtures, and the job run endpoint (nothing in Seerr changes). */
function seerr(port: number) {
  posts[port] = (url) => {
    const m = /^\/api\/v1\/settings\/jobs\/([^/]+)\/run$/.exec(url.pathname);
    if (m?.[1] !== 'availability-sync') return [404, { message: 'Job not found.' }];
    console.log('Seerr: availability sync requested');
    return [200, { id: m[1], name: 'Media Availability Sync', type: 'process', running: false }];
  };
  serve(
    'Seerr',
    port,
    // /status is public, like the real one.
    (u, r) => u.pathname === '/api/v1/status' || r.headers['x-api-key'] === f.SEERR_KEY,
    {
      '/api/v1/status': () => ({ version: '2.7.3-mock', commitTag: 'mock' }),
      '/api/v1/request': (url) => {
        const all = f.seerrRequests;
        const results = page(all, url, 'skip', 'take');
        return { pageInfo: { pages: 1, results: all.length }, results };
      },
    },
  );
}
seerr(BASE + 6);

// Webhook receiver for notifications (Discord-style or generic JSON). Keeps the last 100 bodies.
const received: { path: string; body: unknown; at: string }[] = [];
createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${BASE + 5}`);
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.method === 'GET' && url.pathname === '/received') return send(200, received);
  if (req.method !== 'POST' || !url.pathname.startsWith('/hook/')) return send(404, {});
  let data = '';
  req.on('data', (c: Buffer) => (data += c.toString()));
  req.on('end', () => {
    try {
      received.push({ path: url.pathname, body: JSON.parse(data), at: new Date().toISOString() });
      if (received.length > 100) received.shift();
      console.log(`Webhook: received ${url.pathname}`);
      send(204, {});
    } catch {
      send(400, { error: 'invalid JSON' });
    }
  });
}).listen(BASE + 5, () => console.log(`${'Webhook'.padEnd(10)} http://localhost:${BASE + 5}`));

console.log(`
Add these in Settings -> Services (or run: pnpm --filter @evictarr/server dev:mock:seed):
  Plex       http://localhost:${BASE + 0}  token ${f.PLEX_TOKEN}
  Tautulli   http://localhost:${BASE + 1}  key   ${f.TAUTULLI_KEY}
  Sonarr     http://localhost:${BASE + 2}  key   ${f.SONARR_KEY}
  Radarr     http://localhost:${BASE + 3}  key   ${f.RADARR_KEY}
  Radarr 4K  http://localhost:${BASE + 4}  key   ${f.RADARR4K_KEY}
  Seerr      http://localhost:${BASE + 6}  key   ${f.SEERR_KEY}
Notifications (Settings -> Notifications, type Webhook): http://localhost:${BASE + 5}/hook/test
${generated ? `Serving ${generated} extra generated movies.` : 'Set MOCK_ITEMS=5000 to add generated movies.'}`);
