import { z } from 'zod';
import { HttpClient, IntegrationError } from '../http.js';
import type { ServiceConnection } from '../arr/client.js';

const container = <S extends z.ZodRawShape>(shape: S) =>
  z.object({ MediaContainer: z.looseObject(shape) });

export const PlexServerInfo = z.looseObject({
  machineIdentifier: z.string(),
  friendlyName: z.string().optional(),
  version: z.string().optional(),
});
export type PlexServerInfo = z.infer<typeof PlexServerInfo>;

export const PlexSection = z.looseObject({
  key: z.union([z.string(), z.number()]).transform(String),
  title: z.string(),
  type: z.string(),
  Location: z.array(z.looseObject({ path: z.string() })).optional(),
});
export type PlexSection = z.infer<typeof PlexSection>;

export const PlexMetadata = z.looseObject({
  ratingKey: z.union([z.string(), z.number()]).transform(String),
  type: z.string(),
  title: z.string(),
  year: z.number().optional(),
  /** Primary GUID: "plex://movie/..." (new agent) or "com.plexapp.agents.imdb://tt..." (legacy). */
  guid: z.string().optional(),
  Guid: z.array(z.object({ id: z.string() })).optional(),
  thumb: z.string().optional(),
  addedAt: z.number().optional(),
  updatedAt: z.number().optional(),
  lastViewedAt: z.number().optional(),
  viewCount: z.number().optional(),
  /** Shows: number of episodes and watched episodes. */
  leafCount: z.number().optional(),
  viewedLeafCount: z.number().optional(),
  originallyAvailableAt: z.string().optional(),
  Location: z.array(z.looseObject({ path: z.string() })).optional(),
  Media: z
    .array(
      z.looseObject({
        Part: z
          .array(z.looseObject({ file: z.string().optional(), size: z.number().optional() }))
          .optional(),
      }),
    )
    .optional(),
});
export type PlexMetadata = z.infer<typeof PlexMetadata>;

const ServerRoot = container({
  machineIdentifier: z.string(),
  friendlyName: z.string().optional(),
  version: z.string().optional(),
});
const Sections = container({ Directory: z.array(PlexSection).optional() });
const Items = container({
  totalSize: z.number().optional(),
  size: z.number().optional(),
  Metadata: z.array(PlexMetadata).optional(),
});

export interface PlexClientOptions extends ServiceConnection {
  pageSize?: number;
}

export class PlexClient {
  private readonly http: HttpClient;
  private readonly pageSize: number;

  constructor(conn: PlexClientOptions) {
    this.http = new HttpClient({
      service: 'Plex',
      baseUrl: conn.url,
      headers: {
        'X-Plex-Token': conn.apiKey,
        'X-Plex-Product': 'Evictarr',
        'X-Plex-Client-Identifier': 'evictarr',
      },
      timeoutMs: conn.timeoutMs ?? 60_000,
    });
    this.pageSize = conn.pageSize ?? 500;
  }

  /** Server root. Unlike /identity this requires a valid token, so it doubles as a connection test. */
  async serverInfo(): Promise<PlexServerInfo> {
    const res = await this.http.getJson('/', ServerRoot);
    return res.MediaContainer;
  }

  /** Movie and show sections only. */
  async getSections(): Promise<PlexSection[]> {
    const res = await this.http.getJson('/library/sections', Sections);
    return (res.MediaContainer.Directory ?? []).filter(
      (d) => d.type === 'movie' || d.type === 'show',
    );
  }

  /** All top-level items (movies or shows) of a section, with external GUIDs, fetched in pages. */
  async getSectionItems(sectionId: string): Promise<PlexMetadata[]> {
    const items: PlexMetadata[] = [];
    for (let start = 0; ; start += this.pageSize) {
      const res = await this.http.getJson(
        `/library/sections/${encodeURIComponent(sectionId)}/all`,
        Items,
        {
          query: {
            includeGuids: 1,
            'X-Plex-Container-Start': start,
            'X-Plex-Container-Size': this.pageSize,
          },
        },
      );
      const page = res.MediaContainer.Metadata ?? [];
      items.push(...page);
      const total = res.MediaContainer.totalSize ?? items.length;
      if (page.length < this.pageSize || items.length >= total) break;
    }
    return items;
  }

  /** One item by ratingKey, or null when Plex no longer has it. */
  async getMetadata(ratingKey: string): Promise<PlexMetadata | null> {
    try {
      const res = await this.http.getJson(
        `/library/metadata/${encodeURIComponent(ratingKey)}`,
        Items,
      );
      return res.MediaContainer.Metadata?.[0] ?? null;
    } catch (err) {
      if (err instanceof IntegrationError && err.status === 404) return null;
      throw err;
    }
  }

  /** Fetch an image (poster) from Plex, resized by the transcoder. */
  getThumb(thumbPath: string, width = 200, height = 300): Promise<Response> {
    return this.http.raw('/photo/:/transcode', {
      query: { url: thumbPath, width, height, minSize: 1, upscale: 1 },
      headers: { Accept: 'image/*' },
    });
  }
}
