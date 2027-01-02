import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { DiskHistoryQuery, DiskHistoryResponse, DisksResponse } from '@evictarr/shared';
import type { AppContext } from '../context.js';
import { getDiskUsage } from '../disks/disk-usage.js';
import { diskHistory } from '../disks/history.js';

/** Disk usage from Sonarr/Radarr (read-only), and the recorded history of media disks. */
export const diskRoutes: FastifyPluginAsyncZod<{ ctx: AppContext }> = async (app, { ctx }) => {
  const { db } = ctx;

  app.get('/disks', { schema: { response: { 200: DisksResponse } } }, () => getDiskUsage(db));

  app.get(
    '/disks/history',
    { schema: { querystring: DiskHistoryQuery, response: { 200: DiskHistoryResponse } } },
    async (req) => diskHistory(db, req.query.days),
  );
};
