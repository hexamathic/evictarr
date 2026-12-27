import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ActionLogAction, ActionLogDto } from '@evictarr/shared';
import type { AppContext } from '../context.js';
import { actionLog, list } from '../db/schema.js';

export const activityRoutes: FastifyPluginAsyncZod<{ ctx: AppContext }> = async (app, { ctx }) => {
  app.get(
    '/activity',
    {
      schema: {
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(1000).default(200),
          action: ActionLogAction.optional(),
        }),
        response: { 200: z.array(ActionLogDto) },
      },
    },
    async (req) => {
      const names = new Map(
        ctx.db
          .select({ id: list.id, name: list.name })
          .from(list)
          .all()
          .map((l) => [l.id, l.name]),
      );
      return ctx.db
        .select()
        .from(actionLog)
        .where(
          and(
            req.query.action ? eq(actionLog.action, req.query.action) : undefined,
            // An attempt with a recorded outcome adds nothing to the outcome row; show only the
            // ones without (the process stopped between the DELETE and the result).
            sql`NOT (${actionLog.action} = 'delete_attempt' AND EXISTS (
              SELECT 1 FROM action_log o
              WHERE json_extract(o.details, '$.attemptId') = ${actionLog.id}))`,
          ),
        )
        .orderBy(desc(actionLog.id))
        .limit(req.query.limit)
        .all()
        .map((r) => ({
          id: r.id,
          ts: r.ts,
          action: r.action,
          actor: r.actor,
          mediaItemId: r.mediaItemId,
          listId: r.listId,
          listName: r.listId !== null ? (names.get(r.listId) ?? null) : null,
          title: r.title,
          mediaType: r.mediaType,
          arrServiceId: r.arrServiceId,
          sizeBytes: r.sizeBytes,
          dryRun: r.dryRun,
          success: r.success,
          details: r.details ?? null,
        }));
    },
  );
};
