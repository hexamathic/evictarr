import { http, HttpResponse, type HttpHandler } from 'msw';
import * as f from './fixtures.js';

/** Requests seen by the handlers, so tests can assert on query params and headers. */
export const requestLog: Request[] = [];

const unauthorized = () => HttpResponse.json({ error: 'Unauthorized' }, { status: 401 });

function arrHandlers(
  baseUrl: string,
  apiKey: string,
  appName: 'Sonarr' | 'Radarr',
  items: unknown[],
  disks: { diskspace: unknown[]; rootfolder: unknown[] },
): HttpHandler[] {
  const api = `${baseUrl}/api/v3`;
  const guard = (request: Request) => {
    requestLog.push(request.clone());
    return request.headers.get('x-api-key') === apiKey;
  };
  const kind = appName === 'Sonarr' ? 'series' : 'movie';
  return [
    http.get(`${api}/${kind}/:id`, ({ request, params }) => {
      if (!guard(request)) return unauthorized();
      const item = (items as { id: number }[]).find((i) => i.id === Number(params.id));
      return item
        ? HttpResponse.json(item)
        : HttpResponse.json({ message: 'NotFound' }, { status: 404 });
    }),
    // MSW only: tests can never reach a real delete endpoint (unhandled requests fail the test).
    http.delete(`${api}/${kind}/:id`, ({ request, params }) => {
      if (!guard(request)) return unauthorized();
      const exists = (items as { id: number }[]).some((i) => i.id === Number(params.id));
      return exists
        ? new HttpResponse(null, { status: 200 })
        : HttpResponse.json({ message: 'NotFound' }, { status: 404 });
    }),
    http.get(`${api}/system/status`, ({ request }) =>
      guard(request)
        ? HttpResponse.json({
            appName,
            instanceName: appName,
            version: appName === 'Sonarr' ? '4.0.10.2544' : '5.14.0.9383',
            isDocker: true,
          })
        : unauthorized(),
    ),
    http.get(`${api}/${kind}`, ({ request }) =>
      guard(request) ? HttpResponse.json(items) : unauthorized(),
    ),
    http.get(`${api}/tag`, ({ request }) =>
      guard(request) ? HttpResponse.json(f.arrTags) : unauthorized(),
    ),
    http.get(`${api}/qualityprofile`, ({ request }) =>
      guard(request) ? HttpResponse.json(f.arrQualityProfiles) : unauthorized(),
    ),
    http.get(`${api}/diskspace`, ({ request }) =>
      guard(request) ? HttpResponse.json(disks.diskspace) : unauthorized(),
    ),
    http.get(`${api}/rootfolder`, ({ request }) =>
      guard(request) ? HttpResponse.json(disks.rootfolder) : unauthorized(),
    ),
  ];
}

export const sonarrHandlers = (
  url = f.SONARR_URL,
  key = f.SONARR_KEY,
  series: unknown[] = f.sonarrSeries,
  disks = f.arrDisks.sonarr,
) => arrHandlers(url, key, 'Sonarr', series, disks);

export const radarrHandlers = (
  url = f.RADARR_URL,
  key = f.RADARR_KEY,
  movies: unknown[] = f.radarrMovies,
  disks = f.arrDisks.radarr,
) => arrHandlers(url, key, 'Radarr', movies, disks);

export const radarr4kHandlers = () =>
  radarrHandlers(f.RADARR4K_URL, f.RADARR4K_KEY, f.radarr4kMovies, f.arrDisks.radarr4k);

export function tautulliHandlers(
  url = f.TAUTULLI_URL,
  key = f.TAUTULLI_KEY,
  mediaInfo: Record<string, unknown[]> = f.tautulliMediaInfo,
  history: Record<string, { date: number; user_id: number }[]> = f.tautulliHistory,
): HttpHandler[] {
  const ok = (data: unknown) =>
    HttpResponse.json({ response: { result: 'success', message: null, data } });
  return [
    http.get(`${url}/api/v2`, ({ request }) => {
      requestLog.push(request.clone());
      const params = new URL(request.url).searchParams;
      if (params.get('apikey') !== key) {
        return HttpResponse.json(
          { response: { result: 'error', message: 'Invalid apikey', data: {} } },
          { status: 401 },
        );
      }
      switch (params.get('cmd')) {
        case 'get_tautulli_info':
          return ok({ tautulli_version: 'v2.14.6', tautulli_install_type: 'docker' });
        case 'get_libraries':
          return ok(f.tautulliLibraries);
        case 'get_library_media_info': {
          const rows = mediaInfo[params.get('section_id') ?? ''] ?? [];
          const start = Number(params.get('start') ?? 0);
          const length = Number(params.get('length') ?? 25);
          return ok({
            recordsTotal: rows.length,
            recordsFiltered: rows.length,
            draw: 1,
            data: rows.slice(start, start + length),
            filtered_file_size: 0,
            total_file_size: 0,
          });
        }
        case 'get_history': {
          const key = params.get('rating_key') ?? params.get('grandparent_rating_key') ?? '';
          const rows = [...(history[key] ?? [])].sort((a, b) => b.date - a.date);
          const start = Number(params.get('start') ?? 0);
          const length = Number(params.get('length') ?? 25);
          return ok({
            recordsTotal: rows.length,
            recordsFiltered: rows.length,
            draw: 1,
            data: rows.slice(start, start + length),
          });
        }
        default:
          return HttpResponse.json({
            response: { result: 'error', message: 'Unknown command', data: {} },
          });
      }
    }),
  ];
}

export function plexHandlers(
  url = f.PLEX_URL,
  token = f.PLEX_TOKEN,
  sections: Record<string, unknown[]> = { '1': f.plexMovies, '2': f.plexShows },
): HttpHandler[] {
  const guard = (request: Request) => {
    requestLog.push(request.clone());
    return request.headers.get('x-plex-token') === token;
  };
  return [
    http.get(`${url}/`, ({ request }) =>
      guard(request) ? HttpResponse.json(f.plexServerRoot) : unauthorized(),
    ),
    http.get(`${url}/library/sections`, ({ request }) =>
      guard(request) ? HttpResponse.json(f.plexSections) : unauthorized(),
    ),
    http.get(`${url}/library/sections/:id/all`, ({ request, params }) => {
      if (!guard(request)) return unauthorized();
      const q = new URL(request.url).searchParams;
      const all = sections[String(params.id)] ?? [];
      const start = Number(q.get('X-Plex-Container-Start') ?? 0);
      const size = Number(q.get('X-Plex-Container-Size') ?? all.length);
      const page = all.slice(start, start + size);
      return HttpResponse.json({
        MediaContainer: {
          size: page.length,
          totalSize: all.length,
          offset: start,
          librarySectionID: Number(params.id),
          Metadata: page,
        },
      });
    }),
    http.get(`${url}/library/metadata/:ratingKey`, ({ request, params }) => {
      if (!guard(request)) return unauthorized();
      const item = Object.values(sections)
        .flat()
        .find((m) => (m as { ratingKey: string }).ratingKey === params.ratingKey);
      return item
        ? HttpResponse.json({ MediaContainer: { size: 1, Metadata: [item] } })
        : new HttpResponse(null, { status: 404 });
    }),
    http.get(`${url}/photo/:/transcode`, ({ request }) => {
      if (!guard(request)) return unauthorized();
      return new HttpResponse(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        headers: { 'Content-Type': 'image/png' },
      });
    }),
  ];
}

/**
 * A fake Seerr: requests paged by take/skip, and the jobs run endpoint, which counts runs in
 * `state.jobRuns` (MSW only: tests can never reach a real Seerr). It has no media DELETE:
 * Evictarr never changes Seerr's data.
 */
export function seerrHandlers(
  url = f.SEERR_URL,
  key = f.SEERR_KEY,
  requests: unknown[] = f.seerrRequests,
  state: { jobRuns: string[] } = { jobRuns: [] },
): HttpHandler[] {
  const api = `${url}/api/v1`;
  const guard = (request: Request) => {
    requestLog.push(request.clone());
    return request.headers.get('x-api-key') === key;
  };
  return [
    // Public, like the real one.
    http.get(`${api}/status`, ({ request }) => {
      requestLog.push(request.clone());
      return HttpResponse.json({ version: '2.7.3', commitTag: 'local', restartRequired: false });
    }),
    http.get(`${api}/request`, ({ request }) => {
      if (!guard(request)) return unauthorized();
      const q = new URL(request.url).searchParams;
      const take = Number(q.get('take') ?? 10);
      const skip = Number(q.get('skip') ?? 0);
      return HttpResponse.json({
        pageInfo: {
          pages: Math.ceil(requests.length / take),
          pageSize: take,
          results: requests.length,
          page: Math.floor(skip / take) + 1,
        },
        results: requests.slice(skip, skip + take),
      });
    }),
    // As in Seerr's settings routes: 404 for an unknown job, else the job's description.
    http.post(`${api}/settings/jobs/:jobId/run`, ({ request, params }) => {
      if (!guard(request)) return unauthorized();
      const id = String(params.jobId);
      if (id !== 'availability-sync') {
        return HttpResponse.json({ message: 'Job not found.' }, { status: 404 });
      }
      state.jobRuns.push(id);
      return HttpResponse.json({
        id,
        name: 'Media Availability Sync',
        type: 'process',
        interval: 'hours',
        cronSchedule: '0 0 5 * * *',
        nextExecutionTime: '2027-01-01T05:00:00.000Z',
        running: false,
      });
    }),
  ];
}

export const allHandlers = () => [
  ...plexHandlers(),
  ...tautulliHandlers(),
  ...sonarrHandlers(),
  ...radarrHandlers(),
  ...radarr4kHandlers(),
  ...seerrHandlers(),
];
