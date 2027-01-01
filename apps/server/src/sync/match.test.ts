import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { evaluateCondition, type Operator } from '@evictarr/shared';
import type { mediaItem } from '../db/schema.js';
import { toRuleSubject } from '../media/subject.js';
import { PlexMetadata } from '../integrations/plex/client.js';
import { RadarrMovie } from '../integrations/radarr/client.js';
import { SeerrRequest } from '../integrations/seerr/client.js';
import { SonarrSeries } from '../integrations/sonarr/client.js';
import { TautulliMediaInfoRow } from '../integrations/tautulli/client.js';
import * as f from '../../test/msw/fixtures.js';
import {
  attachSeerrRequests,
  matchMedia,
  normaliseArr,
  resolveCandidates,
  type ArrCandidate,
  type MatchInput,
  type MediaRecord,
  type SeerrFacts,
} from './match.js';

const parse = <S extends z.ZodType>(s: S, v: unknown) => z.array(s).parse(v) as z.infer<S>[];

function scenario(overrides: Partial<MatchInput> = {}): MatchInput {
  return {
    plex: [
      {
        sectionId: '1',
        sectionTitle: 'Movies',
        sectionType: 'movie',
        items: parse(PlexMetadata, f.plexMovies),
      },
      {
        sectionId: '2',
        sectionTitle: 'TV Shows',
        sectionType: 'show',
        items: parse(PlexMetadata, f.plexShows),
      },
    ],
    tautulli: parse(TautulliMediaInfoRow, [
      ...f.tautulliMediaInfo['1']!,
      ...f.tautulliMediaInfo['2']!,
    ]),
    arr: [
      {
        serviceId: 10,
        serviceName: 'Radarr',
        kind: 'radarr',
        items: parse(RadarrMovie, f.radarrMovies),
        tags: new Map([[1, 'keep']]),
        qualityProfiles: new Map([[4, 'Ultra-HD']]),
      },
      {
        serviceId: 11,
        serviceName: 'Radarr 4K',
        kind: 'radarr',
        items: parse(RadarrMovie, f.radarr4kMovies),
      },
      {
        serviceId: 20,
        serviceName: 'Sonarr',
        kind: 'sonarr',
        items: parse(SonarrSeries, f.sonarrSeries),
        tags: new Map([[2, 'family']]),
      },
    ],
    ...overrides,
  };
}

const byTitle = (records: ReturnType<typeof matchMedia>, title: string, status?: string) => {
  const r = records.find((x) => x.title === title && (!status || x.matchStatus === status));
  if (!r) throw new Error(`no record for ${title}`);
  return r;
};

describe('matchMedia', () => {
  const records = matchMedia(scenario());

  it('joins Plex, Tautulli and Radarr by tmdb id, picking the instance by path', () => {
    const r = byTitle(records, 'Inception', 'matched');
    expect(r).toMatchObject({
      type: 'movie',
      plexRatingKey: '101',
      plexLibraryTitle: 'Movies',
      tmdbId: 27205,
      imdbId: 'tt1375666',
      arrServiceId: 10,
      arrId: 1,
      sizeBytes: 12_000_000_000,
      tautulliPlayCount: 3,
      tautulliLastPlayed: '2024-06-15T21:00:00.000Z',
      plexLastViewedAt: '2024-05-01T20:00:00.000Z',
      plexViewCount: 2,
      plexAddedAt: '2023-01-10T12:00:00.000Z',
      arrAddedAt: '2023-01-10T11:00:00.000Z',
      releaseDate: '2010-07-15T00:00:00.000Z',
    });
    expect(r.facts).toMatchObject({
      arrInstance: 'Radarr',
      tags: ['keep'],
      qualityProfile: 'Ultra-HD',
      genres: ['Action', 'Science Fiction'],
      rating: 8.8,
      monitored: true,
      titleSlug: '27205',
    });
  });

  it('keeps the other instance copy that Plex does not have as arr_only', () => {
    const r = byTitle(records, 'Inception', 'arr_only');
    expect(r).toMatchObject({
      arrServiceId: 11,
      arrId: 7,
      plexRatingKey: null,
      sizeBytes: 60_000_000_000,
    });
  });

  it('falls back to imdb for legacy agents', () => {
    expect(byTitle(records, 'The Matrix')).toMatchObject({
      matchStatus: 'matched',
      arrId: 2,
      imdbId: 'tt0133093',
      tmdbId: 603, // filled in from Radarr
      tautulliPlayCount: 0,
      tautulliLastPlayed: null,
    });
  });

  it('flags Plex items without ids as unmatched, using Plex file sizes', () => {
    expect(byTitle(records, 'Home Video')).toMatchObject({
      matchStatus: 'unmatched',
      arrServiceId: null,
      sizeBytes: 1_000_000_000,
      tautulliPlayCount: 0,
    });
  });

  it('flags ties between instances as ambiguous with the candidates in facts', () => {
    const r = byTitle(records, 'Dune');
    expect(r.matchStatus).toBe('ambiguous');
    expect(r.arrServiceId).toBeNull();
    expect(r.facts.arrCandidates).toEqual([
      { serviceId: 10, serviceName: 'Radarr', arrId: 5, path: '/movies/Dune (2021)' },
      { serviceId: 11, serviceName: 'Radarr 4K', arrId: 8, path: '/movies4k/Dune (2021)' },
    ]);
    // Ambiguous candidates are in Plex, so they must not also appear as arr_only.
    expect(records.filter((x) => x.title === 'Dune')).toHaveLength(1);
  });

  it('matches series to Sonarr by tvdb id', () => {
    expect(byTitle(records, 'Breaking Bad')).toMatchObject({
      type: 'series',
      matchStatus: 'matched',
      arrServiceId: 20,
      arrId: 1,
      sizeBytes: 150_000_000_000,
      tautulliPlayCount: 41,
      facts: expect.objectContaining({
        tags: ['family'],
        titleSlug: 'breaking-bad',
        status: 'ended',
        watchedEpisodeCount: 40,
        episodeCount: 62,
      }),
    });
    expect(byTitle(records, 'Unknown Show')).toMatchObject({
      matchStatus: 'unmatched',
      sizeBytes: null,
      tautulliPlayCount: null,
    });
  });

  it('adds arr items with files that Plex lacks, and skips ones without files', () => {
    expect(byTitle(records, 'Tenet')).toMatchObject({ matchStatus: 'arr_only', arrId: 3 });
    expect(byTitle(records, 'The Wire')).toMatchObject({ matchStatus: 'arr_only', type: 'series' });
    expect(records.find((r) => r.title === 'Not Downloaded')).toBeUndefined();
    expect(records.find((r) => r.title === 'Upcoming Show')).toBeUndefined();
  });

  it('produces the expected totals', () => {
    const counts = records.reduce<Record<string, number>>((acc, r) => {
      acc[r.matchStatus] = (acc[r.matchStatus] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual({ matched: 3, unmatched: 2, ambiguous: 1, arr_only: 3 });
  });

  it("keeps Sonarr/Radarr's own ids for the delete identity check", () => {
    expect(byTitle(records, 'Inception', 'matched').facts.arrIds).toEqual({
      tmdbId: 27205,
      tvdbId: null,
      imdbId: 'tt1375666',
    });
    expect(byTitle(records, 'Tenet', 'arr_only').facts.arrIds).toMatchObject({ tmdbId: 577922 });
  });

  it('flags several Plex items claiming one arr item as ambiguous, without arr data', () => {
    const movies = parse(PlexMetadata, f.plexMovies);
    const matrix = movies.find((m) => m.title === 'The Matrix')!;
    const input = scenario();
    input.plex.push({
      sectionId: '9',
      sectionTitle: 'Kids Movies',
      sectionType: 'movie',
      items: [{ ...matrix, ratingKey: '901' }],
    });
    const dupes = matchMedia(input).filter((r) => r.title === 'The Matrix');
    expect(dupes).toHaveLength(2);
    for (const r of dupes) {
      expect(r).toMatchObject({ matchStatus: 'ambiguous', arrServiceId: null, arrId: null });
      expect(r.facts).toMatchObject({ duplicateInPlex: 2, arrCandidates: [{ arrId: 2 }] });
      expect(r.facts.arrIds).toBeUndefined();
    }
  });

  it('does not match movies to series ids or vice versa', () => {
    // Inception has tvdb://525 in Plex; that must never match a Sonarr series with tvdb 525.
    const out = matchMedia(
      scenario({
        arr: [
          {
            serviceId: 20,
            serviceName: 'Sonarr',
            kind: 'sonarr',
            items: parse(SonarrSeries, [
              { id: 99, title: 'Other', tvdbId: 525, statistics: { episodeFileCount: 1 } },
            ]),
          },
        ],
      }),
    );
    expect(byTitle(out, 'Inception').matchStatus).toBe('unmatched');
  });

  it('works without Tautulli and without any arr instance', () => {
    const out = matchMedia(scenario({ tautulli: [], arr: [] }));
    expect(out.every((r) => r.matchStatus === 'unmatched')).toBe(true);
    expect(byTitle(out, 'Inception').tautulliPlayCount).toBeNull();
  });

  it('ignores non-video Plex sections', () => {
    const out = matchMedia(
      scenario({
        plex: [
          {
            sectionId: '3',
            sectionTitle: 'Music',
            sectionType: 'artist',
            items: parse(PlexMetadata, f.plexMovies),
          },
        ],
        arr: [],
      }),
    );
    expect(out).toEqual([]);
  });
});

describe('normaliseArr ratings', () => {
  const radarr = (ratings: unknown) =>
    normaliseArr({
      serviceId: 10,
      serviceName: 'Radarr',
      kind: 'radarr',
      items: parse(RadarrMovie, [{ ...f.radarrMovies[0], ratings }]),
    })[0]!.facts;
  const sonarr = (ratings: unknown) =>
    normaliseArr({
      serviceId: 20,
      serviceName: 'Sonarr',
      kind: 'sonarr',
      items: parse(SonarrSeries, [{ ...f.sonarrSeries[0], ratings }]),
    })[0]!.facts;

  it.each<[string, () => Record<string, unknown>, number | null, string | null]>([
    [
      'Radarr prefers IMDb',
      () => radarr({ imdb: { value: 8.8 }, tmdb: { value: 8.4 } }),
      8.8,
      'imdb',
    ],
    ['Radarr falls back to TMDb', () => radarr({ tmdb: { value: 8.4 } }), 8.4, 'tmdb'],
    ['Radarr without either', () => radarr({ rottenTomatoes: { value: 87 } }), null, null],
    ['Radarr without ratings', () => radarr(undefined), null, null],
    ['Sonarr with a value', () => sonarr({ votes: 30000, value: 9.5 }), 9.5, 'tvdb'],
    ['Sonarr without a value', () => sonarr({ votes: 0 }), null, null],
    // Sonarr/Radarr send 0 for "no rating".
    ['Sonarr unrated (0)', () => sonarr({ votes: 0, value: 0 }), null, null],
    ['Radarr new on TMDb (0)', () => radarr({ tmdb: { votes: 0, value: 0 } }), null, null],
    [
      'Radarr IMDb 0 falls back to TMDb',
      () => radarr({ imdb: { value: 0 }, tmdb: { value: 7.1 } }),
      7.1,
      'tmdb',
    ],
    [
      'Radarr IMDb and TMDb 0',
      () => radarr({ imdb: { value: 0 }, tmdb: { value: 0 } }),
      null,
      null,
    ],
  ])('%s', (_name, facts, rating, ratingSource) => {
    expect(facts()).toMatchObject({ rating, ratingSource });
  });

  it('an unrated series is empty for arr.rating rules, not below 5', () => {
    const subject = toRuleSubject({
      type: 'series',
      title: 'New Show',
      matchStatus: 'matched',
      facts: sonarr({ votes: 0, value: 0 }),
    } as typeof mediaItem.$inferSelect);
    const check = (op: Operator, value?: number) =>
      evaluateCondition({ kind: 'condition', field: 'arr.rating', op, value }, subject, Date.now())
        .result;
    expect(check('isEmpty')).toBe(true);
    expect(check('lt', 5)).toBe(false);
  });
});

describe('resolveCandidates', () => {
  const cand = (serviceId: number, path: string | null, hasFiles = true): ArrCandidate => ({
    serviceId,
    serviceName: `s${serviceId}`,
    arrId: 1,
    type: 'movie',
    title: 'X',
    year: null,
    tmdbId: 1,
    tvdbId: null,
    imdbId: null,
    path,
    sizeBytes: 0,
    hasFiles,
    addedAt: null,
    releaseDate: null,
    facts: {},
  });

  it('prefers the only candidate that has files', () => {
    const r = resolveCandidates([cand(1, '/a/X', false), cand(2, '/b/Y')], ['/z/X']);
    expect(r).toMatchObject({ status: 'matched', candidate: { serviceId: 2 } });
  });

  it('is ambiguous when no path information is available', () => {
    expect(resolveCandidates([cand(1, null), cand(2, null)], []).status).toBe('ambiguous');
  });

  it('is unmatched with no candidates', () => {
    expect(resolveCandidates([], ['/x']).status).toBe('unmatched');
  });
});

describe('matchMedia with Seerr', () => {
  const seerrOf = (records: MediaRecord[], title: string, status?: string) =>
    byTitle(records, title, status).facts.seerr as SeerrFacts;
  const requests = parse(SeerrRequest, f.seerrRequests);

  it('leaves facts.seerr out when Seerr is not configured', () => {
    for (const r of matchMedia(scenario())) expect(r.facts.seerr).toBeUndefined();
    for (const r of matchMedia(scenario({ seerr: null }))) expect(r.facts.seerr).toBeUndefined();
  });

  it('attaches the fixture requests', () => {
    const records = matchMedia(scenario({ seerr: requests }));
    const inception = seerrOf(records, 'Inception', 'matched');
    expect(inception).toEqual({
      mediaId: 10,
      tmdbId: 27205,
      requests: [
        {
          id: 1,
          user: 'Alice',
          userId: 1,
          requestedAt: '2023-01-05T10:00:00.000Z',
          status: 5,
          is4k: false,
        },
      ],
    });
    // The 4K request goes to the Radarr 4K copy (arr id 7 = externalServiceId4k).
    expect(seerrOf(records, 'Inception', 'arr_only').requests.map((r) => r.user)).toEqual(['Bob']);
    const bb = seerrOf(records, 'Breaking Bad');
    expect(bb.mediaId).toBe(11);
    expect(bb.requests.map((r) => [r.user, r.requestedAt])).toEqual([
      ['carol', '2019-12-30T10:00:00.000Z'],
      ['Alice', '2024-02-01T10:00:00.000Z'],
    ]);
    // Declined: no request, but the media id is known.
    expect(seerrOf(records, 'The Matrix')).toEqual({ mediaId: 12, tmdbId: 603, requests: [] });
    expect(seerrOf(records, 'Tenet').requests.map((r) => r.user)).toEqual(['Dave']);
    // Never requested.
    expect(seerrOf(records, 'The Wire')).toEqual({ mediaId: null, tmdbId: null, requests: [] });
  });

  it('never stores emails or tokens', () => {
    const text = JSON.stringify(matchMedia(scenario({ seerr: requests })));
    expect(text).not.toMatch(/@example\.test|user-plex-token/);
  });
});

describe('attachSeerrRequests', () => {
  const record = (r: Partial<MediaRecord> & { title: string }): MediaRecord =>
    ({
      type: 'movie',
      tmdbId: null,
      tvdbId: null,
      arrId: null,
      facts: {},
      ...r,
    }) as MediaRecord;
  const request = (
    r: { media: Partial<SeerrRequest['media']> } & Partial<Omit<SeerrRequest, 'media'>>,
  ): SeerrRequest => ({
    id: 1,
    status: 2,
    type: 'movie',
    is4k: false,
    createdAt: '2024-01-01T00:00:00.000Z',
    requestedBy: { id: 1, displayName: 'Alice' },
    ...r,
    media: { id: 100, tmdbId: 1, ...r.media },
  });

  /** [name, records, requests, expected users per record title] */
  it.each<[string, MediaRecord[], SeerrRequest[], Record<string, string[]>]>([
    [
      'movie by tmdb id',
      [record({ title: 'A', tmdbId: 1 }), record({ title: 'B', tmdbId: 2 })],
      [request({ media: { tmdbId: 1 } })],
      { A: ['Alice'], B: [] },
    ],
    [
      'series by tvdb id first',
      [
        record({ title: 'S1', type: 'series', tvdbId: 7, tmdbId: 1 }),
        record({ title: 'S2', type: 'series', tvdbId: 8, tmdbId: 1 }),
      ],
      [request({ type: 'tv', media: { tmdbId: 1, tvdbId: 8 } })],
      { S1: [], S2: ['Alice'] },
    ],
    [
      'series falls back to tmdb id without a tvdb id',
      [record({ title: 'S', type: 'series', tmdbId: 5 })],
      [request({ type: 'tv', media: { tmdbId: 5, tvdbId: null } })],
      { S: ['Alice'] },
    ],
    [
      'series falls back to tmdb id when no item has its tvdb id',
      [record({ title: 'S', type: 'series', tvdbId: 1, tmdbId: 5 })],
      [request({ type: 'tv', media: { tmdbId: 5, tvdbId: 99 } })],
      { S: ['Alice'] },
    ],
    [
      'a movie request never matches a series with the same tmdb id',
      [record({ title: 'S', type: 'series', tmdbId: 1 })],
      [request({ media: { tmdbId: 1 } })],
      { S: [] },
    ],
    [
      'the type comes from the media when the request has none',
      [record({ title: 'S', type: 'series', tmdbId: 1 })],
      [request({ type: undefined, media: { tmdbId: 1, mediaType: 'tv' } })],
      { S: ['Alice'] },
    ],
    [
      '4K request goes to the copy with externalServiceId4k',
      [record({ title: 'HD', tmdbId: 1, arrId: 3 }), record({ title: '4K', tmdbId: 1, arrId: 9 })],
      [
        request({ is4k: true, media: { tmdbId: 1, externalServiceId: 3, externalServiceId4k: 9 } }),
        request({
          id: 2,
          requestedBy: { id: 2, displayName: 'Bob' },
          media: { tmdbId: 1, externalServiceId: 3, externalServiceId4k: 9 },
        }),
      ],
      { HD: ['Bob'], '4K': ['Alice'] },
    ],
    [
      "Plex's ratingKey decides before a stale arr id",
      [
        record({ title: 'HD', tmdbId: 1, arrId: 3, plexRatingKey: '50' }),
        record({ title: '4K', tmdbId: 1, arrId: 9 }),
      ],
      [request({ media: { tmdbId: 1, ratingKey: '50', externalServiceId: 9 } })],
      { HD: ['Alice'], '4K': [] },
    ],
    [
      'a 4K request uses ratingKey4k',
      [
        record({ title: 'HD', tmdbId: 1, arrId: 3, plexRatingKey: '50' }),
        record({ title: '4K', tmdbId: 1, arrId: 3, plexRatingKey: '60' }),
      ],
      [request({ is4k: true, media: { tmdbId: 1, ratingKey: '50', ratingKey4k: '60' } })],
      { HD: [], '4K': ['Alice'] },
    ],
    [
      'a ratingKey no copy has falls back to the arr id',
      [
        record({ title: 'HD', tmdbId: 1, arrId: 3, plexRatingKey: '50' }),
        record({ title: '4K', tmdbId: 1, arrId: 9 }),
      ],
      [request({ is4k: true, media: { tmdbId: 1, ratingKey4k: '77', externalServiceId4k: 9 } })],
      { HD: [], '4K': ['Alice'] },
    ],
    [
      'the same request id twice (paging newest first during the fetch) counts once',
      [record({ title: 'A', tmdbId: 1 })],
      [request({ id: 5, media: { tmdbId: 1 } }), request({ id: 5, media: { tmdbId: 1 } })],
      { A: ['Alice'] },
    ],
    [
      'no external id: every copy gets the request',
      [record({ title: 'HD', tmdbId: 1, arrId: 3 }), record({ title: '4K', tmdbId: 1, arrId: 9 })],
      [request({ is4k: true, media: { tmdbId: 1 } })],
      { HD: ['Alice'], '4K': ['Alice'] },
    ],
    [
      'an external id both copies share (ids are per instance): every copy',
      [record({ title: 'HD', tmdbId: 1, arrId: 3 }), record({ title: '4K', tmdbId: 1, arrId: 3 })],
      [request({ media: { tmdbId: 1, externalServiceId: 3 } })],
      { HD: ['Alice'], '4K': ['Alice'] },
    ],
    [
      'an external id no copy has: every copy',
      [record({ title: 'HD', tmdbId: 1, arrId: 3 }), record({ title: '4K', tmdbId: 1, arrId: 9 })],
      [request({ media: { tmdbId: 1, externalServiceId: 42 } })],
      { HD: ['Alice'], '4K': ['Alice'] },
    ],
    [
      'declined and failed requests are left out',
      [record({ title: 'A', tmdbId: 1 })],
      [request({ status: 3, media: { tmdbId: 1 } }), request({ status: 4, media: { tmdbId: 1 } })],
      { A: [] },
    ],
    [
      'requests are oldest first, whatever order Seerr sends them in',
      [record({ title: 'A', tmdbId: 1 })],
      [
        request({ createdAt: '2024-05-01T00:00:00Z', media: { tmdbId: 1 } }),
        request({
          id: 2,
          createdAt: '2023-05-01T00:00:00Z',
          requestedBy: { id: 2, displayName: 'Bob' },
          media: { tmdbId: 1 },
        }),
      ],
      { A: ['Bob', 'Alice'] },
    ],
    [
      'user names fall back to username, Plex/Jellyfin name, then the id',
      [record({ title: 'A', tmdbId: 1 })],
      [
        request({ requestedBy: { id: 1, displayName: ' ', username: 'u1' }, media: { tmdbId: 1 } }),
        request({ id: 2, requestedBy: { id: 2, jellyfinUsername: 'jf' }, media: { tmdbId: 1 } }),
        request({ id: 3, requestedBy: { id: 3 }, media: { tmdbId: 1 } }),
        request({ id: 4, requestedBy: null, media: { tmdbId: 1 } }),
      ],
      { A: ['u1', 'jf', 'User 3', 'Unknown user'] },
    ],
    [
      'requests for titles not in the library are ignored',
      [record({ title: 'A', tmdbId: 1 })],
      [request({ media: { tmdbId: 2 } })],
      { A: [] },
    ],
  ])('%s', (_name, records, requests, expected) => {
    attachSeerrRequests(records, requests);
    const actual = Object.fromEntries(
      records.map((r) => [r.title, (r.facts.seerr as SeerrFacts).requests.map((q) => q.user)]),
    );
    expect(actual).toEqual(expected);
  });

  it('puts the media id on every copy, even when the request is for one of them', () => {
    // Deleting the copies one at a time must still clear Seerr once the last one goes.
    const records = [
      record({ title: 'HD', tmdbId: 1, arrId: 3 }),
      record({ title: '4K', tmdbId: 1, arrId: 9 }),
    ];
    attachSeerrRequests(records, [
      request({ is4k: true, media: { id: 7, tmdbId: 1, externalServiceId4k: 9 } }),
    ]);
    expect(records.map((r) => r.facts.seerr)).toEqual([
      { mediaId: 7, tmdbId: 1, requests: [] },
      { mediaId: 7, tmdbId: 1, requests: [expect.objectContaining({ user: 'Alice' })] },
    ]);
  });

  it('keeps the newest media id and the requests date as ISO', () => {
    const records = [record({ title: 'A', tmdbId: 1 })];
    attachSeerrRequests(records, [
      request({ createdAt: '2024-01-02 10:00:00', media: { id: 2, tmdbId: 1 } }),
      request({ id: 2, createdAt: '2023-01-01T00:00:00Z', media: { id: 1, tmdbId: 1 } }),
    ]);
    const f = records[0]!.facts.seerr as SeerrFacts;
    expect(f.mediaId).toBe(2);
    expect(f.requests.map((r) => r.requestedAt)).toEqual([
      '2023-01-01T00:00:00.000Z',
      new Date('2024-01-02 10:00:00').toISOString(),
    ]);
  });
});
