import { and, eq } from 'drizzle-orm';
import {
  maskSecret,
  seerrSyncsAfterDelete,
  singleInstanceServiceTypes,
  type ServiceOptions,
  type ServiceDto,
  type ServiceInput,
  type ServiceType,
  type ServiceUpdate,
} from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { service } from '../db/schema.js';

export type ServiceRow = typeof service.$inferSelect;

export class ServiceConflictError extends Error {
  readonly statusCode = 409;
}
/** The stored key would be sent to a different server than the one it was entered for. */
export class KeyReentryError extends Error {
  readonly statusCode = 400;
}

/**
 * The stored key may only be reused for the same kind of service at the same address, so it can
 * never be sent somewhere else (a different host, or a different service's test).
 */
export function canReuseStoredKey(
  stored: Pick<ServiceRow, 'type' | 'url'>,
  type: string,
  url: string,
): boolean {
  return stored.type === type && normaliseUrl(stored.url) === normaliseUrl(url);
}

export class NotFoundError extends Error {
  readonly statusCode = 404;
}

export function toServiceDto(row: ServiceRow): ServiceDto {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    // Rows saved before user:pass@ URLs were rejected may still contain a password.
    url: stripUserinfo(row.url),
    externalUrl: row.externalUrl ? stripUserinfo(row.externalUrl) : null,
    apiKeyMasked: maskSecret(row.apiKey),
    enabled: row.enabled,
    options: serviceOptions(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The options a service type has, with defaults filled in. */
export function serviceOptions(row: Pick<ServiceRow, 'type' | 'settings'>): ServiceOptions {
  if (row.type === 'seerr') {
    return { syncAfterDelete: seerrSyncsAfterDelete(row.settings) };
  }
  return {};
}

/** Options merged into the stored settings; options the type does not have are dropped. */
function withOptions(
  type: ServiceType,
  settings: Record<string, unknown> | null,
  options: ServiceOptions | undefined,
): Record<string, unknown> | null {
  if (!options || type !== 'seerr' || options.syncAfterDelete === undefined) return settings;
  // Drop the rc.1 key, so the new one is the only answer.
  const { clearAfterDelete: _old, ...rest } = settings ?? {};
  return { ...rest, syncAfterDelete: options.syncAfterDelete };
}

const stripUserinfo = (url: string) => url.replace(/^(https?:\/\/)[^/?#]*@/i, '$1');

const normaliseUrl = (url: string) => url.trim().replace(/\/+$/, '');

export function listServices(db: Db): ServiceRow[] {
  return db.select().from(service).orderBy(service.type, service.name).all();
}

export function enabledServices(db: Db, type?: ServiceType): ServiceRow[] {
  return db
    .select()
    .from(service)
    .where(
      type ? and(eq(service.enabled, true), eq(service.type, type)) : eq(service.enabled, true),
    )
    .all();
}

export function getService(db: Db, id: number): ServiceRow {
  const row = db.select().from(service).where(eq(service.id, id)).get();
  if (!row) throw new NotFoundError(`Service ${id} not found`);
  return row;
}

export function createService(db: Db, input: ServiceInput): ServiceRow {
  if (singleInstanceServiceTypes.includes(input.type)) {
    const existing = db.select().from(service).where(eq(service.type, input.type)).get();
    if (existing) {
      throw new ServiceConflictError(`Only one ${input.type} service can be configured`);
    }
  }
  const { options, ...fields } = input;
  return db
    .insert(service)
    .values({
      ...fields,
      settings: withOptions(input.type, null, options),
      url: normaliseUrl(input.url),
      externalUrl: input.externalUrl ? normaliseUrl(input.externalUrl) : null,
    })
    .returning()
    .get();
}

export function updateService(db: Db, id: number, input: ServiceUpdate): ServiceRow {
  const current = getService(db, id);
  if (!input.apiKey && !canReuseStoredKey(current, current.type, input.url)) {
    throw new KeyReentryError('Enter the API key or token again when changing the URL');
  }
  return db
    .update(service)
    .set({
      name: input.name,
      url: normaliseUrl(input.url),
      externalUrl:
        input.externalUrl === undefined
          ? current.externalUrl
          : input.externalUrl
            ? normaliseUrl(input.externalUrl)
            : null,
      enabled: input.enabled,
      settings: withOptions(current.type, current.settings, input.options),
      // Empty key = keep the stored key (the UI only ever sees a masked value).
      apiKey: input.apiKey ? input.apiKey : current.apiKey,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(service.id, id))
    .returning()
    .get();
}

/** Plex's machine identifier, which links into Plex Web need. Null until a test or sync saw it. */
export function plexMachineId(row: Pick<ServiceRow, 'settings'>): string | null {
  const id = row.settings?.machineIdentifier;
  return typeof id === 'string' && id ? id : null;
}

/** Remember Plex's machine identifier (only written when it changed; `updatedAt` is untouched). */
export function storePlexMachineId(db: Db, row: ServiceRow, machineId: string): void {
  if (!machineId || plexMachineId(row) === machineId) return;
  db.update(service)
    .set({ settings: { ...(row.settings ?? {}), machineIdentifier: machineId } })
    .where(eq(service.id, row.id))
    .run();
}

export function deleteService(db: Db, id: number): void {
  getService(db, id);
  db.delete(service).where(eq(service.id, id)).run();
}
