import { z } from 'zod';
import { HttpClient, IntegrationError } from '../http.js';
import type { ServiceConnection } from '../arr/client.js';

/** Tautulli wraps every response: { response: { result: 'success'|'error', message, data } }. */
const Envelope = z.object({
  response: z.object({
    result: z.enum(['success', 'error']),
    message: z.string().nullable().optional(),
    data: z.unknown(),
  }),
});

// Tautulli returns most numbers as numbers but some installs/versions return strings.
const numberish = z.union([z.number(), z.string()]).transform((v) => (v === '' ? null : Number(v)));
const optionalNumberish = numberish.nullable().optional();

export const TautulliInfo = z.looseObject({ tautulli_version: z.string().optional() });

export const TautulliLibrary = z.looseObject({
  section_id: numberish,
  section_name: z.string(),
  section_type: z.string(),
  count: optionalNumberish,
  is_active: optionalNumberish,
});
export type TautulliLibrary = z.infer<typeof TautulliLibrary>;

export const TautulliMediaInfoRow = z.looseObject({
  rating_key: z.union([z.string(), z.number()]).transform(String),
  title: z.string().optional(),
  year: optionalNumberish,
  media_type: z.string().optional(),
  added_at: optionalNumberish,
  last_played: optionalNumberish,
  play_count: optionalNumberish,
  file_size: optionalNumberish,
});
export type TautulliMediaInfoRow = z.infer<typeof TautulliMediaInfoRow>;

const MediaInfoPage = z.looseObject({
  recordsTotal: optionalNumberish,
  recordsFiltered: optionalNumberish,
  data: z.array(TautulliMediaInfoRow),
});

export const TautulliHistoryRow = z.looseObject({
  /** Start of the play, unix seconds. */
  date: optionalNumberish,
  user_id: optionalNumberish,
  media_type: z.string().nullable().optional(),
  /** Movie or episode title. */
  title: z.string().nullable().optional(),
  /** Show title, for episodes. */
  grandparent_title: z.string().nullable().optional(),
  year: optionalNumberish,
});

const HistoryPage = z.looseObject({
  recordsTotal: optionalNumberish,
  recordsFiltered: optionalNumberish,
  data: z.array(TautulliHistoryRow),
});

/** Plays of one item according to Tautulli's history, fetched right before an auto-delete. */
export interface TautulliItemHistory {
  /** Most recent play, unix seconds, or null if never played. */
  lastPlayed: number | null;
  plays: number;
}

/**
 * A refreshing get_library_media_info makes Tautulli fetch the whole library from Plex before it
 * answers, which can take minutes on a large library and modest hardware.
 */
const REFRESH_TIMEOUT_MS = 10 * 60_000;

const normTitle = (t: string) => t.trim().toLowerCase();

export interface TautulliClientOptions extends ServiceConnection {
  pageSize?: number;
  refreshTimeoutMs?: number;
}

export class TautulliClient {
  private readonly http: HttpClient;
  private readonly pageSize: number;
  private readonly refreshTimeoutMs: number;

  constructor(conn: TautulliClientOptions) {
    this.http = new HttpClient({
      service: 'Tautulli',
      baseUrl: `${conn.url.replace(/\/+$/, '')}/api/v2`,
      query: { apikey: conn.apiKey },
      timeoutMs: conn.timeoutMs ?? 60_000,
    });
    this.pageSize = conn.pageSize ?? 1000;
    this.refreshTimeoutMs = conn.refreshTimeoutMs ?? REFRESH_TIMEOUT_MS;
  }

  private async cmd<S extends z.ZodType>(
    cmd: string,
    schema: S,
    params: Record<string, string | number | undefined> = {},
    timeoutMs?: number,
  ): Promise<z.infer<S>> {
    const body = await this.http.getJson('', Envelope, { query: { cmd, ...params }, timeoutMs });
    // Check the result first: error envelopes carry `data: {}` that would not match the schema.
    if (body.response.result !== 'success') {
      throw new IntegrationError(
        'Tautulli',
        `Tautulli ${cmd} failed: ${body.response.message ?? 'unknown error'}`,
      );
    }
    const parsed = schema.safeParse(body.response.data);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new IntegrationError(
        'Tautulli',
        `Unexpected response from Tautulli ${cmd}: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
        undefined,
        { cause: parsed.error },
      );
    }
    return parsed.data as z.infer<S>;
  }

  getInfo() {
    return this.cmd('get_tautulli_info', TautulliInfo);
  }

  getLibraries(): Promise<TautulliLibrary[]> {
    return this.cmd('get_libraries', z.array(TautulliLibrary));
  }

  /**
   * Last play and play count of one movie or show (all users), newest row only. Shows are
   * looked up by grandparent_rating_key, so every episode counts.
   */
  async getItemHistory(
    ratingKey: string,
    mediaType: 'movie' | 'series',
  ): Promise<TautulliItemHistory> {
    const page = await this.cmd('get_history', HistoryPage, {
      [mediaType === 'movie' ? 'rating_key' : 'grandparent_rating_key']: ratingKey,
      start: 0,
      length: 1,
      order_column: 'date',
      order_dir: 'desc',
    });
    const latest = page.data[0]?.date ?? null;
    return {
      lastPlayed: latest !== null && latest > 0 ? latest : null,
      plays: page.recordsFiltered ?? page.recordsTotal ?? page.data.length,
    };
  }

  /**
   * Plays of a movie or show found by title rather than ratingKey, for plays Tautulli recorded
   * under an older ratingKey (Plex gives an item a new one after Fix Match, an agent change, or
   * a folder move with "empty trash"): get_history by the current key never sees those.
   * Tautulli's search matches anywhere in the title, so the rows are filtered here to the exact
   * title (and, for movies, the year when both sides have one). It can still over-count, e.g. two
   * shows with the same name, which only makes the item look more watched: the safe direction.
   * Reads at most `maxPages` pages, newest first: the play count is then a lower bound, but the
   * last play is exact.
   */
  async getTitleHistory(
    title: string,
    mediaType: 'movie' | 'series',
    year: number | null,
    maxPages = 5,
  ): Promise<TautulliItemHistory> {
    const want = normTitle(title);
    let plays = 0;
    let lastPlayed: number | null = null;
    for (let pageNo = 0; pageNo < maxPages; pageNo++) {
      const page = await this.cmd('get_history', HistoryPage, {
        search: title,
        media_type: mediaType === 'movie' ? 'movie' : 'episode',
        start: pageNo * this.pageSize,
        length: this.pageSize,
        order_column: 'date',
        order_dir: 'desc',
      });
      for (const row of page.data) {
        const rowTitle = mediaType === 'movie' ? row.title : row.grandparent_title;
        if (!rowTitle || normTitle(rowTitle) !== want) continue;
        if (mediaType === 'movie' && year !== null && row.year != null && row.year !== year)
          continue;
        plays++;
        const date = row.date ?? null;
        if (date !== null && date > 0 && (lastPlayed === null || date > lastPlayed))
          lastPlayed = date;
      }
      if (page.data.length < this.pageSize) break;
    }
    return { lastPlayed, plays };
  }

  /**
   * All top-level items of a library section with last_played / play_count, fetched in pages.
   * For show libraries the rows are shows (rating_key = Plex show ratingKey).
   *
   * Tautulli serves these rows from a cached copy of the Plex library that it only rebuilds when
   * asked: a stale cache has no row for anything Plex added (or re-keyed) since, so a show watched
   * every week can be missing. `refresh` rebuilds it, on the first page only (the later pages
   * read the cache that request just wrote).
   */
  async getLibraryMediaInfo(
    sectionId: number | string,
    opts: { refresh?: boolean } = {},
  ): Promise<TautulliMediaInfoRow[]> {
    const rows: TautulliMediaInfoRow[] = [];
    for (let start = 0; ; start += this.pageSize) {
      const refresh = opts.refresh && start === 0;
      const page = await this.cmd(
        'get_library_media_info',
        MediaInfoPage,
        {
          section_id: sectionId,
          start,
          length: this.pageSize,
          order_column: 'sort_title',
          order_dir: 'asc',
          refresh: refresh ? 'true' : undefined,
        },
        refresh ? this.refreshTimeoutMs : undefined,
      );
      rows.push(...page.data);
      const total = page.recordsFiltered ?? page.recordsTotal ?? rows.length;
      if (page.data.length < this.pageSize || rows.length >= total) break;
    }
    return rows;
  }
}
