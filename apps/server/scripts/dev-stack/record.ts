/**
 * Records real API responses from the dev stack as MSW fixtures (test/msw/recorded/*.json).
 *
 * The real Evictarr clients make the requests, through a fetch wrapper that captures each
 * request and response, so the recordings hold exactly the paths and queries the clients send.
 * Error cases are recorded too: a wrong key per service, and ids that do not exist.
 *
 * Account details of the Plex owner (email, username, avatar, plex.tv user id) are replaced, and
 * the script refuses to write a file that still contains them or any key or token.
 *
 * Usage: pnpm dev:stack:record (after pnpm dev:stack:seed). Only talks to 127.0.0.1:7501-7505.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, release } from 'node:os';
import { join, resolve } from 'node:path';
import {
  IntegrationError,
  PlexClient,
  RadarrClient,
  SonarrClient,
  TautulliClient,
} from '../../src/integrations/index.js';
import { AUTH_PARAMS, type RecordedEntry, type RecordedService } from '../../test/msw/recorded.js';
import { STACK, plexPrefsFile, plexToken, tautulli } from './stack.js';

type ServiceName = keyof typeof STACK;

const OUT = resolve(import.meta.dirname, '../../test/msw/recorded');
const WRONG_KEY = 'wrong-key-for-recording';
const METADATA_TITLES = new Set(['Interstellar', 'Arrival', 'Breaking Bad', 'Severance']);

const entries = new Map<ServiceName, RecordedEntry[]>();

function serviceFor(url: URL): ServiceName {
  const hit = Object.entries(STACK).find(([, s]) => new URL(s.url).origin === url.origin);
  if (!hit) throw new Error(`record: refusing a request outside the dev stack: ${url.origin}`);
  return hit[0] as ServiceName;
}

/** Wraps fetch: only dev stack origins are allowed, and every exchange is kept. */
function installRecorder() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const service = serviceFor(url);
    const headers = new Headers(init?.headers);
    const key =
      headers.get('X-Api-Key') ??
      headers.get('X-Plex-Token') ??
      url.searchParams.get('apikey') ??
      url.searchParams.get('X-Plex-Token');
    const res = await realFetch(input, init);
    const text = await res.clone().text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // keep text (Plex XML errors, empty bodies)
    }
    const query = Object.fromEntries(
      [...url.searchParams]
        .filter(([k]) => !AUTH_PARAMS.includes(k))
        .sort(([a], [b]) => a.localeCompare(b)),
    );
    const list = entries.get(service) ?? [];
    list.push({
      method: init?.method ?? 'GET',
      path: url.pathname,
      query,
      auth: key === WRONG_KEY ? 'invalid' : 'valid',
      status: res.status,
      contentType: res.headers.get('content-type'),
      body,
    });
    entries.set(service, list);
    return res;
  };
}

/** Runs a call that is expected to fail (wrong key, missing id) and keeps going. */
async function expectFailure(label: string, fn: () => Promise<unknown>) {
  try {
    const result = await fn();
    console.log(`[record] ${label}: ${result === null ? 'null' : 'succeeded'}`);
  } catch (err) {
    if (!(err instanceof IntegrationError)) throw err;
    console.log(`[record] ${label}: ${err.message}`);
  }
}

// ---------------------------------------------------------------- account details

interface Secrets {
  /** Must not appear anywhere in a written file (compared case-insensitively). */
  strings: string[];
  /** Replaced wherever they appear, case-insensitively, longest first. */
  replacements: [string, string][];
  adminUserId: number | null;
}

const PLACEHOLDER_EMAIL = 'admin@example.com';
const PLACEHOLDER_AVATAR = 'https://example.com/avatar.png';
/** Any plex.tv account avatar, whatever its id or cache-busting query. */
const PLEX_AVATAR = /https?:\/\/plex\.tv\/users\/[^"\s]*/gi;

async function collectSecrets(): Promise<Secrets> {
  const token = plexToken();
  const users = await tautulli<
    { user_id: number | string; username?: string; friendly_name?: string; email?: string; thumb?: string; is_admin: number | string }[]
  >('get_users'); // prettier-ignore
  const admin = users.find((u) => Number(u.is_admin) === 1);
  const identity = (await new PlexClient({ url: STACK.plex.url, apiKey: token }).serverInfo()) as {
    machineIdentifier?: string;
    myPlexUsername?: string;
  };
  // The account as Plex itself knows it, in case Tautulli's copy is empty or differs.
  const prefs = existsSync(plexPrefsFile) ? readFileSync(plexPrefsFile, 'utf8') : '';
  const pref = (name: string) => new RegExp(`${name}="([^"]+)"`).exec(prefs)?.[1];

  const replacements: [string, string][] = [];
  for (const email of [admin?.email, identity.myPlexUsername, pref('PlexOnlineMail')]) {
    if (email && email.includes('@')) replacements.push([email, PLACEHOLDER_EMAIL]);
  }
  // Plex reports the owner as an email address, but treat a plain username the same way.
  const plexName = identity.myPlexUsername?.includes('@') ? undefined : identity.myPlexUsername;
  for (const name of [
    admin?.username,
    admin?.friendly_name,
    pref('PlexOnlineUsername'),
    plexName,
  ]) {
    if (name && name.length >= 3) replacements.push([name, 'devadmin']);
  }
  if (identity.machineIdentifier) {
    replacements.push([identity.machineIdentifier, 'evictarrdevmachine0000000000000000000000']);
  }
  const keys = [
    token,
    STACK.tautulli.key,
    STACK.sonarr.key,
    STACK.radarr.key,
    STACK['radarr-4k'].key,
  ];
  // The machine doing the recording: its kernel build and host name must not end up in a file.
  const host = [release(), hostname()].filter((v) => v.length >= 4);
  const adminUserId = admin ? Number(admin.user_id) : NaN;
  return {
    strings: [...keys, ...host, ...replacements.map(([from]) => from)],
    replacements: replacements.sort(([a], [b]) => b.length - a.length),
    adminUserId: Number.isFinite(adminUserId) ? adminUserId : null,
  };
}

const USER_ID_KEYS = new Set(['user_id', 'userId', 'accountID', 'account_id']);

/** Values that describe the account or the host rather than the API, replaced by key. */
const FIXED: Record<string, string> = {
  countryCode: 'usa',
  myPlexUsername: PLACEHOLDER_EMAIL,
  platformVersion: '6.8.0-generic',
  tautulli_platform_release: '6.8.0-generic',
  tautulli_platform_version: '#1 SMP',
  tautulli_platform_device_name: 'tautulli',
};

/** Long cast/crew lists only add size: keep two entries, so the shape stays real. */
const TRIM_ARRAYS = new Set(['Role', 'Director', 'Writer', 'Producer', 'Country', 'Similar']);

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function scrub(value: unknown, s: Secrets, key?: string): unknown {
  if (key && key in FIXED && typeof value === 'string') return FIXED[key];
  if (key && USER_ID_KEYS.has(key) && s.adminUserId !== null) {
    if (value === s.adminUserId) return 1;
    if (value === String(s.adminUserId)) return '1';
  }
  if (typeof value === 'string') {
    let out = value.replace(PLEX_AVATAR, PLACEHOLDER_AVATAR);
    for (const [from, to] of s.replacements)
      out = out.replace(new RegExp(escapeRe(from), 'gi'), to);
    return out;
  }
  if (Array.isArray(value)) {
    const kept = key && TRIM_ARRAYS.has(key) ? value.slice(0, 2) : value;
    return kept.map((v) => scrub(v, s));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v, s, k)]));
  }
  return value;
}

function assertClean(service: string, json: string, s: Secrets) {
  const lower = json.toLowerCase();
  for (const secret of s.strings) {
    if (lower.includes(secret.toLowerCase())) {
      throw new Error(
        `record: ${service} still contains a key, account or host detail; nothing written`,
      );
    }
  }
  if (new RegExp(PLEX_AVATAR.source, 'i').test(json)) {
    throw new Error(`record: ${service} still contains a plex.tv account avatar; nothing written`);
  }
  if (s.adminUserId !== null && s.adminUserId > 1) {
    const id = new RegExp(`"(${[...USER_ID_KEYS].join('|')})":\\s*"?${s.adminUserId}\\b`);
    if (id.test(json)) throw new Error(`record: ${service} still contains the admin's plex.tv id`);
  }
}

// ---------------------------------------------------------------- recording

async function recordArr() {
  const sonarr = new SonarrClient({ url: STACK.sonarr.url, apiKey: STACK.sonarr.key });
  await sonarr.systemStatus();
  await sonarr.getTags();
  await sonarr.getQualityProfiles();
  const series = await sonarr.getSeries();
  const withFiles = series.find((s) => (s.statistics?.episodeFileCount ?? 0) > 0);
  if (withFiles) await sonarr.getSeriesById(withFiles.id);
  await expectFailure('sonarr missing id', () => sonarr.getSeriesById(999999));
  const sonarrBad = new SonarrClient({ url: STACK.sonarr.url, apiKey: WRONG_KEY });
  await expectFailure('sonarr wrong key', () => sonarrBad.systemStatus());

  for (const name of ['radarr', 'radarr-4k'] as const) {
    const radarr = new RadarrClient({ url: STACK[name].url, apiKey: STACK[name].key });
    await radarr.systemStatus();
    await radarr.getTags();
    await radarr.getQualityProfiles();
    const movies = await radarr.getMovies();
    const withFile = movies.find((m) => m.hasFile);
    if (withFile) await radarr.getMovie(withFile.id);
    await expectFailure(`${name} missing id`, () => radarr.getMovie(999999));
    const bad = new RadarrClient({ url: STACK[name].url, apiKey: WRONG_KEY });
    await expectFailure(`${name} wrong key`, () => bad.systemStatus());
  }
}

async function recordPlexAndTautulli() {
  const plex = new PlexClient({ url: STACK.plex.url, apiKey: plexToken() });
  await plex.serverInfo();
  const ratingKeys: { key: string; title: string; type: 'movie' | 'series' }[] = [];
  for (const section of await plex.getSections()) {
    for (const item of await plex.getSectionItems(section.key)) {
      const type = section.type === 'show' ? 'series' : 'movie';
      ratingKeys.push({ key: item.ratingKey, title: item.title, type });
    }
  }
  // The fresh re-check before an automatic delete reads items one by one. A few are enough:
  // watched and unwatched, both copies of a movie in two libraries, a show.
  for (const { key, title } of ratingKeys) {
    if (METADATA_TITLES.has(title)) await plex.getMetadata(key);
  }
  await expectFailure('plex missing ratingKey', () => plex.getMetadata('999999'));
  const plexBad = new PlexClient({ url: STACK.plex.url, apiKey: WRONG_KEY });
  await expectFailure('plex wrong token', () => plexBad.serverInfo());

  const taut = new TautulliClient({ url: STACK.tautulli.url, apiKey: STACK.tautulli.key });
  await taut.getInfo();
  for (const lib of await taut.getLibraries()) {
    if (lib.section_id !== null) await taut.getLibraryMediaInfo(lib.section_id, { refresh: true });
  }
  for (const { key, type } of ratingKeys) await taut.getItemHistory(key, type);
  const tautBad = new TautulliClient({ url: STACK.tautulli.url, apiKey: WRONG_KEY });
  await expectFailure('tautulli wrong key', () => tautBad.getInfo());
}

function versionOf(service: ServiceName, list: RecordedEntry[]): string {
  const ok = list.filter((e) => e.auth === 'valid' && e.status === 200);
  if (service === 'plex') {
    const root = ok.find((e) => e.path === '/')?.body as { MediaContainer?: { version?: string } };
    return root?.MediaContainer?.version ?? 'unknown';
  }
  if (service === 'tautulli') {
    const info = ok.find((e) => e.query.cmd === 'get_tautulli_info')?.body as {
      response?: { data?: { tautulli_version?: string } };
    };
    return info?.response?.data?.tautulli_version ?? 'unknown';
  }
  const status = ok.find((e) => e.path.endsWith('/system/status'))?.body as { version?: string };
  return status?.version ?? 'unknown';
}

async function main() {
  const secrets = await collectSecrets();
  installRecorder();
  await recordArr();
  await recordPlexAndTautulli();

  const recordedAt = new Date().toISOString();
  mkdirSync(OUT, { recursive: true });
  const files: [string, string][] = [];
  for (const [service, list] of entries) {
    const data: RecordedService = {
      service,
      version: versionOf(service, list),
      recordedAt,
      entries: scrub(list, secrets) as RecordedEntry[],
    };
    const json = `${JSON.stringify(data, null, 2)}\n`;
    assertClean(service, json, secrets);
    files.push([join(OUT, `${service}.json`), json]);
  }
  // Only write once every file passed the check.
  for (const [file, json] of files) writeFileSync(file, json);
  for (const [service, list] of entries) {
    console.log(`[record] ${service}: ${list.length} responses`);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
