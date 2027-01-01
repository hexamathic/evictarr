import type { MatchStatus, MediaType } from '../media.js';

/** Value types a rule field can have. They decide which operators apply. */
export type FieldType = 'date' | 'number' | 'bytes' | 'string' | 'enum' | 'tags' | 'bool';
export type FieldSource = 'media' | 'plex' | 'tautulli' | 'watch' | 'arr' | 'seerr';

/**
 * What rules are evaluated against: one media_item, flattened. Built by the server from the
 * cache so evaluation never needs a network call.
 */
export interface RuleSubject {
  type: MediaType;
  title: string;
  year: number | null;
  matchStatus: MatchStatus;
  library: string | null;
  plexAddedAt: string | null;
  plexLastViewedAt: string | null;
  plexViewCount: number | null;
  tautulliLastPlayed: string | null;
  tautulliPlayCount: number | null;
  /** Most recent of Tautulli last played and Plex last viewed. */
  lastWatchedAt: string | null;
  /** Tautulli play count when known, otherwise Plex view count. */
  playCount: number | null;
  arrAddedAt: string | null;
  sizeBytes: number | null;
  releaseDate: string | null;
  arrInstance: string | null;
  tags: string[];
  genres: string[];
  qualityProfile: string | null;
  monitored: boolean | null;
  status: string | null;
  rating: number | null;
  /**
   * Seerr requests (declined and failed ones left out). All null when Seerr is not configured,
   * so rules on them never match on missing data (only `isEmpty` does).
   */
  seerrRequested: boolean | null;
  /** Requester names, oldest request first, without repeats. */
  seerrRequestedBy: string[] | null;
  /** The latest request. */
  seerrRequestedAt: string | null;
  seerrRequestCount: number | null;
  /**
   * Where the item lives, for the scope check of a referenced list ("in list", decision 69).
   * Not rule fields.
   */
  plexSectionId: string | null;
  arrServiceId: number | null;
}

export type FieldValue = string | number | boolean | string[] | null;

export interface FieldDef {
  id: string;
  label: string;
  source: FieldSource;
  type: FieldType;
  description?: string;
  /** Allowed values for enum fields. */
  options?: readonly { value: string; label: string }[];
  /** Field only makes sense for this media type. */
  mediaType?: MediaType;
  get: (s: RuleSubject) => FieldValue;
}

export const fieldSourceLabels: Record<FieldSource, string> = {
  watch: 'Watch history',
  plex: 'Plex',
  tautulli: 'Tautulli',
  arr: 'Sonarr / Radarr',
  seerr: 'Seerr requests',
  media: 'Media',
};

const arrStatusOptions = [
  { value: 'continuing', label: 'Continuing (series)' },
  { value: 'ended', label: 'Ended (series)' },
  { value: 'upcoming', label: 'Upcoming (series)' },
  { value: 'released', label: 'Released (movie)' },
  { value: 'inCinemas', label: 'In cinemas (movie)' },
  { value: 'announced', label: 'Announced (movie)' },
  { value: 'deleted', label: 'Deleted from TMDb/TVDb' },
] as const;

const matchStatusOptions = [
  { value: 'matched', label: 'Matched' },
  { value: 'unmatched', label: 'Not in Sonarr/Radarr' },
  { value: 'ambiguous', label: 'Ambiguous' },
  { value: 'arr_only', label: 'Not in Plex' },
] as const;

/**
 * The rule field registry. Add a field here and it is available to the evaluator, the API
 * validation and the rule builder UI.
 */
export const fields = [
  {
    id: 'watch.lastWatched',
    label: 'Last watched',
    source: 'watch',
    type: 'date',
    description: 'Most recent play from Tautulli or Plex. Empty if never watched.',
    get: (s) => s.lastWatchedAt,
  },
  {
    id: 'watch.playCount',
    label: 'Play count',
    source: 'watch',
    type: 'number',
    description:
      'The higher of the Tautulli play count (all users) and the Plex view count. Empty if neither is known.',
    get: (s) => s.playCount,
  },
  {
    id: 'tautulli.lastPlayed',
    label: 'Last played (Tautulli)',
    source: 'tautulli',
    type: 'date',
    get: (s) => s.tautulliLastPlayed,
  },
  {
    id: 'tautulli.playCount',
    label: 'Play count (Tautulli)',
    source: 'tautulli',
    type: 'number',
    get: (s) => s.tautulliPlayCount,
  },
  {
    id: 'plex.addedAt',
    label: 'Added to Plex',
    source: 'plex',
    type: 'date',
    get: (s) => s.plexAddedAt,
  },
  {
    id: 'plex.lastViewedAt',
    label: 'Last viewed (Plex)',
    source: 'plex',
    type: 'date',
    description: 'Only covers the Plex account whose token is configured.',
    get: (s) => s.plexLastViewedAt,
  },
  {
    id: 'plex.viewCount',
    label: 'View count (Plex)',
    source: 'plex',
    type: 'number',
    description: 'Only covers the Plex account whose token is configured.',
    get: (s) => s.plexViewCount,
  },
  {
    id: 'plex.library',
    label: 'Plex library',
    source: 'plex',
    type: 'string',
    get: (s) => s.library,
  },
  {
    id: 'arr.added',
    label: 'Added to Sonarr/Radarr',
    source: 'arr',
    type: 'date',
    get: (s) => s.arrAddedAt,
  },
  {
    id: 'arr.sizeOnDisk',
    label: 'Size on disk',
    source: 'arr',
    type: 'bytes',
    get: (s) => s.sizeBytes,
  },
  {
    id: 'arr.releaseDate',
    label: 'Release date',
    source: 'arr',
    type: 'date',
    get: (s) => s.releaseDate,
  },
  { id: 'arr.tags', label: 'Tags', source: 'arr', type: 'tags', get: (s) => s.tags },
  { id: 'arr.genres', label: 'Genres', source: 'arr', type: 'tags', get: (s) => s.genres },
  {
    id: 'arr.qualityProfile',
    label: 'Quality profile',
    source: 'arr',
    type: 'string',
    get: (s) => s.qualityProfile,
  },
  {
    id: 'arr.instance',
    label: 'Sonarr/Radarr instance',
    source: 'arr',
    type: 'string',
    get: (s) => s.arrInstance,
  },
  { id: 'arr.monitored', label: 'Monitored', source: 'arr', type: 'bool', get: (s) => s.monitored },
  {
    id: 'arr.status',
    label: 'Status',
    source: 'arr',
    type: 'enum',
    options: arrStatusOptions,
    get: (s) => s.status,
  },
  {
    id: 'arr.rating',
    label: 'Rating',
    source: 'arr',
    type: 'number',
    description:
      'IMDb rating for movies (TMDb if missing), TVDb rating for series. A 0 from Sonarr/Radarr counts as no rating.',
    get: (s) => s.rating,
  },
  {
    id: 'seerr.requested',
    label: 'Requested',
    source: 'seerr',
    type: 'bool',
    description:
      'Someone requested it in Seerr (declined and failed requests do not count). Empty when Seerr is not configured.',
    get: (s) => s.seerrRequested,
  },
  {
    id: 'seerr.requestedBy',
    label: 'Requested by',
    source: 'seerr',
    type: 'tags',
    description: 'The users who requested it in Seerr.',
    get: (s) => s.seerrRequestedBy,
  },
  {
    id: 'seerr.requestedAt',
    label: 'Last requested',
    source: 'seerr',
    type: 'date',
    description:
      'The most recent Seerr request, so "more than 90 days ago" only matches when every request is that old. Empty if never requested.',
    get: (s) => s.seerrRequestedAt,
  },
  {
    id: 'seerr.requestCount',
    label: 'Request count',
    source: 'seerr',
    type: 'number',
    description: 'Seerr requests for it (0 if never requested).',
    get: (s) => s.seerrRequestCount,
  },
  { id: 'media.title', label: 'Title', source: 'media', type: 'string', get: (s) => s.title },
  { id: 'media.year', label: 'Year', source: 'media', type: 'number', get: (s) => s.year },
  {
    id: 'media.matchStatus',
    label: 'Match status',
    source: 'media',
    type: 'enum',
    options: matchStatusOptions,
    get: (s) => s.matchStatus,
  },
] as const satisfies readonly FieldDef[];

export type FieldId = (typeof fields)[number]['id'];

const byId = new Map<string, FieldDef>(fields.map((f) => [f.id, f]));

export function getField(id: string): FieldDef | undefined {
  return byId.get(id);
}
