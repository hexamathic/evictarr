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

export interface TautulliClientOptions extends ServiceConnection {
  pageSize?: number;
}

export class TautulliClient {
  private readonly http: HttpClient;
  private readonly pageSize: number;

  constructor(conn: TautulliClientOptions) {
    this.http = new HttpClient({
      service: 'Tautulli',
      baseUrl: `${conn.url.replace(/\/+$/, '')}/api/v2`,
      query: { apikey: conn.apiKey },
      timeoutMs: conn.timeoutMs ?? 60_000,
    });
    this.pageSize = conn.pageSize ?? 1000;
  }

  private async cmd<S extends z.ZodType>(
    cmd: string,
    schema: S,
    params: Record<string, string | number | undefined> = {},
  ): Promise<z.infer<S>> {
    const body = await this.http.getJson('', Envelope, { query: { cmd, ...params } });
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
   * All top-level items of a library section with last_played / play_count, fetched in pages.
   * For show libraries the rows are shows (rating_key = Plex show ratingKey).
   */
  async getLibraryMediaInfo(sectionId: number | string): Promise<TautulliMediaInfoRow[]> {
    const rows: TautulliMediaInfoRow[] = [];
    for (let start = 0; ; start += this.pageSize) {
      const page = await this.cmd('get_library_media_info', MediaInfoPage, {
        section_id: sectionId,
        start,
        length: this.pageSize,
        order_column: 'sort_title',
        order_dir: 'asc',
      });
      rows.push(...page.data);
      const total = page.recordsFiltered ?? page.recordsTotal ?? rows.length;
      if (page.data.length < this.pageSize || rows.length >= total) break;
    }
    return rows;
  }
}
