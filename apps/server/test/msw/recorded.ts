/**
 * MSW handlers that replay real responses recorded from the dev stack (`recorded/*.json`, made by
 * `pnpm dev:stack:record`, see docs/DEV-STACK.md). Unlike the hand-built fixtures, these are
 * exactly what Plex, Tautulli, Sonarr and Radarr return, so they catch schema drift.
 *
 * A request is answered by the recording with the same method, path and query (auth removed).
 * A request with the wrong key gets the recorded 401. Anything not recorded gets a 501 that
 * names the request, so a client change shows up as "re-record" rather than a silent pass.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { http, HttpResponse, type HttpHandler } from 'msw';

export type RecordedServiceName = 'plex' | 'tautulli' | 'sonarr' | 'radarr' | 'radarr-4k';

export interface RecordedEntry {
  method: string;
  /** Relative to the service origin. */
  path: string;
  /** Without auth params (`apikey`, `X-Plex-Token`), sorted by name. */
  query: Record<string, string>;
  /** `invalid`: made with a wrong key; replayed for any request with a wrong key. */
  auth: 'valid' | 'invalid';
  status: number;
  contentType: string | null;
  body: unknown;
}

export interface RecordedService {
  service: RecordedServiceName;
  version: string;
  recordedAt: string;
  entries: RecordedEntry[];
}

export const AUTH_PARAMS = ['apikey', 'X-Plex-Token'];

/** Where the recordings are served in tests, and the keys they accept. */
export const RECORDED: Record<RecordedServiceName, { url: string; key: string }> = {
  plex: { url: 'http://plex.recorded:32400', key: 'recorded-plex-token' },
  tautulli: { url: 'http://tautulli.recorded:8181', key: 'recorded-tautulli-key' },
  sonarr: { url: 'http://sonarr.recorded:8989', key: 'recorded-sonarr-key' },
  radarr: { url: 'http://radarr.recorded:7878', key: 'recorded-radarr-key' },
  'radarr-4k': { url: 'http://radarr4k.recorded:7878', key: 'recorded-radarr4k-key' },
};

const cache = new Map<RecordedServiceName, RecordedService>();

export function loadRecorded(name: RecordedServiceName): RecordedService {
  let data = cache.get(name);
  if (!data) {
    const file = resolve(import.meta.dirname, 'recorded', `${name}.json`);
    data = JSON.parse(readFileSync(file, 'utf8')) as RecordedService;
    cache.set(name, data);
  }
  return data;
}

const sameQuery = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([k, v]) => b[k] === v);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function recordedHandlers(): HttpHandler[] {
  return (Object.keys(RECORDED) as RecordedServiceName[]).map((name) => {
    const { url, key } = RECORDED[name];
    const data = loadRecorded(name);
    return http.all(new RegExp(`^${escape(url)}(/|$)`), ({ request }) => {
      const u = new URL(request.url);
      const sent =
        request.headers.get('x-api-key') ??
        request.headers.get('x-plex-token') ??
        u.searchParams.get('apikey') ??
        u.searchParams.get('X-Plex-Token');
      const auth = sent === key ? 'valid' : 'invalid';
      const query = Object.fromEntries(
        [...u.searchParams].filter(([k]) => !AUTH_PARAMS.includes(k)),
      );
      const entry =
        data.entries.find(
          (e) =>
            e.auth === auth &&
            e.method === request.method &&
            e.path === u.pathname &&
            sameQuery(e.query, query),
        ) ?? (auth === 'invalid' ? data.entries.find((e) => e.auth === 'invalid') : undefined);
      if (!entry) {
        const message = `No recorded ${name} response for ${request.method} ${u.pathname}?${new URLSearchParams(query)} (re-record: pnpm dev:stack:record)`;
        console.error(message);
        return HttpResponse.text(message, { status: 501 });
      }
      const headers = entry.contentType ? { 'content-type': entry.contentType } : undefined;
      const body = typeof entry.body === 'string' ? entry.body : JSON.stringify(entry.body);
      return new HttpResponse(body, { status: entry.status, headers });
    });
  });
}
