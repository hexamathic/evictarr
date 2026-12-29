/**
 * Seeds the dev stack (docker-compose.dev.yml): dummy media files, Sonarr/Radarr titles and root
 * folders, Plex libraries, Tautulli's Plex connection and backdated watch history.
 * Safe to re-run, including the watch history.
 *
 * Only ever talks to the dev stack on 127.0.0.1:7501-7505, never to a real server.
 * Usage: pnpm dev:stack:seed [--register] (--register also adds the services to a running
 * Evictarr dev server, EVICTARR_API_URL, default http://localhost:7474).
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  truncateSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { seedHistory } from './history.js';
import {
  GB,
  episodeKey,
  homeVideos,
  movieFolder,
  movies,
  series,
  seriesFolder,
} from './catalogue.js';
import {
  STACK,
  compose,
  dataDir,
  plex,
  plexClaimedToken,
  plexToken,
  repoRoot,
  tautulli,
  waitFor,
} from './stack.js';

const media = join(dataDir, 'media');
const templates = join(dataDir, 'templates');

const log = (msg: string) => console.log(`[seed] ${msg}`);
// ---------------------------------------------------------------- media files

function template(name: string, seconds: number): string {
  const file = join(templates, `${name}.mkv`);
  if (existsSync(file)) return file;
  mkdirSync(templates, { recursive: true });
  log(`generating ${name} template (${seconds / 60} min)`);
  execFileSync('docker', [
    'run', '--rm', '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
    '-v', `${templates}:/out`, 'lscr.io/linuxserver/ffmpeg:latest',
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=128x72:r=1',
    '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono',
    '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '51',
    '-c:a', 'aac', '-b:a', '8k', '-shortest', '-y', `/out/${name}.mkv`,
  ], { stdio: 'inherit' }); // prettier-ignore
  return file;
}

/** Copies the template and pads it (sparsely) to the given size. */
function place(file: string, from: string, sizeGb: number) {
  if (existsSync(file)) return;
  mkdirSync(resolve(file, '..'), { recursive: true });
  copyFileSync(from, file);
  truncateSync(file, Math.round(sizeGb * GB));
}

function createMedia() {
  const movieT = template('movie', 6000);
  const episodeT = template('episode', 2700);
  for (const m of movies.filter((m) => !m.noFile)) {
    const folder = movieFolder(m);
    place(join(media, m.root, folder, `${folder}.mkv`), movieT, m.sizeGb);
  }
  for (const h of homeVideos)
    place(join(media, 'movies', h.folder, `${h.folder}.mkv`), movieT, h.sizeGb);
  for (const s of series) {
    for (const [season, count] of Object.entries(s.episodes)) {
      for (let e = 1; e <= count; e++) {
        const name = `${s.title} (${s.year}) - ${episodeKey(Number(season), e)}.mkv`;
        const dir = join(
          media,
          s.root,
          seriesFolder(s),
          `Season ${String(season).padStart(2, '0')}`,
        );
        place(join(dir, name), episodeT, s.episodeSizeGb);
      }
    }
    // Sonarr needs the series folder even without files.
    mkdirSync(join(media, s.root, seriesFolder(s)), { recursive: true });
  }
  for (const root of ['movies', 'movies-4k', 'movies-not-in-plex', 'tv', 'tv-not-in-plex'])
    mkdirSync(join(media, root), { recursive: true });
  log('media files in place');
}

// ---------------------------------------------------------------- Sonarr / Radarr

type Arr = { url: string; key: string };

async function arr<T = unknown>(a: Arr, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${a.url}/api/v3${path}`, {
    ...init,
    headers: { 'X-Api-Key': a.key, 'Content-Type': 'application/json', ...init?.headers },
  });
  if (!res.ok)
    throw new Error(
      `${init?.method ?? 'GET'} ${a.url}/api/v3${path}: ${res.status} ${await res.text()}`,
    );
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

async function ensureRootFolders(a: Arr, paths: string[]) {
  const existing = await arr<{ path: string }[]>(a, '/rootfolder');
  for (const path of paths) {
    if (existing.some((r) => r.path.replace(/\/$/, '') === path)) continue;
    await arr(a, '/rootfolder', { method: 'POST', body: JSON.stringify({ path }) });
  }
}

async function qualityProfile(a: Arr, preferred: string) {
  const profiles = await arr<{ id: number; name: string }[]>(a, '/qualityprofile');
  return (profiles.find((p) => p.name === preferred) ?? profiles[0]!).id;
}

/** Plex Media Server connection, so Sonarr/Radarr refresh Plex after imports and deletes. */
async function ensurePlexConnection(a: Arr) {
  const existing = await arr<{ implementation: string }[]>(a, '/notification');
  if (existing.some((n) => n.implementation === 'PlexServer')) return;
  const schema = await arr<
    { implementation: string; fields: { name: string; value?: unknown }[] }[]
  >(a, '/notification/schema');
  const plex = schema.find((s) => s.implementation === 'PlexServer');
  if (!plex) throw new Error(`${a.url}: no PlexServer notification schema`);
  const values: Record<string, unknown> = {
    host: 'plex',
    port: 32400,
    useSsl: false,
    authToken: plexToken(),
    updateLibrary: true,
  };
  const body = {
    ...plex,
    name: 'Plex (dev stack)',
    onDownload: true,
    onUpgrade: true,
    onRename: true,
    onSeriesDelete: true,
    onEpisodeFileDelete: true,
    onMovieDelete: true,
    onMovieFileDelete: true,
    fields: plex.fields.map((f) => (f.name in values ? { ...f, value: values[f.name] } : f)),
  };
  await arr(a, '/notification?forceSave=true', { method: 'POST', body: JSON.stringify(body) });
}

/** Deletes from Evictarr tests can leave import exclusions; they would block nothing here but
 * make a re-seeded stack differ from a fresh one. */
async function clearExclusions(a: Arr, path: string, ids: { tmdbId?: number; tvdbId?: number }[]) {
  const list = await arr<{ id: number; tmdbId?: number; tvdbId?: number }[]>(a, path);
  for (const e of list) {
    const ours = ids.some(
      (i) => (i.tmdbId && i.tmdbId === e.tmdbId) || (i.tvdbId && i.tvdbId === e.tvdbId),
    );
    if (ours) await arr(a, `${path}/${e.id}`, { method: 'DELETE' });
  }
}

async function seedRadarr(instance: 'radarr' | 'radarr-4k') {
  const a = STACK[instance];
  const titles = movies.filter((m) => m.radarr === instance);
  await ensureRootFolders(a, [...new Set(titles.map((m) => `/data/media/${m.root}`))]);
  const profileId = await qualityProfile(a, instance === 'radarr-4k' ? 'Ultra-HD' : 'HD-1080p');
  await clearExclusions(a, '/exclusions', titles);
  const existing = new Set((await arr<{ tmdbId: number }[]>(a, '/movie')).map((m) => m.tmdbId));
  for (const m of titles) {
    if (existing.has(m.tmdbId)) continue;
    const lookup = await arr<Record<string, unknown>>(a, `/movie/lookup/tmdb?tmdbId=${m.tmdbId}`);
    await arr(a, '/movie', {
      method: 'POST',
      body: JSON.stringify({
        ...lookup,
        qualityProfileId: profileId,
        rootFolderPath: `/data/media/${m.root}`,
        path: `/data/media/${m.root}/${movieFolder(m)}`,
        monitored: true,
        minimumAvailability: 'released',
        addOptions: { searchForMovie: false },
      }),
    });
    log(`${instance}: added ${m.title}`);
  }
  const expected = titles.filter((m) => !m.noFile).length;
  await waitFor(`${instance} to import ${expected} files`, async () => {
    const all = await arr<{ hasFile: boolean }[]>(a, '/movie');
    return all.filter((m) => m.hasFile).length >= expected;
  });
  log(`${instance}: ${titles.length} movies, ${expected} with files`);
}

async function seedSonarr() {
  const a = STACK.sonarr;
  await ensureRootFolders(a, [...new Set(series.map((s) => `/data/media/${s.root}`))]);
  const profileId = await qualityProfile(a, 'HD-1080p');
  await clearExclusions(a, '/importlistexclusion', series);
  const existing = new Set((await arr<{ tvdbId: number }[]>(a, '/series')).map((s) => s.tvdbId));
  for (const s of series) {
    if (existing.has(s.tvdbId)) continue;
    const [lookup] = await arr<Record<string, unknown>[]>(
      a,
      `/series/lookup?term=tvdb:${s.tvdbId}`,
    );
    if (!lookup) throw new Error(`sonarr: no lookup result for tvdb ${s.tvdbId}`);
    await arr(a, '/series', {
      method: 'POST',
      body: JSON.stringify({
        ...lookup,
        qualityProfileId: profileId,
        rootFolderPath: `/data/media/${s.root}`,
        path: `/data/media/${s.root}/${seriesFolder(s)}`,
        seasonFolder: true,
        monitored: true,
        addOptions: { monitor: 'all', searchForMissingEpisodes: false },
      }),
    });
    log(`sonarr: added ${s.title}`);
  }
  const expected = series.reduce(
    (n, s) => n + Object.values(s.episodes).reduce((x, y) => x + y, 0),
    0,
  );
  await waitFor(`sonarr to import ${expected} episode files`, async () => {
    const all = await arr<{ statistics?: { episodeFileCount?: number } }[]>(a, '/series');
    return all.reduce((n, s) => n + (s.statistics?.episodeFileCount ?? 0), 0) >= expected;
  });
  log(`sonarr: ${series.length} series, ${expected} episode files`);
}

// ---------------------------------------------------------------- Plex

/**
 * An unclaimed Plex answers the host (through the Docker gateway) without a token, but refuses
 * Tautulli, Sonarr and Radarr inside the stack's network, even with `allowedNetworks` set.
 */
async function requireClaimedPlex() {
  await waitFor('plex', async () => (await fetch(`${STACK.plex.url}/identity`)).ok);
  if (plexClaimedToken()) return;
  throw new Error(
    [
      'Plex is not claimed yet. Sonarr and Radarr are seeded; to finish:',
      '  1. get a claim token at https://plex.tv/claim (valid for 4 minutes)',
      '  2. PLEX_CLAIM=claim-xxxx pnpm dev:stack up -d --force-recreate plex',
      '  3. pnpm dev:stack:seed',
    ].join('\n'),
  );
}

type Section = { key: string; title: string; type: string; Location: { path: string }[] };

const LIBRARIES = [
  { name: 'Movies', type: 'movie', agent: 'tv.plex.agents.movie', scanner: 'Plex Movie', path: '/data/media/movies' },
  { name: 'Movies 4K', type: 'movie', agent: 'tv.plex.agents.movie', scanner: 'Plex Movie', path: '/data/media/movies-4k' },
  { name: 'TV Shows', type: 'show', agent: 'tv.plex.agents.series', scanner: 'Plex TV Series', path: '/data/media/tv' },
]; // prettier-ignore

async function seedPlex() {
  const sections = async () =>
    (await plex<{ MediaContainer: { Directory?: Section[] } }>('/library/sections')).MediaContainer
      .Directory ?? [];
  const existing = await sections();
  for (const lib of LIBRARIES) {
    if (existing.some((s) => s.Location.some((l) => l.path === lib.path))) continue;
    const q = new URLSearchParams({ ...lib, language: 'en-US', location: lib.path });
    q.delete('path');
    await plex(`/library/sections?${q}`, { method: 'POST' });
    log(`plex: created library ${lib.name}`);
  }
  for (const s of await sections()) await plex(`/library/sections/${s.key}/refresh`);

  const expectedMovies =
    movies.filter((m) => !m.noFile && m.root !== 'movies-not-in-plex').length + homeVideos.length;
  const inPlex = series.filter((s) => s.root === 'tv' && Object.keys(s.episodes).length);
  const expectedShows = inPlex.length;
  // A show appears as soon as its first episode is scanned, so count the episodes too.
  const expectedEpisodes = inPlex.reduce(
    (n, s) => n + Object.values(s.episodes).reduce((x, y) => x + y, 0),
    0,
  );
  await waitFor(
    'plex to scan and match',
    async () => {
      let found = 0;
      let matched = 0;
      let episodes = 0;
      const list = (path: string) =>
        plex<{ MediaContainer: { Metadata?: { guid: string }[] } }>(path).then(
          (r) => r.MediaContainer.Metadata ?? [],
        );
      for (const s of await sections()) {
        for (const item of await list(`/library/sections/${s.key}/all`)) {
          found++;
          if (!item.guid.startsWith('local://')) matched++;
        }
        if (s.type === 'show') {
          for (const ep of await list(`/library/sections/${s.key}/all?type=4`)) {
            if (!ep.guid.startsWith('local://')) episodes++;
          }
        }
      }
      return (
        found >= expectedMovies + expectedShows &&
        matched >= found - homeVideos.length &&
        episodes >= expectedEpisodes
      );
    },
    300_000,
  );
  log('plex: libraries scanned and matched');
}

// ---------------------------------------------------------------- Tautulli

function setIni(text: string, section: string, values: Record<string, string>) {
  const lines = text.split('\n');
  let current = '';
  const seen = new Set<string>();
  const out = lines.map((line) => {
    const header = /^\[([^\]]+)\]$/.exec(line.trim());
    if (header) current = header[1]!;
    const kv = /^(\w+)\s*=/.exec(line);
    if (current === section && kv && kv[1]! in values) {
      seen.add(kv[1]!);
      return `${kv[1]} = ${values[kv[1]!]}`;
    }
    return line;
  });
  const missing = Object.keys(values).filter((k) => !seen.has(k));
  if (missing.length) throw new Error(`tautulli config.ini: no ${section}.${missing.join(', ')}`);
  return out.join('\n');
}

async function seedTautulli() {
  const ini = join(dataDir, 'tautulli', 'config.ini');
  await waitFor('tautulli config.ini', async () => existsSync(ini));
  const identity = await plex<{ MediaContainer: { machineIdentifier: string; version: string } }>(
    '/identity',
  );
  const general = { api_key: STACK.tautulli.key, first_run_complete: '1' };
  const pms = {
    pms_ip: 'plex',
    pms_port: '32400',
    pms_token: plexToken(),
    pms_identifier: identity.MediaContainer.machineIdentifier,
    pms_url: 'http://plex:32400',
    pms_ssl: '0',
    pms_is_remote: '0',
  };
  const apply = (text: string) => setIni(setIni(text, 'General', general), 'PMS', pms);
  const current = readFileSync(ini, 'utf8');
  if (apply(current) !== current) {
    // Tautulli writes config.ini on shutdown, so edit it while stopped.
    compose('stop', 'tautulli');
    writeFileSync(ini, apply(readFileSync(ini, 'utf8')));
    compose('start', 'tautulli');
    log('tautulli: connected to plex');
  }
  await waitFor('tautulli api', async () => (await tautulli('arnold'), true));
  await tautulli('refresh_libraries_list');
  // The history step needs the Plex owner as Tautulli's admin user.
  await tautulli('refresh_users_list');
  await waitFor('tautulli admin user', async () =>
    (await tautulli<{ is_admin: number | string }[]>('get_users')).some(
      (u) => Number(u.is_admin) === 1,
    ),
  );
  log('tautulli: libraries and users refreshed');
}

// ---------------------------------------------------------------- Evictarr

async function register() {
  const api = process.env.EVICTARR_API_URL ?? 'http://localhost:7474';
  const services = [
    { type: 'plex', name: 'Plex (dev stack)', url: STACK.plex.url, apiKey: plexToken() },
    {
      type: 'tautulli',
      name: 'Tautulli (dev stack)',
      url: STACK.tautulli.url,
      apiKey: STACK.tautulli.key,
    },
    { type: 'sonarr', name: 'Sonarr (dev stack)', url: STACK.sonarr.url, apiKey: STACK.sonarr.key },
    { type: 'radarr', name: 'Radarr (dev stack)', url: STACK.radarr.url, apiKey: STACK.radarr.key },
    {
      type: 'radarr',
      name: 'Radarr 4K (dev stack)',
      url: STACK['radarr-4k'].url,
      apiKey: STACK['radarr-4k'].key,
    },
  ];
  // Re-running must not add a second Sonarr/Radarr for the same URL (every title would then
  // match two identical instances and turn ambiguous): update what is already there.
  const norm = (u: string) => u.replace(/\/+$/, '');
  const existingRes = await fetch(`${api}/api/services`);
  if (!existingRes.ok) throw new Error(`evictarr: GET /api/services: ${existingRes.status}`);
  const existing = (await existingRes.json()) as { id: number; type: string; url: string }[];
  for (const s of services) {
    const match = existing.find((e) => e.type === s.type && norm(e.url) === norm(s.url));
    const res = match
      ? await fetch(`${api}/api/services/${match.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: s.name, url: s.url, apiKey: s.apiKey, enabled: true }),
        })
      : await fetch(`${api}/api/services`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...s, enabled: true }),
        });
    const what = match ? 'updated' : 'added';
    log(`evictarr: ${s.name}: ${res.ok ? what : `${res.status} ${await res.text()}`}`);
  }
}

// ---------------------------------------------------------------- main

async function main() {
  log(`stack data in ${dataDir.replace(repoRoot + '/', '')}`);
  createMedia();
  for (const name of ['sonarr', 'radarr', 'radarr-4k'] as const) {
    await waitFor(name, async () => (await arr(STACK[name], '/system/status'), true));
  }
  await Promise.all([seedRadarr('radarr'), seedRadarr('radarr-4k'), seedSonarr()]);
  await requireClaimedPlex();
  await seedPlex();
  for (const name of ['sonarr', 'radarr', 'radarr-4k'] as const)
    await ensurePlexConnection(STACK[name]);
  await seedTautulli();
  await seedHistory();
  if (process.argv.includes('--register')) await register();
  log('done');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
