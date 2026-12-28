/**
 * What the dev stack (docker-compose.dev.yml) is seeded with. Each title exercises one matching
 * case; `plays` become backdated watch history in Plex and Tautulli.
 *
 * Folders carry Plex's `{tmdb-…}` / `{tvdb-…}` hints, so Plex matches them without guessing.
 * Sizes are reached with sparse padding: a "4 GB" file takes well under 1 MB on disk.
 */

export const GB = 1024 ** 3;

/** One play: `daysAgo` before seeding, by `user` (Tautulli user name; Plex only keeps the admin's). */
export type Play = { daysAgo: number; user?: string };

export type Movie = {
  title: string;
  year: number;
  tmdbId: number;
  sizeGb: number;
  /** Where the file lives. `plex: false` folders are not in any Plex library (arr_only). */
  root: 'movies' | 'movies-4k' | 'movies-not-in-plex';
  /** Added to this Radarr instance; `null` for a Plex-only title (unmatched). */
  radarr: 'radarr' | 'radarr-4k' | null;
  /** Monitored in Radarr but no file on disk (ignored by the sync). */
  noFile?: boolean;
  plays?: Play[];
};

export type Series = {
  title: string;
  year: number;
  tvdbId: number;
  /** Episode files per season, e.g. `{ 1: 3 }` is S01E01-S01E03. Empty: in Sonarr with no files. */
  episodes: Record<number, number>;
  episodeSizeGb: number;
  root: 'tv' | 'tv-not-in-plex';
  /** Plays per episode key such as `S01E02`. */
  plays?: Record<string, Play[]>;
};

export const movies: Movie[] = [
  // Matched in Radarr and Plex, in the 4K instance as well (path decides which one matches).
  {
    title: 'Inception',
    year: 2010,
    tmdbId: 27205,
    sizeGb: 2.1,
    root: 'movies',
    radarr: 'radarr',
    plays: [{ daysAgo: 400 }, { daysAgo: 30, user: 'alice' }],
  },
  {
    title: 'Inception',
    year: 2010,
    tmdbId: 27205,
    sizeGb: 18.4,
    root: 'movies-4k',
    radarr: 'radarr-4k',
  },
  {
    title: 'Interstellar',
    year: 2014,
    tmdbId: 157336,
    sizeGb: 3.2,
    root: 'movies',
    radarr: 'radarr',
    plays: [{ daysAgo: 5 }, { daysAgo: 3, user: 'bob' }],
  },
  {
    title: 'Interstellar',
    year: 2014,
    tmdbId: 157336,
    sizeGb: 24.9,
    root: 'movies-4k',
    radarr: 'radarr-4k',
    plays: [{ daysAgo: 250 }],
  },
  // Only in the 4K instance.
  {
    title: 'Dune',
    year: 2021,
    tmdbId: 438631,
    sizeGb: 31.7,
    root: 'movies-4k',
    radarr: 'radarr-4k',
  },
  // Matched, varied watch history.
  {
    title: 'The Matrix',
    year: 1999,
    tmdbId: 603,
    sizeGb: 1.6,
    root: 'movies',
    radarr: 'radarr',
    plays: [{ daysAgo: 720 }],
  },
  { title: 'Arrival', year: 2016, tmdbId: 329865, sizeGb: 2.4, root: 'movies', radarr: 'radarr' },
  {
    title: 'Blade Runner 2049',
    year: 2017,
    tmdbId: 335984,
    sizeGb: 4.8,
    root: 'movies',
    radarr: 'radarr',
    plays: [{ daysAgo: 200, user: 'alice' }],
  },
  {
    title: 'Mad Max Fury Road',
    year: 2015,
    tmdbId: 76341,
    sizeGb: 2.9,
    root: 'movies',
    radarr: 'radarr',
    plays: [{ daysAgo: 90 }, { daysAgo: 60, user: 'alice' }, { daysAgo: 45, user: 'bob' }],
  },
  { title: 'Parasite', year: 2019, tmdbId: 496243, sizeGb: 2.2, root: 'movies', radarr: 'radarr' },
  {
    title: 'The Prestige',
    year: 2006,
    tmdbId: 1124,
    sizeGb: 1.9,
    root: 'movies',
    radarr: 'radarr',
    plays: [{ daysAgo: 1 }],
  },
  { title: 'Heat', year: 1995, tmdbId: 949, sizeGb: 3.5, root: 'movies', radarr: 'radarr' },
  // In Radarr with a file, but no Plex library covers the folder: arr_only.
  {
    title: 'Tenet',
    year: 2020,
    tmdbId: 577922,
    sizeGb: 2.7,
    root: 'movies-not-in-plex',
    radarr: 'radarr',
  },
  // In Radarr without a file: ignored.
  {
    title: 'Oppenheimer',
    year: 2023,
    tmdbId: 872585,
    sizeGb: 0,
    root: 'movies',
    radarr: 'radarr',
    noFile: true,
  },
];

/** In Plex only, with no ids Plex can match: unmatched (cannot be deleted). */
export const homeVideos = [{ folder: 'Evictarr Home Video (2019)', sizeGb: 0.8 }];

export const series: Series[] = [
  {
    title: 'Breaking Bad',
    year: 2008,
    tvdbId: 81189,
    episodes: { 1: 3, 2: 2 },
    episodeSizeGb: 1.1,
    root: 'tv',
    plays: {
      S01E01: [{ daysAgo: 500 }, { daysAgo: 20, user: 'bob' }],
      S01E02: [{ daysAgo: 499 }],
    },
  },
  {
    title: 'Chernobyl',
    year: 2019,
    tvdbId: 360893,
    episodes: { 1: 5 },
    episodeSizeGb: 2.3,
    root: 'tv',
    plays: { S01E01: [{ daysAgo: 300 }], S01E02: [{ daysAgo: 299 }], S01E03: [{ daysAgo: 298 }] },
  },
  {
    title: 'Severance',
    year: 2022,
    tvdbId: 371980,
    episodes: { 1: 2 },
    episodeSizeGb: 1.4,
    root: 'tv',
  },
  {
    title: 'The Office (US)',
    year: 2005,
    tvdbId: 73244,
    episodes: { 1: 3 },
    episodeSizeGb: 0.4,
    root: 'tv',
    plays: { S01E03: [{ daysAgo: 10, user: 'alice' }] },
  },
  // In Sonarr with files, not in any Plex library: arr_only.
  {
    title: 'The Wire',
    year: 2002,
    tvdbId: 79126,
    episodes: { 1: 2 },
    episodeSizeGb: 1.2,
    root: 'tv-not-in-plex',
  },
  // In Sonarr with no files: ignored.
  { title: 'Fallout', year: 2024, tvdbId: 416744, episodes: {}, episodeSizeGb: 0, root: 'tv' },
];

export const movieFolder = (m: Pick<Movie, 'title' | 'year' | 'tmdbId'>) =>
  `${m.title} (${m.year}) {tmdb-${m.tmdbId}}`;
export const seriesFolder = (s: Pick<Series, 'title' | 'year' | 'tvdbId'>) =>
  `${s.title} (${s.year}) {tvdb-${s.tvdbId}}`;
export const episodeKey = (season: number, episode: number) =>
  `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
