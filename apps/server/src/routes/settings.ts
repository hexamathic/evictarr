import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { Settings, SettingsUpdate } from '@evictarr/shared';
import type { AppContext } from '../context.js';
import { getSettings, setSettings } from '../settings.js';

export const settingsRoutes: FastifyPluginAsyncZod<{ ctx: AppContext }> = async (app, { ctx }) => {
  app.get('/settings', { schema: { response: { 200: Settings } } }, async () =>
    getSettings(ctx.db),
  );

  // Only the settings that are safe to change in this phase are accepted (SettingsUpdate is
  // a strict subset). Dry run in particular cannot be turned off yet.
  app.put(
    '/settings',
    { schema: { body: SettingsUpdate.strict(), response: { 200: Settings } } },
    async (req) => setSettings(ctx.db, req.body),
  );
};
