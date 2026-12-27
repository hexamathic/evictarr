import { z } from 'zod';
import { ArrClient, type ServiceConnection } from '../arr/client.js';

export const RadarrMovie = z.looseObject({
  id: z.number(),
  title: z.string(),
  year: z.number().optional(),
  tmdbId: z.number().optional(),
  imdbId: z.string().optional(),
  path: z.string().optional(),
  added: z.string().optional(),
  inCinemas: z.string().optional(),
  digitalRelease: z.string().optional(),
  physicalRelease: z.string().optional(),
  status: z.string().optional(),
  monitored: z.boolean().optional(),
  hasFile: z.boolean().optional(),
  sizeOnDisk: z.number().optional(),
  qualityProfileId: z.number().optional(),
  tags: z.array(z.number()).optional(),
  genres: z.array(z.string()).optional(),
  // Radarr returns ratings per source: { imdb: { value }, tmdb: { value }, ... }.
  ratings: z.record(z.string(), z.unknown()).optional(),
  movieFile: z.looseObject({ path: z.string().optional(), size: z.number().optional() }).optional(),
});
export type RadarrMovie = z.infer<typeof RadarrMovie>;

export class RadarrClient extends ArrClient {
  constructor(conn: ServiceConnection) {
    super('Radarr', conn);
  }

  getMovies(): Promise<RadarrMovie[]> {
    return this.http.getJson('/movie', z.array(RadarrMovie));
  }
}
