import { z } from 'zod';
import { HttpClient } from '../http.js';

export interface ServiceConnection {
  url: string;
  apiKey: string;
  timeoutMs?: number;
}

export const ArrSystemStatus = z.looseObject({
  appName: z.string().optional(),
  instanceName: z.string().optional(),
  version: z.string(),
});
export type ArrSystemStatus = z.infer<typeof ArrSystemStatus>;

export const ArrTag = z.object({ id: z.number(), label: z.string() });
export const ArrQualityProfile = z.looseObject({ id: z.number(), name: z.string() });

export const ArrRatings = z
  .looseObject({
    value: z.number().optional(),
    votes: z.number().optional(),
  })
  .optional();

/** Shared base for Sonarr (v3/v4) and Radarr (v3+) `/api/v3` clients. Read-only. */
export abstract class ArrClient {
  protected readonly http: HttpClient;

  constructor(service: string, conn: ServiceConnection) {
    this.http = new HttpClient({
      service,
      baseUrl: `${conn.url.replace(/\/+$/, '')}/api/v3`,
      headers: { 'X-Api-Key': conn.apiKey },
      timeoutMs: conn.timeoutMs,
    });
  }

  systemStatus(): Promise<ArrSystemStatus> {
    return this.http.getJson('/system/status', ArrSystemStatus);
  }

  getTags() {
    return this.http.getJson('/tag', z.array(ArrTag));
  }

  getQualityProfiles() {
    return this.http.getJson('/qualityprofile', z.array(ArrQualityProfile));
  }
}
