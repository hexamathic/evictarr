import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import fastifyStatic from '@fastify/static';
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { AppContext } from './context.js';
import { IntegrationError } from './integrations/http.js';
import { healthRoutes } from './routes/health.js';
import { serviceRoutes } from './routes/services.js';
import { jobRoutes } from './routes/jobs.js';
import { mediaRoutes } from './routes/media.js';
import { settingsRoutes } from './routes/settings.js';
import { listRoutes } from './routes/lists.js';
import { activityRoutes } from './routes/activity.js';
import { notificationRoutes } from './routes/notifications.js';
import { diskRoutes } from './routes/disks.js';

export type App = FastifyInstance;

export interface BuildAppOptions {
  logger?: FastifyServerOptions['logger'];
}

export async function buildApp(ctx: AppContext, opts: BuildAppOptions = {}) {
  const app = Fastify({
    logger: opts.logger ?? false,
    // Per-request logs are noisy for a home-server app; errors are still logged.
    logController: new LogController({ disableRequestLogging: true }),
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send({
        error: 'ValidationError',
        message: err.validation.map((v) => `${v.instancePath || '/'} ${v.message}`).join('; '),
      });
    }
    if (err instanceof IntegrationError) {
      return reply.code(502).send({ error: 'IntegrationError', message: err.message });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({
      error: status >= 500 ? 'InternalServerError' : 'Error',
      message: status >= 500 ? 'Internal server error' : (err as Error).message,
    });
  });

  await app.register(
    async (api) => {
      await api.register(healthRoutes, { ctx });
      await api.register(serviceRoutes, { ctx });
      await api.register(mediaRoutes, { ctx });
      await api.register(jobRoutes, { ctx });
      await api.register(settingsRoutes, { ctx });
      await api.register(listRoutes, { ctx });
      await api.register(activityRoutes, { ctx });
      await api.register(notificationRoutes, { ctx });
      await api.register(diskRoutes, { ctx });
    },
    { prefix: '/api' },
  );

  const publicDir = ctx.config.publicDir;
  const hasUi = existsSync(resolve(publicDir, 'index.html'));
  if (hasUi) {
    await app.register(fastifyStatic, { root: publicDir, wildcard: false });
  }

  app.setNotFoundHandler((req, reply) => {
    // Unknown API routes are real 404s; everything else is a client-side route of the SPA.
    if (req.url.startsWith('/api/') || req.url === '/api' || !hasUi || req.method !== 'GET') {
      return reply
        .code(404)
        .send({ error: 'NotFound', message: `Route ${req.method} ${req.url} not found` });
    }
    return reply.type('text/html').sendFile('index.html');
  });

  return app;
}
