import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { DRY_RUN_OFF_PHRASE, Settings, SettingsUpdate } from '@evictarr/shared';
import type { AppContext } from '../context.js';
import { getSettings, setSettings } from '../settings.js';

class DryRunConfirmError extends Error {
  readonly statusCode = 400;
}

export const settingsRoutes: FastifyPluginAsyncZod<{ ctx: AppContext }> = async (app, { ctx }) => {
  app.get('/settings', { schema: { response: { 200: Settings } } }, async () =>
    getSettings(ctx.db),
  );

  // Turning dry run off needs the confirmation phrase in the request too, not only in the UI.
  const Body = SettingsUpdate.extend({ confirm: z.string().optional() }).strict();
  app.put('/settings', { schema: { body: Body, response: { 200: Settings } } }, async (req) => {
    const { confirm, ...update } = req.body;
    const turningOff =
      update['deletion.dryRun'] === false && getSettings(ctx.db)['deletion.dryRun'];
    if (turningOff && confirm?.trim().toLowerCase() !== DRY_RUN_OFF_PHRASE) {
      throw new DryRunConfirmError(
        `To turn dry run off, send confirm: "${DRY_RUN_OFF_PHRASE}" with the request`,
      );
    }
    return setSettings(ctx.db, update);
  });
};
