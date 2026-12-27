import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  discordUrlProblem,
  NotificationDto,
  NotificationInput,
  NotificationTestInput,
  NotificationTestResult,
  NotificationUpdate,
} from '@evictarr/shared';
import type { AppContext } from '../context.js';
import { testMessage } from '../notifications/format.js';
import {
  createNotification,
  deleteNotification,
  getNotification,
  listNotifications,
  NotificationError,
  send,
  toNotificationDto,
  updateNotification,
} from '../notifications/notify.js';

const IdParams = z.object({ id: z.coerce.number().int() });

/** Webhook URLs are secrets: responses only ever carry `urlMasked`. */
export const notificationRoutes: FastifyPluginAsyncZod<{ ctx: AppContext }> = async (
  app,
  { ctx },
) => {
  const { db } = ctx;

  app.get('/notifications', { schema: { response: { 200: z.array(NotificationDto) } } }, async () =>
    listNotifications(db).map(toNotificationDto),
  );

  app.post(
    '/notifications',
    { schema: { body: NotificationInput, response: { 201: NotificationDto } } },
    async (req, reply) => reply.code(201).send(toNotificationDto(createNotification(db, req.body))),
  );

  app.put(
    '/notifications/:id',
    { schema: { params: IdParams, body: NotificationUpdate, response: { 200: NotificationDto } } },
    async (req) => {
      const current = getNotification(db, req.params.id);
      const problem =
        current.type === 'discord' && req.body.url ? discordUrlProblem(req.body.url) : null;
      if (problem) throw Object.assign(new Error(problem), { statusCode: 400 });
      return toNotificationDto(updateNotification(db, req.params.id, req.body));
    },
  );

  app.delete('/notifications/:id', { schema: { params: IdParams } }, async (req, reply) => {
    deleteNotification(db, req.params.id);
    return reply.code(204).send();
  });

  /** Send a test message from the edit dialog. Falls back to the stored URL for `id`. */
  app.post(
    '/notifications/test',
    { schema: { body: NotificationTestInput, response: { 200: NotificationTestResult } } },
    async (req) => {
      const { id, type } = req.body;
      let url = req.body.url || '';
      let name = 'Test';
      if (!url && id !== undefined) {
        const stored = getNotification(db, id);
        if (stored.type !== type) return { ok: false, message: 'Enter the URL again' };
        url = stored.url;
        name = stored.name;
      }
      if (!url) return { ok: false, message: 'Enter the webhook URL' };
      const problem = type === 'discord' ? discordUrlProblem(url) : null;
      if (problem) return { ok: false, message: problem };
      try {
        await send({ type, name, url }, testMessage());
        return { ok: true, message: 'Test message sent' };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof NotificationError ? err.message : 'The test message failed',
        };
      }
    },
  );
};
