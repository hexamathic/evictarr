import type { Db } from '../db/client.js';
import { listServices, plexMachineId, toServiceDto } from '../services/service-repo.js';
import type { MediaDtoContext } from './links.js';

/** Service details for `toMediaDto`, read once per request. Holds no keys or tokens. */
export function mediaDtoContext(db: Db): MediaDtoContext {
  return {
    services: new Map(
      listServices(db).map((row) => {
        const { id, type, name, url, externalUrl, enabled } = toServiceDto(row);
        return [id, { id, type, name, url, externalUrl, enabled, machineId: plexMachineId(row) }];
      }),
    ),
  };
}
