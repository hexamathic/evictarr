import type { ServiceType, ServiceTestResult } from '@evictarr/shared';
import type { ServiceConnection } from './arr/client.js';
import { IntegrationError } from './http.js';
import { PlexClient } from './plex/client.js';
import { RadarrClient } from './radarr/client.js';
import { SeerrClient } from './seerr/client.js';
import { SonarrClient } from './sonarr/client.js';
import { TautulliClient } from './tautulli/client.js';

export { IntegrationError } from './http.js';
export { PlexClient, RadarrClient, SeerrClient, SonarrClient, TautulliClient };
export type { ServiceConnection };

/** Check that a service is reachable and the key/token is valid. Never throws. */
export async function testConnection(
  type: ServiceType,
  conn: ServiceConnection,
): Promise<ServiceTestResult> {
  try {
    switch (type) {
      case 'sonarr':
      case 'radarr': {
        const client = type === 'sonarr' ? new SonarrClient(conn) : new RadarrClient(conn);
        const status = await client.systemStatus();
        const appName = status.appName ?? (type === 'sonarr' ? 'Sonarr' : 'Radarr');
        const expected = type === 'sonarr' ? 'sonarr' : 'radarr';
        if (status.appName && status.appName.toLowerCase() !== expected) {
          return {
            ok: false,
            message: `This URL points to ${status.appName}, not ${type === 'sonarr' ? 'Sonarr' : 'Radarr'}`,
          };
        }
        return { ok: true, message: `${appName} ${status.version}`, version: status.version };
      }
      case 'tautulli': {
        const info = await new TautulliClient(conn).getInfo();
        return {
          ok: true,
          message: `Tautulli ${info.tautulli_version ?? ''}`.trim(),
          version: info.tautulli_version,
        };
      }
      case 'plex': {
        const info = await new PlexClient(conn).serverInfo();
        return {
          ok: true,
          message:
            `Plex Media Server ${info.version ?? ''}${info.friendlyName ? ` (${info.friendlyName})` : ''}`.replace(
              /\s+/g,
              ' ',
            ),
          version: info.version,
        };
      }
      case 'seerr': {
        const client = new SeerrClient(conn);
        const status = await client.status();
        // /status is public, so it says nothing about the key.
        await client.checkKey();
        return {
          ok: true,
          message: `Seerr ${status.version}`,
          version: status.version,
        };
      }
    }
  } catch (err) {
    const message =
      err instanceof IntegrationError ? err.message : `Unexpected error: ${(err as Error).message}`;
    return { ok: false, message };
  }
}
