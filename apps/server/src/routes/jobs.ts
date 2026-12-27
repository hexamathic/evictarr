import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { JobInfoDto, JobName, JobRunDto, JobRunInput } from '@evictarr/shared';
import type { AppContext } from '../context.js';
import { JobAlreadyRunningError, isJobRunning, recentRuns, toJobRunDto } from '../jobs/runner.js';

export const jobRoutes: FastifyPluginAsyncZod<{ ctx: AppContext }> = async (app, { ctx }) => {
  app.get('/jobs', { schema: { response: { 200: z.array(JobInfoDto) } } }, async () =>
    ctx.scheduler.info(),
  );

  app.get(
    '/jobs/runs',
    {
      schema: {
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(500).default(50) }),
        response: { 200: z.array(JobRunDto) },
      },
    },
    async (req) => recentRuns(ctx.db, req.query.limit).map(toJobRunDto),
  );

  /** Start a job in the background. Poll GET /jobs for progress. */
  app.post(
    '/jobs/:job/run',
    {
      schema: {
        params: z.object({ job: JobName }),
        body: JobRunInput.nullish(),
        response: { 202: z.object({ started: z.literal(true) }) },
      },
    },
    async (req, reply) => {
      const { job } = req.params;
      if (isJobRunning(ctx.db, job)) throw new JobAlreadyRunningError(job);
      ctx.scheduler
        .trigger(job, 'manual', req.body ?? {})
        .catch((err) => req.log.error({ err, job }, 'job failed'));
      return reply.code(202).send({ started: true as const });
    },
  );
};
