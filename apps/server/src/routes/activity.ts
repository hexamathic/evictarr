import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { desc, eq } from 'drizzle-orm';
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
        .where(req.query.action ? eq(actionLog.action, req.query.action) : undefined)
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
