import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PlexMetadata } from '../integrations/plex/client.js';
import { RadarrMovie } from '../integrations/radarr/client.js';
import { SonarrSeries } from '../integrations/sonarr/client.js';
import { TautulliMediaInfoRow } from '../integrations/tautulli/client.js';
import * as f from '../../test/msw/fixtures.js';
import { matchMedia, resolveCandidates, type ArrCandidate, type MatchInput } from './match.js';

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
