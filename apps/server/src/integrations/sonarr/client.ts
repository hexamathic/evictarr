import { z } from 'zod';
import { ArrClient, ArrRatings, type ServiceConnection } from '../arr/client.js';

export const SonarrSeries = z.looseObject({
  id: z.number(),
  title: z.string(),
  /** The UI routes by it: /series/<slug> (Sonarr), /movie/<slug> (Radarr, usually the TMDB id). */
  titleSlug: z.string().optional(),
  year: z.number().optional(),
  tvdbId: z.number().optional(),
  tmdbId: z.number().optional(),
  imdbId: z.string().optional(),
  path: z.string().optional(),
  added: z.string().optional(),
  firstAired: z.string().optional(),
  status: z.string().optional(),
  monitored: z.boolean().optional(),
  qualityProfileId: z.number().optional(),
  tags: z.array(z.number()).optional(),
  genres: z.array(z.string()).optional(),
  ratings: ArrRatings,
  statistics: z
    .looseObject({
      sizeOnDisk: z.number().optional(),
      episodeFileCount: z.number().optional(),
      episodeCount: z.number().optional(),
      totalEpisodeCount: z.number().optional(),
    })
    .optional(),
});
export type SonarrSeries = z.infer<typeof SonarrSeries>;

export class SonarrClient extends ArrClient {
  constructor(conn: ServiceConnection) {
    super('Sonarr', conn);
  }

  getSeries(): Promise<SonarrSeries[]> {
    return this.http.getJson('/series', z.array(SonarrSeries));
  }

  getSeriesById(id: number): Promise<SonarrSeries> {
    return this.http.getJson(`/series/${id}`, SonarrSeries);
  }

  /**
   * Delete a series and its files through Sonarr, so Sonarr's own Connect notifications and
   * Plex refresh run. `deleteFiles` is always true: Evictarr never deletes files itself.
   */
  async deleteSeries(id: number, opts: { addImportListExclusion: boolean }): Promise<void> {
    await this.http.raw(`/series/${id}`, {
      method: 'DELETE',
      query: { deleteFiles: true, addImportListExclusion: opts.addImportListExclusion },
    });
  }
}
