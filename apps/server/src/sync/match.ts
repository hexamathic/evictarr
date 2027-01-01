import type { MatchStatus, MediaType } from '@evictarr/shared';
import type { PlexMetadata } from '../integrations/plex/client.js';
import type { RadarrMovie } from '../integrations/radarr/client.js';
import {
  SEERR_REQUEST_DECLINED,
  SEERR_REQUEST_FAILED,
  seerrUserName,
  type SeerrRequest,
} from '../integrations/seerr/client.js';
import type { SonarrSeries } from '../integrations/sonarr/client.js';
import type { TautulliMediaInfoRow } from '../integrations/tautulli/client.js';
import { unixToIso } from '../integrations/http.js';
import { parsePlexGuids } from './guids.js';
import { commonSuffixSegments, dirname } from './paths.js';

export interface PlexSectionInput {
  sectionId: string;
  sectionTitle: string;
  /** Plex section type: "movie" | "show". */
  sectionType: string;
  items: PlexMetadata[];
}

export type ArrInstanceInput =
  | {
      serviceId: number;
      serviceName: string;
      kind: 'radarr';
      items: RadarrMovie[];
      tags?: Map<number, string>;
      qualityProfiles?: Map<number, string>;
    }
  | {
      serviceId: number;
      serviceName: string;
      kind: 'sonarr';
      items: SonarrSeries[];
      tags?: Map<number, string>;
      qualityProfiles?: Map<number, string>;
    };

export interface MatchInput {
  plex: PlexSectionInput[];
  /** Tautulli get_library_media_info rows (all sections). */
  tautulli: TautulliMediaInfoRow[];
  arr: ArrInstanceInput[];
  /**
   * Seerr requests, or null/undefined when Seerr is not configured: then items get no
   * `facts.seerr` at all, which keeps "no data" apart from "never requested".
   */
  seerr?: SeerrRequest[] | null;
}

/** One Seerr request as cached in `facts.seerr.requests`. Only the requester's name is kept. */
export interface SeerrRequestFact {
  id: number;
  user: string;
  userId: number | null;
  requestedAt: string;
  status: number;
  is4k: boolean;
}

/**
 * `facts.seerr`: the title's Seerr media entry (from any request, declined ones included; its
 * TMDB id feeds the Seerr link) and its requests, oldest first (declined and failed ones left out).
 */
export interface SeerrFacts {
  mediaId: number | null;
  tmdbId: number | null;
  requests: SeerrRequestFact[];
}

/** The ids Sonarr/Radarr itself has, kept for the identity check before a delete. */
const arrIdsOf = (c: ArrCandidate) => ({ tmdbId: c.tmdbId, tvdbId: c.tvdbId, imdbId: c.imdbId });

/** A normalised Sonarr/Radarr item. */
export interface ArrCandidate {
  serviceId: number;
  serviceName: string;
  arrId: number;
  type: MediaType;
  title: string;
  year: number | null;
  tmdbId: number | null;
  tvdbId: number | null;
  imdbId: string | null;
  path: string | null;
  sizeBytes: number;
  hasFiles: boolean;
  addedAt: string | null;
  releaseDate: string | null;
  facts: Record<string, unknown>;
}

/** One row of the unified cache, ready to upsert into media_item. */
export interface MediaRecord {
  type: MediaType;
  title: string;
  year: number | null;
  tmdbId: number | null;
  tvdbId: number | null;
  imdbId: string | null;
  plexRatingKey: string | null;
  plexSectionId: string | null;
  plexLibraryTitle: string | null;
  plexGuid: string | null;
  plexThumb: string | null;
  plexAddedAt: string | null;
  plexLastViewedAt: string | null;
  plexViewCount: number | null;
  tautulliLastPlayed: string | null;
  tautulliPlayCount: number | null;
  arrServiceId: number | null;
  arrId: number | null;
  arrPath: string | null;
  sizeBytes: number | null;
  arrAddedAt: string | null;
  releaseDate: string | null;
  matchStatus: MatchStatus;
  facts: Record<string, unknown>;
}

const isoOrNull = (v: string | undefined): string | null => {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

const earliest = (...dates: (string | undefined)[]): string | null => {
  const ts = dates.map((d) => (d ? Date.parse(d) : NaN)).filter((t) => !Number.isNaN(t));
  return ts.length ? new Date(Math.min(...ts)).toISOString() : null;
};

const mapLabels = (ids: number[] | undefined, names?: Map<number, string>) =>
  (ids ?? []).map((id) => names?.get(id) ?? String(id));

/**
 * A rating value, or null when there is none. Sonarr/Radarr send 0 for "no rating" (their
 * `Ratings` is never null), and IMDb, TMDb and TVDb have no real 0, so only a value > 0 counts.
 * Votes are not a signal: other sources have real values with 0 votes.
 */
const usableRating = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;

export function normaliseArr(input: ArrInstanceInput): ArrCandidate[] {
  const base = { serviceId: input.serviceId, serviceName: input.serviceName };
  if (input.kind === 'radarr') {
    return input.items.map((m) => {
      const ratings = m.ratings as Record<string, { value?: number } | undefined> | undefined;
      const imdb = usableRating(ratings?.imdb?.value);
      const tmdb = usableRating(ratings?.tmdb?.value);
      const rating = imdb ?? tmdb;
      return {
        ...base,
        arrId: m.id,
        type: 'movie',
        title: m.title,
        year: m.year ?? null,
        tmdbId: m.tmdbId || null,
        tvdbId: null,
        imdbId: m.imdbId || null,
        path: m.path ?? null,
        sizeBytes: m.sizeOnDisk ?? m.movieFile?.size ?? 0,
        hasFiles: m.hasFile ?? (m.sizeOnDisk ?? 0) > 0,
        addedAt: isoOrNull(m.added),
        releaseDate: earliest(m.digitalRelease, m.physicalRelease, m.inCinemas),
        facts: {
          arrInstance: input.serviceName,
          tags: mapLabels(m.tags, input.tags),
          genres: m.genres ?? [],
          monitored: m.monitored ?? null,
          status: m.status ?? null,
          qualityProfile:
            m.qualityProfileId !== undefined
              ? (input.qualityProfiles?.get(m.qualityProfileId) ?? null)
              : null,
          rating,
          ratingSource: imdb !== null ? 'imdb' : tmdb !== null ? 'tmdb' : null,
          titleSlug: m.titleSlug ?? null,
        },
      } satisfies ArrCandidate;
    });
  }
  return input.items.map((s) => ({
    ...base,
    arrId: s.id,
    type: 'series',
    title: s.title,
    year: s.year ?? null,
    tmdbId: s.tmdbId || null,
    tvdbId: s.tvdbId || null,
    imdbId: s.imdbId || null,
    path: s.path ?? null,
    sizeBytes: s.statistics?.sizeOnDisk ?? 0,
    hasFiles: (s.statistics?.episodeFileCount ?? 0) > 0 || (s.statistics?.sizeOnDisk ?? 0) > 0,
    addedAt: isoOrNull(s.added),
    releaseDate: isoOrNull(s.firstAired),
    facts: {
      arrInstance: input.serviceName,
      tags: mapLabels(s.tags, input.tags),
      genres: s.genres ?? [],
      monitored: s.monitored ?? null,
      status: s.status ?? null,
      qualityProfile:
        s.qualityProfileId !== undefined
          ? (input.qualityProfiles?.get(s.qualityProfileId) ?? null)
          : null,
      rating: usableRating(s.ratings?.value),
      ratingSource: usableRating(s.ratings?.value) !== null ? 'tvdb' : null,
      episodeFileCount: s.statistics?.episodeFileCount ?? null,
      episodeCount: s.statistics?.episodeCount ?? null,
      titleSlug: s.titleSlug ?? null,
    },
  }));
}

class Index {
  private readonly map = new Map<string, ArrCandidate[]>();
  add(key: string | number | null, c: ArrCandidate) {
    if (key === null) return;
    const k = String(key);
    const list = this.map.get(k);
    if (list) list.push(c);
    else this.map.set(k, [c]);
  }
  get(key: string | number | null): ArrCandidate[] {
    return key === null ? [] : (this.map.get(String(key)) ?? []);
  }
}

const arrKey = (c: { serviceId: number; arrId: number }) => `${c.serviceId}:${c.arrId}`;

/** Paths Plex reports for an item: file folders for movies, show folders for shows. */
function plexPaths(item: PlexMetadata): string[] {
  const files = (item.Media ?? []).flatMap((m) => (m.Part ?? []).map((p) => p.file));
  const dirs = files.filter((f): f is string => !!f).map(dirname);
  const locations = (item.Location ?? []).map((l) => l.path);
  return [...new Set([...dirs, ...locations])];
}

export type Resolution =
  | { status: 'matched'; candidate: ArrCandidate }
  | { status: 'unmatched' }
  | { status: 'ambiguous'; candidates: ArrCandidate[] };

/** Choose between several arr items for the same title by comparing paths with Plex. */
export function resolveCandidates(candidates: ArrCandidate[], paths: string[]): Resolution {
  if (candidates.length === 0) return { status: 'unmatched' };
  if (candidates.length === 1) return { status: 'matched', candidate: candidates[0]! };

  // Prefer items that actually have files on disk.
  const withFiles = candidates.filter((c) => c.hasFiles);
  const pool = withFiles.length > 0 ? withFiles : candidates;
  if (pool.length === 1) return { status: 'matched', candidate: pool[0]! };

  const scored = pool.map((c) => ({
    c,
    score: c.path ? Math.max(0, ...paths.map((p) => commonSuffixSegments(p, c.path!))) : 0,
  }));
  scored.sort((a, b) => b.score - a.score);
  const [best, second] = scored;
  if (best && best.score > 0 && (!second || best.score > second.score)) {
    return { status: 'matched', candidate: best.c };
  }
  return { status: 'ambiguous', candidates: pool };
}

/**
 * Build the unified media cache:
 * Plex ratingKey <-> Tautulli rating_key (same id), Plex GUIDs -> Radarr by tmdb / Sonarr by tvdb
 * (imdb as a fallback). Arr items with files that Plex does not have become `arr_only` records.
 * Pure: no I/O, so it is easy to test.
 */
export function matchMedia(input: MatchInput): MediaRecord[] {
  const tautulli = new Map(input.tautulli.map((r) => [r.rating_key, r]));

  const movies = { tmdb: new Index(), imdb: new Index() };
  const series = { tvdb: new Index(), tmdb: new Index(), imdb: new Index() };
  const allArr: ArrCandidate[] = [];
  for (const inst of input.arr) {
    for (const c of normaliseArr(inst)) {
      allArr.push(c);
      if (c.type === 'movie') {
        movies.tmdb.add(c.tmdbId, c);
        movies.imdb.add(c.imdbId, c);
      } else {
        series.tvdb.add(c.tvdbId, c);
        series.tmdb.add(c.tmdbId, c);
        series.imdb.add(c.imdbId, c);
      }
    }
  }

  const claimed = new Set<string>();
  const records: MediaRecord[] = [];
  /** Plex records matched to each arr item, to catch several Plex items claiming one. */
  const matchedBy = new Map<
    string,
    { record: MediaRecord; plexSize: number; candidate: ArrCandidate }[]
  >();

  for (const section of input.plex) {
    const type: MediaType | null =
      section.sectionType === 'movie' ? 'movie' : section.sectionType === 'show' ? 'series' : null;
    if (!type) continue;

    for (const item of section.items) {
      const ids = parsePlexGuids(item.guid, item.Guid);
      const lookups =
        type === 'movie'
          ? [movies.tmdb.get(ids.tmdbId), movies.imdb.get(ids.imdbId)]
          : [series.tvdb.get(ids.tvdbId), series.tmdb.get(ids.tmdbId), series.imdb.get(ids.imdbId)];
      const candidates = lookups.find((l) => l.length > 0) ?? [];
      const resolution = resolveCandidates(candidates, plexPaths(item));
      // Only the chosen item is "in Plex". The other instance's copy (e.g. a 4K file that Plex
      // does not have) stays unclaimed and becomes arr_only. Ambiguous items claim all of them.
      if (resolution.status === 'matched') claimed.add(arrKey(resolution.candidate));
      if (resolution.status === 'ambiguous')
        for (const c of resolution.candidates) claimed.add(arrKey(c));

      const t = tautulli.get(item.ratingKey);
      const plexSize = (item.Media ?? [])
        .flatMap((m) => m.Part ?? [])
        .reduce((sum, p) => sum + (p.size ?? 0), 0);
      const arr = resolution.status === 'matched' ? resolution.candidate : null;

      const facts: Record<string, unknown> = { ...(arr?.facts ?? {}) };
      if (arr) facts.arrIds = arrIdsOf(arr);
      if (item.leafCount !== undefined) facts.episodeCount ??= item.leafCount;
      if (item.viewedLeafCount !== undefined) facts.watchedEpisodeCount = item.viewedLeafCount;
      if (resolution.status === 'ambiguous') {
        facts.arrCandidates = resolution.candidates.map((c) => ({
          serviceId: c.serviceId,
          serviceName: c.serviceName,
          arrId: c.arrId,
          path: c.path,
        }));
      }

      const record: MediaRecord = {
        type,
        title: item.title,
        year: item.year ?? arr?.year ?? null,
        tmdbId: ids.tmdbId ?? arr?.tmdbId ?? null,
        tvdbId: ids.tvdbId ?? arr?.tvdbId ?? null,
        imdbId: ids.imdbId ?? arr?.imdbId ?? null,
        plexRatingKey: item.ratingKey,
        plexSectionId: section.sectionId,
        plexLibraryTitle: section.sectionTitle,
        plexGuid: item.guid ?? null,
        plexThumb: item.thumb ?? null,
        plexAddedAt: unixToIso(item.addedAt),
        plexLastViewedAt: unixToIso(item.lastViewedAt),
        plexViewCount: item.viewCount ?? null,
        tautulliLastPlayed: unixToIso(t?.last_played),
        tautulliPlayCount: t ? (t.play_count ?? 0) : null,
        arrServiceId: arr?.serviceId ?? null,
        arrId: arr?.arrId ?? null,
        arrPath: arr?.path ?? null,
        sizeBytes: arr ? arr.sizeBytes : plexSize > 0 ? plexSize : null,
        arrAddedAt: arr?.addedAt ?? null,
        releaseDate: arr?.releaseDate ?? isoOrNull(item.originallyAvailableAt),
        matchStatus: resolution.status,
        facts,
      };
      records.push(record);
      if (arr) {
        const k = arrKey(arr);
        matchedBy.set(k, [...(matchedBy.get(k) ?? []), { record, plexSize, candidate: arr }]);
      }
    }
  }

  // The same Sonarr/Radarr item in several Plex items (the title is in two libraries, or Plex
  // has a duplicate): deleting one would delete the files of all of them, and the size would be
  // counted twice. Flag them as ambiguous instead of guessing which one is meant.
  for (const claims of matchedBy.values()) {
    if (claims.length < 2) continue;
    for (const { record, plexSize } of claims) {
      const { arrIds: _ids, ...facts } = record.facts;
      Object.assign(record, {
        matchStatus: 'ambiguous',
        arrServiceId: null,
        arrId: null,
        arrPath: null,
        sizeBytes: plexSize > 0 ? plexSize : null,
        facts: {
          ...facts,
          duplicateInPlex: claims.length,
          arrCandidates: [
            {
              serviceId: claims[0]!.candidate.serviceId,
              serviceName: claims[0]!.candidate.serviceName,
              arrId: claims[0]!.candidate.arrId,
              path: claims[0]!.candidate.path,
            },
          ],
        },
      });
    }
  }

  for (const c of allArr) {
    if (claimed.has(arrKey(c)) || !c.hasFiles) continue;
    records.push({
      type: c.type,
      title: c.title,
      year: c.year,
      tmdbId: c.tmdbId,
      tvdbId: c.tvdbId,
      imdbId: c.imdbId,
      plexRatingKey: null,
      plexSectionId: null,
      plexLibraryTitle: null,
      plexGuid: null,
      plexThumb: null,
      plexAddedAt: null,
      plexLastViewedAt: null,
      plexViewCount: null,
      tautulliLastPlayed: null,
      tautulliPlayCount: null,
      arrServiceId: c.serviceId,
      arrId: c.arrId,
      arrPath: c.path,
      sizeBytes: c.sizeBytes,
      arrAddedAt: c.addedAt,
      releaseDate: c.releaseDate,
      matchStatus: 'arr_only',
      facts: { ...c.facts, arrIds: arrIdsOf(c) },
    });
  }

  if (input.seerr) attachSeerrRequests(records, input.seerr);
  return records;
}

/**
 * Attach Seerr requests to the records they are for (mutates `facts.seerr`). Movies are matched
 * by TMDB id, series by TVDB id and then TMDB id. When several records hold the title (e.g. the
 * Radarr and Radarr 4K copies), `requestTargets` picks the one the request is for (or all). The
 * Seerr media id goes on every copy either way.
 * Every record gets `facts.seerr`, so "no requests" is distinct from "Seerr not configured". Pure.
 */
export function attachSeerrRequests(records: MediaRecord[], requests: SeerrRequest[]): void {
  const movies = new Map<number, MediaRecord[]>();
  const seriesTvdb = new Map<number, MediaRecord[]>();
  const seriesTmdb = new Map<number, MediaRecord[]>();
  const add = (map: Map<number, MediaRecord[]>, key: number | null, r: MediaRecord) => {
    if (key === null) return;
    const list = map.get(key);
    if (list) list.push(r);
    else map.set(key, [r]);
  };
  const facts = new Map<MediaRecord, SeerrFacts>();
  for (const r of records) {
    const f: SeerrFacts = { mediaId: null, tmdbId: null, requests: [] };
    facts.set(r, f);
    r.facts.seerr = f;
    if (r.type === 'movie') add(movies, r.tmdbId, r);
    else {
      add(seriesTvdb, r.tvdbId, r);
      add(seriesTmdb, r.tmdbId, r);
    }
  }

  // One entry per request id: Overseerr ignores sortDirection and pages newest first, so a
  // request created during the fetch can arrive twice. The later copy wins.
  const unique = [...new Map(requests.map((r) => [r.id, r])).values()];
  const ordered = unique.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const req of ordered) {
    const kind = req.type ?? req.media.mediaType;
    if (!kind) continue;
    const m = req.media;
    const candidates =
      kind === 'movie'
        ? (movies.get(m.tmdbId) ?? [])
        : ((m.tvdbId ? seriesTvdb.get(m.tvdbId) : undefined) ?? seriesTmdb.get(m.tmdbId) ?? []);
    if (candidates.length === 0) continue;
    // Seerr has one media entry per title, whichever copy a request is for, so every copy
    // knows it (the request itself goes only to the copy it is for).
    for (const c of candidates) {
      const f = facts.get(c)!;
      // Requests are oldest first, so the newest request's media entry wins.
      f.mediaId = m.id;
      f.tmdbId = m.tmdbId;
    }
    const targets = requestTargets(candidates, req);

    const requestedAt = isoOrNull(req.createdAt);
    const keep =
      requestedAt !== null &&
      req.status !== SEERR_REQUEST_DECLINED &&
      req.status !== SEERR_REQUEST_FAILED;
    if (!keep) continue;
    for (const t of targets) {
      facts.get(t)!.requests.push({
        id: req.id,
        user: seerrUserName(req.requestedBy),
        userId: req.requestedBy?.id ?? null,
        requestedAt,
        status: req.status,
        is4k: req.is4k === true,
      });
    }
  }
}

/**
 * Which of several copies of a title a request is for. Plex's ratingKey (Seerr's `ratingKey` or
 * `ratingKey4k`) decides first; then the Sonarr/Radarr item id (`externalServiceId(4k)`), which
 * can be stale or the same number in two instances. If neither picks exactly one, every copy
 * gets the request. Pure.
 */
function requestTargets(candidates: MediaRecord[], req: SeerrRequest): MediaRecord[] {
  if (candidates.length < 2) return candidates;
  const m = req.media;
  const is4k = req.is4k === true;
  const ratingKey = is4k ? m.ratingKey4k : m.ratingKey;
  if (ratingKey) {
    const byKey = candidates.filter((c) => c.plexRatingKey === ratingKey);
    if (byKey.length === 1) return byKey;
  }
  const arrId = is4k ? m.externalServiceId4k : m.externalServiceId;
  if (arrId != null) {
    const byArr = candidates.filter((c) => c.arrId === arrId);
    if (byArr.length === 1) return byArr;
  }
  return candidates;
}
