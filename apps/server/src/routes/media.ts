import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { and, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ListItemActionResult,
  MediaFacets,
  MediaItemAction,
  MediaItemDto,
  MediaQuery,
} from '@evictarr/shared';
import { deleteMediaItems } from '../actions/delete.js';
import { unwhitelistItems, whitelistItems } from '../actions/whitelist.js';
import { notifyManualDeletes } from '../notifications/events.js';
import { ACTOR } from './actor.js';
import { mediaDtoContext } from '../media/context.js';
import { seerrRequestsOf, toMediaDto } from '../media/subject.js';
import type { AppContext } from '../context.js';
import { mediaItem, service } from '../db/schema.js';
import { PlexClient } from '../integrations/index.js';
import { enabledServices, NotFoundError } from '../services/service-repo.js';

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
        // SQLite has no default escape character for LIKE; name it so \% and \_ are literal.
        where.push(
          or(
            sql`${mediaItem.title} LIKE ${term} ESCAPE '\\'`,
            sql`${mediaItem.imdbId} LIKE ${term} ESCAPE '\\'`,
          ),
        );
      }
      const rows = db
        .select()
        .from(mediaItem)
        .where(and(...where))
        .orderBy(mediaItem.title)
        .all();
      const dtoCtx = mediaDtoContext(db);
      return rows.map((r) => toMediaDto(r, dtoCtx));
    },
  );

  /**
   * Actions from the Library, not tied to a list. A delete goes through `deleteMediaItems` with
   * no list, so only global whitelists block it; whitelisting is global and unwhitelisting lifts
   * global entries only (decision 66).
   */
  app.post(
    '/media/actions',
    { schema: { body: MediaItemAction, response: { 200: ListItemActionResult } } },
    async (req) => {
      const body = req.body;
      switch (body.action) {
        case 'delete': {
          const { outcomes, ...result } = await deleteMediaItems(db, {
            mediaItemIds: body.mediaItemIds,
            listId: null,
            actor: ACTOR,
            addImportExclusion: body.addImportExclusion,
            expectDryRun: body.expectDryRun,
          });
          req.log.info(
            {
              listId: null,
              dryRun: result.dryRun,
              succeeded: result.succeeded,
              failed: result.failed,
            },
            'delete requested',
          );
          void notifyManualDeletes(db, { results: result.results, outcomes }, null).then((errors) =>
            errors.forEach((e) => req.log.warn(e)),
          );
          return result;
        }
        case 'whitelist':
          return whitelistItems(db, {
            listId: null,
            scope: 'global',
            mediaItemIds: body.mediaItemIds,
            expiresAt: body.expiresAt,
            reason: body.reason,
            actor: ACTOR,
          });
        case 'unwhitelist':
          return unwhitelistItems(db, {
            listId: null,
            mediaItemIds: body.mediaItemIds,
            actor: ACTOR,
          });
      }
    },
  );

  /** Libraries, instances and known values, for list scopes and rule value suggestions. */
  app.get('/media/facets', { schema: { response: { 200: MediaFacets } } }, async () => {
    const rows = db.select().from(mediaItem).where(isNull(mediaItem.removedAt)).all();
    const libraries = new Map<
      string,
      { sectionId: string; title: string; type: 'movie' | 'series' }
    >();
    const values: Record<string, Set<string>> = {
      'arr.tags': new Set(),
      'arr.genres': new Set(),
      'arr.qualityProfile': new Set(),
      'arr.instance': new Set(),
      'plex.library': new Set(),
      'seerr.requestedBy': new Set(),
    };
    for (const r of rows) {
      if (r.plexSectionId && r.plexLibraryTitle) {
        libraries.set(r.plexSectionId, {
          sectionId: r.plexSectionId,
          title: r.plexLibraryTitle,
          type: r.type,
        });
        values['plex.library']!.add(r.plexLibraryTitle);
      }
      const f = r.facts ?? {};
      for (const t of Array.isArray(f.tags) ? f.tags : []) values['arr.tags']!.add(String(t));
      for (const g of Array.isArray(f.genres) ? f.genres : []) values['arr.genres']!.add(String(g));
      if (typeof f.qualityProfile === 'string') values['arr.qualityProfile']!.add(f.qualityProfile);
      if (typeof f.arrInstance === 'string') values['arr.instance']!.add(f.arrInstance);
      for (const q of seerrRequestsOf(f) ?? []) values['seerr.requestedBy']!.add(q.user);
    }
    const instances = db
      .select({ id: service.id, name: service.name, type: service.type })
      .from(service)
      .all()
      .filter((s) => s.type === 'sonarr' || s.type === 'radarr');
    return {
      libraries: [...libraries.values()].sort((a, b) => a.title.localeCompare(b.title)),
      instances,
      values: Object.fromEntries(
        Object.entries(values).map(([k, v]) => [k, [...v].sort((a, b) => a.localeCompare(b))]),
      ),
    };
  });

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
