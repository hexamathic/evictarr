import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { z } from 'zod';
import {
  explain,
  ListDto,
  ListEvaluationResult,
  ListInput,
  ListItemAction,
  ListItemActionResult,
  ListItemDto,
  ListItemStatus,
  ListPreviewInput,
  ListPreviewResult,
} from '@evictarr/shared';
import type { AppContext } from '../context.js';
import { exclusion, listItem, mediaItem } from '../db/schema.js';
import { deleteMediaItems } from '../actions/delete.js';
import { resetTimers, unwhitelistItems, whitelistItems } from '../actions/whitelist.js';
import { evaluateList, previewList } from '../lists/evaluate-list.js';
import {
  allLists,
  createList,
  deleteList,
  getList,
  listStats,
  toListDto,
  updateList,
} from '../lists/list-repo.js';
import { mediaDtoContext } from '../media/context.js';
import { toMediaDto, toRuleSubject } from '../media/subject.js';
import { scheduleProblem } from '../lists/schedule.js';
import { notifyDeletedPerMode } from '../notifications/events.js';
import { NotFoundError } from '../services/service-repo.js';

const IdParams = z.object({ id: z.coerce.number().int() });

class InvalidScheduleError extends Error {
  readonly statusCode = 400;
}

/** Lists are evaluated on a cron schedule checked by the scheduler tick (see jobs/scheduler.ts). */
function checkSchedule(schedule: string | null) {
  if (schedule === null) return;
  const problem = scheduleProblem(schedule);
  if (problem) throw new InvalidScheduleError(problem);
}
/** No authentication yet (Phase 6), so every UI action is attributed to the local user. */
const ACTOR = 'user:local';

export const listRoutes: FastifyPluginAsyncZod<{ ctx: AppContext }> = async (app, { ctx }) => {
  const { db } = ctx;
  const dto = (id: number) => toListDto(getList(db, id), listStats(db, [id]).get(id)!);

  app.get('/lists', { schema: { response: { 200: z.array(ListDto) } } }, async () => {
    const rows = allLists(db);
    const stats = listStats(
      db,
      rows.map((r) => r.id),
    );
    return rows.map((r) => toListDto(r, stats.get(r.id)!));
  });

  app.get('/lists/:id', { schema: { params: IdParams, response: { 200: ListDto } } }, async (req) =>
    dto(req.params.id),
  );

  // Saving a list evaluates it straight away, so its items are visible at once.
  app.post(
    '/lists',
    { schema: { body: ListInput, response: { 201: ListDto } } },
    async (req, reply) => {
      checkSchedule(req.body.schedule);
      const row = createList(db, req.body);
      if (row.enabled) evaluateList(db, row);
      return reply.code(201).send(dto(row.id));
    },
  );

  app.put(
    '/lists/:id',
    { schema: { params: IdParams, body: ListInput, response: { 200: ListDto } } },
    async (req) => {
      checkSchedule(req.body.schedule);
      const row = updateList(db, req.params.id, req.body);
      if (row.enabled) evaluateList(db, row);
      return dto(row.id);
    },
  );

  app.delete('/lists/:id', { schema: { params: IdParams } }, async (req, reply) => {
    deleteList(db, req.params.id);
    return reply.code(204).send();
  });

  /** Evaluate an unsaved list definition: what would match, without changing anything. */
  app.post(
    '/lists/preview',
    { schema: { body: ListPreviewInput, response: { 200: ListPreviewResult } } },
    async (req) => previewList(db, req.body),
  );

  app.post(
    '/lists/:id/evaluate',
    { schema: { params: IdParams, response: { 200: ListEvaluationResult } } },
    async (req) => {
      const { addedMediaItemIds: _ids, ...result } = evaluateList(db, getList(db, req.params.id));
      return result;
    },
  );

  app.get(
    '/lists/:id/items',
    {
      schema: {
        params: IdParams,
        querystring: z.object({ status: ListItemStatus.optional() }),
        response: { 200: z.array(ListItemDto) },
      },
    },
    async (req) => {
      const l = getList(db, req.params.id);
      const rows = db
        .select({ item: listItem, media: mediaItem })
        .from(listItem)
        .innerJoin(mediaItem, eq(mediaItem.id, listItem.mediaItemId))
        .where(
          and(
            eq(listItem.listId, l.id),
            req.query.status ? eq(listItem.status, req.query.status) : undefined,
          ),
        )
        .all();
      const ids = rows.filter((r) => r.item.status === 'whitelisted').map((r) => r.media.id);
      const exclusions = ids.length
        ? db
            .select()
            .from(exclusion)
            .where(
              and(
                inArray(exclusion.mediaItemId, ids),
                or(isNull(exclusion.listId), eq(exclusion.listId, l.id)),
              ),
            )
            .all()
        : [];
      // Several exclusions can cover one item (global and this list): show the one that lasts
      // longest, preferring global on a tie.
      const lasts = (e: (typeof exclusions)[number]) => e.expiresAt ?? '9999';
      const exByMedia = new Map<number, (typeof exclusions)[number]>();
      for (const e of exclusions) {
        const cur = exByMedia.get(e.mediaItemId);
        if (
          !cur ||
          lasts(e) > lasts(cur) ||
          (lasts(e) === lasts(cur) && e.listId === null && cur.listId !== null)
        )
          exByMedia.set(e.mediaItemId, e);
      }
      const dtoCtx = mediaDtoContext(db);
      return rows.map(({ item, media }) => {
        const ex = item.status === 'whitelisted' ? exByMedia.get(media.id) : undefined;
        return {
          id: item.id,
          listId: item.listId,
          status: item.status,
          addedAt: item.addedAt,
          deleteAt: item.deleteAt,
          exclusion: ex
            ? { global: ex.listId === null, reason: ex.reason, expiresAt: ex.expiresAt }
            : null,
          media: toMediaDto(media, dtoCtx),
        };
      });
    },
  );

  /** Why an item does or does not match this list's rules. */
  app.get(
    '/lists/:id/items/:mediaItemId/explain',
    { schema: { params: IdParams.extend({ mediaItemId: z.coerce.number().int() }) } },
    async (req) => {
      const l = getList(db, req.params.id);
      const m = db.select().from(mediaItem).where(eq(mediaItem.id, req.params.mediaItemId)).get();
      if (!m) throw new NotFoundError('Item not found');
      return explain(l.rules, toRuleSubject(m));
    },
  );

  app.post(
    '/lists/:id/items/actions',
    { schema: { params: IdParams, body: ListItemAction, response: { 200: ListItemActionResult } } },
    async (req) => {
      const l = getList(db, req.params.id);
      const body = req.body;
      switch (body.action) {
        case 'delete': {
          const { outcomes, ...result } = await deleteMediaItems(db, {
            mediaItemIds: body.mediaItemIds,
            listId: l.id,
            actor: ACTOR,
            addImportExclusion: body.addImportExclusion,
            expectDryRun: body.expectDryRun,
          });
          req.log.info(
            {
              listId: l.id,
              dryRun: result.dryRun,
              succeeded: result.succeeded,
              failed: result.failed,
            },
            'delete requested',
          );
          // Real deletes only (per item: dry run can be turned on during the batch); a manual
          // dry run is shown to the user right away.
          if (outcomes.some((o) => !o.dryRun)) {
            const sizes = new Map(
              db
                .select({ id: mediaItem.id, sizeBytes: mediaItem.sizeBytes })
                .from(mediaItem)
                .where(inArray(mediaItem.id, body.mediaItemIds))
                .all()
                .map((m) => [m.id, m.sizeBytes]),
            );
            void notifyDeletedPerMode(db, {
              automatic: false,
              modes: ['real'],
              items: result.results.map((r, i) => ({
                ...r,
                listName: l.name,
                dryRun: outcomes[i]!.dryRun,
                outcome: outcomes[i]!.outcome,
                sizeBytes: outcomes[i]!.bytes ?? sizes.get(r.mediaItemId) ?? null,
              })),
            }).then((errors) => errors.forEach((e) => req.log.warn(e)));
          }
          return result;
        }
        case 'whitelist':
          return whitelistItems(db, { listId: l.id, actor: ACTOR, ...body });
        case 'unwhitelist':
          return unwhitelistItems(db, {
            listId: l.id,
            mediaItemIds: body.mediaItemIds,
            actor: ACTOR,
          });
        case 'resetTimer':
          return resetTimers(db, {
            listId: l.id,
            deleteAfterDays: l.actionConfig.deleteAfterDays,
            mediaItemIds: body.mediaItemIds,
            actor: ACTOR,
          });
      }
    },
  );
};
