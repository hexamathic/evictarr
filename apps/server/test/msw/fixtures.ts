/**
 * Hand-built fixtures modelled on real Sonarr v4, Radarr v5, Tautulli v2 and Plex responses
 * (trimmed to the fields Evictarr reads, plus a few extra fields to prove unknown keys are tolerated).
 *
 * Scenario used across tests:
 * - Inception: Plex (new agent GUIDs) + Tautulli + in both Radarr instances; path picks "radarr".
 * - The Matrix: Plex legacy agent GUID (imdb only) -> matched to Radarr by imdb id.
 * - Home Video: no external ids -> unmatched.
 * - Dune: in both Radarr instances with equally similar paths -> ambiguous.
 * - Tenet: in Radarr with a file but not in Plex -> arr_only. "Not Downloaded" has no file -> ignored.
 * - Breaking Bad: Plex + Tautulli + Sonarr by tvdb.
 * - Unknown Show: Plex only -> unmatched.
 * - The Wire: Sonarr with files, not in Plex -> arr_only. "Upcoming Show" has no files -> ignored.
 *
 * Seerr requests (seerrRequests):
 * - Inception: requested by Alice (Radarr) and in 4K by Bob (Radarr 4K, told apart by is4k and
 *   externalServiceId/externalServiceId4k).
 * - Breaking Bad: requested twice (Carol, then Alice for a later season), matched by tvdb.
 * - The Matrix: Bob's request was declined -> no requests, but the Seerr media id is known.
 * - Tenet: requested by Dave (arr_only item).
 * - A request for a title that is not in the library is ignored.
 */

export const PLEX_URL = 'http://plex.test:32400';
export const PLEX_TOKEN = 'plex-token-abc123';
export const TAUTULLI_URL = 'http://tautulli.test:8181';
export const TAUTULLI_KEY = 'tautulli-key-0001';
export const SONARR_URL = 'http://sonarr.test:8989';
export const SONARR_KEY = 'sonarr-key-0001';
export const RADARR_URL = 'http://radarr.test:7878';
export const RADARR_KEY = 'radarr-key-0001';
export const RADARR4K_URL = 'http://radarr4k.test:7879';
export const RADARR4K_KEY = 'radarr4k-key-0001';
export const SEERR_URL = 'http://seerr.test:5055';
export const SEERR_KEY = 'seerr-key-0001';

const ts = (iso: string) => Math.floor(Date.parse(iso) / 1000);

export const plexServerRoot = {
  MediaContainer: {
    size: 2,
    machineIdentifier: 'abc123machine',
    friendlyName: 'TestPlex',
    version: '1.41.3.9314-a0bfb8370',
    myPlex: true,
  },
};

export const plexSections = {
  MediaContainer: {
    size: 3,
    Directory: [
      {
        key: '1',
        title: 'Movies',
        type: 'movie',
        agent: 'tv.plex.agents.movie',
        Location: [{ id: 1, path: '/data/media/movies' }],
      },
      {
        key: '2',
        title: 'TV Shows',
        type: 'show',
        agent: 'tv.plex.agents.series',
        Location: [{ id: 2, path: '/data/media/tv' }],
      },
      { key: '3', title: 'Music', type: 'artist', agent: 'tv.plex.agents.music' },
    ],
  },
};

export const plexMovies = [
  {
    ratingKey: '101',
    key: '/library/metadata/101',
    guid: 'plex://movie/5d7768ba96b655001fdc0408',
    type: 'movie',
    title: 'Inception',
    year: 2010,
    thumb: '/library/metadata/101/thumb/1700000000',
    addedAt: ts('2023-01-10T12:00:00Z'),
    lastViewedAt: ts('2024-05-01T20:00:00Z'),
    viewCount: 2,
    originallyAvailableAt: '2010-07-15',
    Media: [
      {
        id: 1,
        Part: [
          {
            id: 1,
            file: '/data/media/movies/Inception (2010)/Inception (2010).mkv',
            size: 12_000_000_000,
          },
        ],
      },
    ],
    Guid: [{ id: 'imdb://tt1375666' }, { id: 'tmdb://27205' }, { id: 'tvdb://525' }],
  },
  {
    ratingKey: '102',
    guid: 'com.plexapp.agents.imdb://tt0133093?lang=en',
    type: 'movie',
    title: 'The Matrix',
    year: 1999,
    thumb: '/library/metadata/102/thumb/1700000000',
    addedAt: ts('2022-03-01T12:00:00Z'),
    Media: [
      {
        Part: [
          { file: '/data/media/movies/The Matrix (1999)/The Matrix.mkv', size: 8_000_000_000 },
        ],
      },
    ],
  },
  {
    ratingKey: '103',
    guid: 'local://103',
    type: 'movie',
    title: 'Home Video',
    addedAt: ts('2021-06-01T12:00:00Z'),
    Media: [{ Part: [{ file: '/data/media/movies/Home Video/home.mp4', size: 1_000_000_000 }] }],
  },
  {
    ratingKey: '104',
    guid: 'plex://movie/5d776d1847dd6e001f6f002f',
    type: 'movie',
    title: 'Dune',
    year: 2021,
    addedAt: ts('2023-11-01T12:00:00Z'),
    Media: [{ Part: [{ file: '/media/Dune (2021)/Dune.mkv', size: 20_000_000_000 }] }],
    Guid: [{ id: 'imdb://tt1160419' }, { id: 'tmdb://438631' }],
  },
];

export const plexShows = [
  {
    ratingKey: '201',
    guid: 'plex://show/5d9c086c46115600200aa2fe',
    type: 'show',
    title: 'Breaking Bad',
    year: 2008,
    thumb: '/library/metadata/201/thumb/1700000000',
    addedAt: ts('2020-01-01T12:00:00Z'),
    lastViewedAt: ts('2023-08-01T20:00:00Z'),
    viewCount: 40,
    leafCount: 62,
    viewedLeafCount: 40,
    Guid: [{ id: 'imdb://tt0903747' }, { id: 'tmdb://1396' }, { id: 'tvdb://81189' }],
  },
  {
    ratingKey: '202',
    guid: 'plex://show/5d9c0000000000000000beef',
    type: 'show',
    title: 'Unknown Show',
    year: 2019,
    addedAt: ts('2024-01-01T12:00:00Z'),
    leafCount: 8,
    viewedLeafCount: 0,
    Guid: [{ id: 'tvdb://999999' }],
  },
];

export const tautulliLibraries = [
  { section_id: 1, section_name: 'Movies', section_type: 'movie', count: 4, is_active: 1 },
  { section_id: '2', section_name: 'TV Shows', section_type: 'show', count: '2', is_active: 1 },
];

export const tautulliMediaInfo: Record<string, unknown[]> = {
  '1': [
    {
      rating_key: '101',
      title: 'Inception',
      year: 2010,
      media_type: 'movie',
      added_at: String(ts('2023-01-10T12:00:00Z')),
      last_played: ts('2024-06-15T21:00:00Z'),
      play_count: 3,
      file_size: '12000000000',
    },
    {
      rating_key: '102',
      title: 'The Matrix',
      year: '1999',
      media_type: 'movie',
      added_at: ts('2022-03-01T12:00:00Z'),
      last_played: null,
      play_count: null,
    },
    { rating_key: 103, title: 'Home Video', media_type: 'movie', last_played: '', play_count: 0 },
  ],
  '2': [
    {
      rating_key: '201',
      title: 'Breaking Bad',
      year: 2008,
      media_type: 'show',
      last_played: ts('2023-08-01T20:00:00Z'),
      play_count: 41,
    },
  ],
};

/**
 * Tautulli get_history rows by the movie's or show's ratingKey (episodes carry the show's key as
 * grandparent_rating_key). Consistent with tautulliMediaInfo.
 */
export const tautulliHistory: Record<string, { date: number; user_id: number; user: string }[]> = {
  '101': [
    { date: ts('2024-06-15T21:00:00Z'), user_id: 1, user: 'alice' },
    { date: ts('2024-03-01T20:00:00Z'), user_id: 2, user: 'bob' },
    { date: ts('2023-02-01T20:00:00Z'), user_id: 1, user: 'alice' },
  ],
  '201': [{ date: ts('2023-08-01T20:00:00Z'), user_id: 1, user: 'alice' }],
};

export const radarrMovies = [
  {
    id: 1,
    title: 'Inception',
    titleSlug: '27205',
    year: 2010,
    tmdbId: 27205,
    imdbId: 'tt1375666',
    path: '/movies/Inception (2010)',
    added: '2023-01-10T11:00:00Z',
    inCinemas: '2010-07-15T00:00:00Z',
    digitalRelease: '2010-12-07T00:00:00Z',
    status: 'released',
    monitored: true,
    hasFile: true,
    sizeOnDisk: 12_000_000_000,
    qualityProfileId: 4,
    tags: [1],
    genres: ['Action', 'Science Fiction'],
    ratings: {
      imdb: { votes: 2500000, value: 8.8, type: 'user' },
      tmdb: { votes: 35000, value: 8.4, type: 'user' },
    },
    movieFile: {
      id: 11,
      path: '/movies/Inception (2010)/Inception (2010).mkv',
      size: 12_000_000_000,
    },
    alternateTitles: [],
  },
  {
    id: 2,
    title: 'The Matrix',
    year: 1999,
    tmdbId: 603,
    imdbId: 'tt0133093',
    path: '/movies/The Matrix (1999)',
    added: '2022-03-01T11:00:00Z',
    status: 'released',
    monitored: true,
    hasFile: true,
    sizeOnDisk: 8_000_000_000,
    qualityProfileId: 4,
    tags: [],
    genres: ['Action'],
  },
  {
    id: 3,
    title: 'Tenet',
    year: 2020,
    tmdbId: 577922,
    imdbId: 'tt6723592',
    path: '/movies/Tenet (2020)',
    added: '2021-01-01T00:00:00Z',
    monitored: false,
    hasFile: true,
    sizeOnDisk: 15_000_000_000,
    qualityProfileId: 4,
    tags: [],
  },
  {
    id: 4,
    title: 'Not Downloaded',
    year: 2027,
    tmdbId: 111,
    path: '/movies/Not Downloaded (2027)',
    monitored: true,
    hasFile: false,
    sizeOnDisk: 0,
  },
  {
    id: 5,
    title: 'Dune',
    year: 2021,
    tmdbId: 438631,
    imdbId: 'tt1160419',
    path: '/movies/Dune (2021)',
    added: '2023-11-01T11:00:00Z',
    monitored: true,
    hasFile: true,
    sizeOnDisk: 20_000_000_000,
  },
];

export const radarr4kMovies = [
  {
    id: 7,
    title: 'Inception',
    year: 2010,
    tmdbId: 27205,
    imdbId: 'tt1375666',
    path: '/movies4k/Inception (2010)',
    added: '2023-02-01T11:00:00Z',
    monitored: true,
    hasFile: true,
    sizeOnDisk: 60_000_000_000,
  },
  {
    id: 8,
    title: 'Dune',
    year: 2021,
    tmdbId: 438631,
    path: '/movies4k/Dune (2021)',
    added: '2023-11-02T11:00:00Z',
    monitored: true,
    hasFile: true,
    sizeOnDisk: 70_000_000_000,
  },
];

export const sonarrSeries = [
  {
    id: 1,
    title: 'Breaking Bad',
    titleSlug: 'breaking-bad',
    year: 2008,
    tvdbId: 81189,
    tmdbId: 1396,
    imdbId: 'tt0903747',
    path: '/tv/Breaking Bad',
    added: '2019-12-31T00:00:00Z',
    firstAired: '2008-01-20T00:00:00Z',
    status: 'ended',
    monitored: true,
    qualityProfileId: 1,
    tags: [2],
    genres: ['Crime', 'Drama'],
    ratings: { votes: 30000, value: 9.5 },
    statistics: {
      seasonCount: 5,
      episodeFileCount: 62,
      episodeCount: 62,
      totalEpisodeCount: 62,
      sizeOnDisk: 150_000_000_000,
      percentOfEpisodes: 100,
    },
    seasons: [],
  },
  {
    id: 2,
    title: 'The Wire',
    year: 2002,
    tvdbId: 79126,
    path: '/tv/The Wire',
    added: '2020-05-01T00:00:00Z',
    status: 'ended',
    monitored: false,
    statistics: { episodeFileCount: 10, episodeCount: 60, sizeOnDisk: 30_000_000_000 },
  },
  {
    id: 3,
    title: 'Upcoming Show',
    year: 2027,
    tvdbId: 424242,
    path: '/tv/Upcoming Show',
    status: 'upcoming',
    monitored: true,
    statistics: { episodeFileCount: 0, sizeOnDisk: 0 },
  },
];

export const arrTags = [
  { id: 1, label: 'keep' },
  { id: 2, label: 'family' },
];
export const arrQualityProfiles = [
  { id: 1, name: 'HD-1080p' },
  { id: 4, name: 'Ultra-HD' },
];

const TB = 1000 ** 4;
const GB = 1000 ** 3;
/**
 * The container's own mounts, all on one small system disk (same figures, a moment apart), as
 * every instance reports them; never media.
 */
const systemMounts = (free: number) => [
  { path: '/', label: null, freeSpace: free, totalSpace: 915 * GB },
  { path: '/config', label: null, freeSpace: free, totalSpace: 915 * GB },
  { path: '/downloads', label: null, freeSpace: free, totalSpace: 915 * GB },
  { path: '/proc', label: 'proc', freeSpace: 0, totalSpace: 0 },
];
/**
 * `/api/v3/diskspace` and `/api/v3/rootfolder` per instance, shaped like a real setup with two NAS
 * volumes: a 45 TB one holding /tv and /movies, a 9.9 TB flash one holding /tv-flash and
 * /movies-flash. Sonarr's /diskspace lists none of them (its mount lookup returns / for the
 * shares), but its root folders carry their own free and total space. Radarr sees the shares as
 * mounts; its root folders have free space only. Radarr 4K has its own, nearly full /data4k.
 */
export const arrDisks = {
  sonarr: {
    diskspace: systemMounts(456 * GB),
    rootfolder: [
      { id: 1, path: '/tv/', accessible: true, freeSpace: 2.6 * TB, totalSpace: 45 * TB },
      { id: 2, path: '/tv-flash', accessible: true, freeSpace: 1021 * GB, totalSpace: 9.9 * TB },
    ],
  },
  radarr: {
    diskspace: [
      ...systemMounts(455.5 * GB),
      { path: '/movies', label: null, freeSpace: 2.59 * TB, totalSpace: 45 * TB },
      { path: '/movies-flash', label: null, freeSpace: 1020 * GB, totalSpace: 9.9 * TB },
    ],
    rootfolder: [
      { id: 1, path: '/movies', accessible: true, freeSpace: 2.59 * TB },
      { id: 2, path: '/movies-flash', accessible: true, freeSpace: 1020 * GB },
    ],
  },
  radarr4k: {
    diskspace: [
      ...systemMounts(455 * GB),
      { path: '/data4k', label: null, freeSpace: 0.9 * TB, totalSpace: 12 * TB },
    ],
    rootfolder: [{ id: 1, path: '/data4k/movies', accessible: true, freeSpace: 0.9 * TB }],
  },
};

/**
 * Seerr users as the request API returns them. The email and token prove that only names are
 * ever kept.
 */
const seerrUser = (id: number, displayName: string, extra: Record<string, unknown> = {}) => ({
  id,
  displayName,
  email: `${displayName.toLowerCase()}@example.test`,
  plexToken: `user-plex-token-${id}`,
  userType: 1,
  permissions: 32,
  avatar: '/avatar.png',
  createdAt: '2020-01-01T00:00:00.000Z',
  updatedAt: '2020-01-01T00:00:00.000Z',
  requestCount: 1,
  ...extra,
});

const seerrMedia = (m: {
  id: number;
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  tvdbId?: number | null;
  externalServiceId?: number | null;
  externalServiceId4k?: number | null;
  ratingKey?: string | null;
}) => ({
  tvdbId: null,
  externalServiceId: null,
  externalServiceId4k: null,
  ratingKey: null,
  status: 5,
  status4k: 1,
  imdbId: null,
  createdAt: '2020-01-01T00:00:00.000Z',
  updatedAt: '2020-01-01T00:00:00.000Z',
  serviceUrl: 'http://radarr.internal/movie/1',
  ...m,
});

const inceptionMedia = seerrMedia({
  id: 10,
  mediaType: 'movie',
  tmdbId: 27205,
  externalServiceId: 1,
  externalServiceId4k: 7,
  ratingKey: '101',
});
const breakingBadMedia = seerrMedia({
  id: 11,
  mediaType: 'tv',
  tmdbId: 1396,
  tvdbId: 81189,
  externalServiceId: 1,
  ratingKey: '201',
});

export const seerrRequests = [
  {
    id: 1,
    status: 5,
    type: 'movie',
    is4k: false,
    createdAt: '2023-01-05T10:00:00.000Z',
    updatedAt: '2023-01-06T10:00:00.000Z',
    media: inceptionMedia,
    requestedBy: seerrUser(1, 'Alice'),
    modifiedBy: null,
    serverId: 0,
    profileId: 4,
    rootFolder: '/movies',
  },
  {
    id: 2,
    status: 2,
    type: 'movie',
    is4k: true,
    createdAt: '2023-01-20T10:00:00.000Z',
    updatedAt: '2023-01-20T10:00:00.000Z',
    media: inceptionMedia,
    requestedBy: seerrUser(2, 'Bob'),
  },
  {
    id: 3,
    status: 5,
    type: 'tv',
    is4k: false,
    createdAt: '2019-12-30T10:00:00.000Z',
    updatedAt: '2019-12-30T10:00:00.000Z',
    media: breakingBadMedia,
    requestedBy: seerrUser(3, 'Carol', {
      displayName: '',
      username: 'carol',
      plexUsername: 'carolp',
    }),
    seasons: [{ id: 1, seasonNumber: 1, status: 5 }],
  },
  {
    id: 4,
    status: 2,
    type: 'tv',
    is4k: false,
    createdAt: '2024-02-01T10:00:00.000Z',
    updatedAt: '2024-02-01T10:00:00.000Z',
    media: breakingBadMedia,
    requestedBy: seerrUser(1, 'Alice'),
    seasons: [{ id: 2, seasonNumber: 5, status: 2 }],
  },
  {
    id: 5,
    status: 3,
    type: 'movie',
    is4k: false,
    createdAt: '2022-02-01T10:00:00.000Z',
    updatedAt: '2022-02-02T10:00:00.000Z',
    media: seerrMedia({ id: 12, mediaType: 'movie', tmdbId: 603 }),
    requestedBy: seerrUser(2, 'Bob'),
  },
  {
    id: 6,
    status: 2,
    type: 'movie',
    is4k: false,
    createdAt: '2020-12-20T10:00:00.000Z',
    updatedAt: '2020-12-20T10:00:00.000Z',
    media: seerrMedia({ id: 13, mediaType: 'movie', tmdbId: 577922, externalServiceId: 3 }),
    requestedBy: seerrUser(4, 'Dave'),
  },
  {
    id: 7,
    status: 1,
    type: 'movie',
    is4k: false,
    createdAt: '2024-05-01T10:00:00.000Z',
    updatedAt: '2024-05-01T10:00:00.000Z',
    media: seerrMedia({ id: 14, mediaType: 'movie', tmdbId: 999999 }),
    requestedBy: seerrUser(2, 'Bob'),
  },
];
