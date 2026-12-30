import { gt, isNull, or } from 'drizzle-orm';
import type { MediaWhitelistDto } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { exclusion } from '../db/schema.js';
import { listServices, plexMachineId, toServiceDto } from '../services/service-repo.js';
import type { MediaDtoContext } from './links.js';

/**
 * Service details and whitelist entries for `toMediaDto`, read once per request. Holds no keys
 * or tokens.
 */
export function mediaDtoContext(db: Db): MediaDtoContext {
  return {
    services: new Map(
      listServices(db).map((row) => {
        const { id, type, name, url, externalUrl, enabled } = toServiceDto(row);
        return [id, { id, type, name, url, externalUrl, enabled, machineId: plexMachineId(row) }];
      }),
    ),
    whitelists: activeWhitelists(db),
  };
}

/** Unexpired whitelist entries by media item: the global one and a count of list-specific ones. */
function activeWhitelists(db: Db): Map<number, MediaWhitelistDto> {
  const now = new Date().toISOString();
  const rows = db
    .select({
      mediaItemId: exclusion.mediaItemId,
      listId: exclusion.listId,
      reason: exclusion.reason,
      expiresAt: exclusion.expiresAt,
    })
    .from(exclusion)
    .where(or(isNull(exclusion.expiresAt), gt(exclusion.expiresAt, now)))
    .all();
  const out = new Map<number, MediaWhitelistDto>();
  for (const r of rows) {
    const w = out.get(r.mediaItemId) ?? { global: null, lists: 0 };
    if (r.listId === null) w.global = { reason: r.reason, expiresAt: r.expiresAt };
    else w.lists++;
    out.set(r.mediaItemId, w);
  }
  return out;
}
