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
import { testConnection } from '../integrations/index.js';
import {
  canReuseStoredKey,
  createService,
  deleteService,
  getService,
  listServices,
  toServiceDto,
  updateService,
} from '../services/service-repo.js';

const IdParams = z.object({ id: z.coerce.number().int() });

export const serviceRoutes: FastifyPluginAsyncZod<{ ctx: AppContext }> = async (app, { ctx }) => {
  const { db } = ctx;

  app.get('/services', { schema: { response: { 200: z.array(ServiceDto) } } }, async () =>
    listServices(db).map(toServiceDto),
  );

  app.post(
    '/services',
    { schema: { body: ServiceInput, response: { 201: ServiceDto } } },
    async (req, reply) => reply.code(201).send(toServiceDto(createService(db, req.body))),
  );

  app.put(
    '/services/:id',
    { schema: { params: IdParams, body: ServiceUpdate, response: { 200: ServiceDto } } },
    async (req) => toServiceDto(updateService(db, req.params.id, req.body)),
  );

  app.delete('/services/:id', { schema: { params: IdParams } }, async (req, reply) => {
    deleteService(db, req.params.id);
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
