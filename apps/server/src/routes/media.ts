import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { and, eq, isNull, like, or, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { MediaItemDto, MediaQuery } from '@evictarr/shared';
import type { AppContext } from '../context.js';
import { mediaItem, service } from '../db/schema.js';
import { PlexClient } from '../integrations/index.js';
import { enabledServices, NotFoundError } from '../services/service-repo.js';

type Row = typeof mediaItem.$inferSelect;

const maxIso = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);

export function toMediaDto(row: Row, serviceNames: Map<number, string>): MediaItemDto {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    year: row.year,
    tmdbId: row.tmdbId,
    tvdbId: row.tvdbId,
    imdbId: row.imdbId,
    plexRatingKey: row.plexRatingKey,
    plexLibraryTitle: row.plexLibraryTitle,
    hasPoster: !!row.plexThumb,
    plexAddedAt: row.plexAddedAt,
    plexLastViewedAt: row.plexLastViewedAt,
    plexViewCount: row.plexViewCount,
    tautulliLastPlayed: row.tautulliLastPlayed,
    tautulliPlayCount: row.tautulliPlayCount,
    lastWatchedAt: maxIso(row.tautulliLastPlayed, row.plexLastViewedAt),
    playCount: row.tautulliPlayCount ?? row.plexViewCount,
    arrServiceId: row.arrServiceId,
    arrServiceName: row.arrServiceId !== null ? (serviceNames.get(row.arrServiceId) ?? null) : null,
    arrId: row.arrId,
    sizeBytes: row.sizeBytes,
    arrAddedAt: row.arrAddedAt,
    matchStatus: row.matchStatus,
    lastSyncedAt: row.lastSyncedAt,
  };
}

export const mediaRoutes: FastifyPluginAsyncZod<{ ctx: AppContext }> = async (app, { ctx }) => {
  const { db } = ctx;

  // Returns the whole (filtered) cache: the UI sorts and virtualises client-side, which is fine
  // for libraries of tens of thousands of titles.
  app.get(
    '/media',
    { schema: { querystring: MediaQuery, response: { 200: z.array(MediaItemDto) } } },
    async (req) => {
      const { type, status, q } = req.query;
      const where: (SQL | undefined)[] = [isNull(mediaItem.removedAt)];
      if (type) where.push(eq(mediaItem.type, type));
      if (status) where.push(eq(mediaItem.matchStatus, status));
      if (q?.trim()) {
        const term = `%${q.trim().replace(/[%_]/g, (c) => `\\${c}`)}%`;
        where.push(or(like(mediaItem.title, term), like(mediaItem.imdbId, term)));
      }
      const rows = db
        .select()
        .from(mediaItem)
        .where(and(...where))
        .orderBy(mediaItem.title)
        .all();
      const names = new Map(
        db
          .select({ id: service.id, name: service.name })
          .from(service)
          .all()
          .map((s) => [s.id, s.name]),
      );
      return rows.map((r) => toMediaDto(r, names));
    },
  );

  /** Poster proxy: the Plex token stays on the server. */
  app.get(
    '/media/:id/poster',
    { schema: { params: z.object({ id: z.coerce.number().int() }) } },
    async (req, reply) => {
      const row = db.select().from(mediaItem).where(eq(mediaItem.id, req.params.id)).get();
      if (!row?.plexThumb) throw new NotFoundError('No poster for this item');
      const plex = enabledServices(db, 'plex')[0];
      if (!plex) throw new NotFoundError('Plex is not configured');
      const res = await new PlexClient({
        url: plex.url,
        apiKey: plex.apiKey,
        timeoutMs: 15_000,
      }).getThumb(row.plexThumb);
      const body = Buffer.from(await res.arrayBuffer());
      return reply
        .header('Content-Type', res.headers.get('content-type') ?? 'image/jpeg')
        .header('Cache-Control', 'private, max-age=86400')
        .send(body);
    },
  );
};
