import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  ServiceDto,
  ServiceInput,
  ServiceTestInput,
  ServiceTestResult,
  ServiceUpdate,
} from '@evictarr/shared';
import type { AppContext } from '../context.js';
import { PlexClient, testConnection } from '../integrations/index.js';
import { clearDiskUsageCache } from '../disks/disk-usage.js';
import {
  canReuseStoredKey,
  createService,
  deleteService,
  getService,
  listServices,
  storePlexMachineId,
  toServiceDto,
  type ServiceRow,
  updateService,
} from '../services/service-repo.js';

const IdParams = z.object({ id: z.coerce.number().int() });

/** Short, so saving a service never stalls on an unreachable Plex. */
export const PLEX_IDENTITY_TIMEOUT_MS = 5_000;

/**
 * Save Plex's machine identifier right after it is added or changed, so links into Plex Web work
 * before the first sync. Best effort: an unreachable server only means no Plex link yet (the sync
 * stores it too), and saving the service must not depend on it.
 */
async function rememberPlexIdentity(db: AppContext['db'], row: ServiceRow): Promise<ServiceRow> {
  if (row.type !== 'plex' || !row.enabled) return row;
  try {
    const info = await new PlexClient({
      url: row.url,
      apiKey: row.apiKey,
      timeoutMs: PLEX_IDENTITY_TIMEOUT_MS,
    }).serverInfo();
    storePlexMachineId(db, row, info.machineIdentifier);
  } catch {
    // Ignored, see above.
  }
  return row;
}

export const serviceRoutes: FastifyPluginAsyncZod<{ ctx: AppContext }> = async (app, { ctx }) => {
  const { db } = ctx;

  app.get('/services', { schema: { response: { 200: z.array(ServiceDto) } } }, async () =>
    listServices(db).map(toServiceDto),
  );

  app.post(
    '/services',
    { schema: { body: ServiceInput, response: { 201: ServiceDto } } },
    async (req, reply) => {
      const row = await rememberPlexIdentity(db, createService(db, req.body));
      clearDiskUsageCache(db);
      return reply.code(201).send(toServiceDto(row));
    },
  );

  app.put(
    '/services/:id',
    { schema: { params: IdParams, body: ServiceUpdate, response: { 200: ServiceDto } } },
    async (req) => {
      const row = updateService(db, req.params.id, req.body);
      clearDiskUsageCache(db);
      return toServiceDto(await rememberPlexIdentity(db, row));
    },
  );

  app.delete('/services/:id', { schema: { params: IdParams } }, async (req, reply) => {
    deleteService(db, req.params.id);
    clearDiskUsageCache(db);
    return reply.code(204).send();
  });

  /** Test a config from the edit dialog before saving. Falls back to the stored key for `id`. */
  app.post(
    '/services/test',
    { schema: { body: ServiceTestInput, response: { 200: ServiceTestResult } } },
    async (req) => {
      const { id, type, url } = req.body;
      let apiKey = req.body.apiKey;
      if (!apiKey && id !== undefined) {
        const stored = getService(db, id);
        if (!canReuseStoredKey(stored, type, url)) {
          return { ok: false, message: 'Enter the API key or token again for a new URL' };
        }
        apiKey = stored.apiKey;
      }
      if (!apiKey) return { ok: false, message: 'An API key or token is required' };
      return testConnection(type, { url, apiKey });
    },
  );

  app.post(
    '/services/:id/test',
    { schema: { params: IdParams, response: { 200: ServiceTestResult } } },
    async (req) => {
      const row = getService(db, req.params.id);
      return testConnection(row.type, { url: row.url, apiKey: row.apiKey });
    },
  );
};
