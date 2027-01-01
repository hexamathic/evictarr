import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { z } from 'zod';
import {
  explain,
  listRefIssues,
  referencedListIds,
  type MediaType,
  type RuleTree,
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
import { ACTOR } from './actor.js';
import { exclusion, listItem, mediaItem } from '../db/schema.js';
import { deleteMediaItems } from '../actions/delete.js';
import { resetTimers, unwhitelistItems, whitelistItems } from '../actions/whitelist.js';
import { evaluateList, previewList } from '../lists/evaluate-list.js';
import { listResolver, referencingIssues, referencingLists, resolverOf } from '../lists/refs.js';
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
import { notifyManualDeletes } from '../notifications/events.js';
import { NotFoundError } from '../services/service-repo.js';

const IdParams = z.object({ id: z.coerce.number().int() });

class InvalidScheduleError extends Error {
  readonly statusCode = 400;
}

class InvalidListRefError extends Error {
  readonly statusCode = 400;
}

class ListReferencedError extends Error {
  readonly statusCode = 409;
}

const quoted = (rows: { name: string }[]) => rows.map((r) => `"${r.name}"`).join(', ');

/** "In list" conditions must point at existing lists of the same type, without loops (decision 69). */
function checkListRefs(
  db: AppContext['db'],
  def: { mediaType: MediaType; rules: RuleTree },
  selfId?: number,
) {
  const issues = listRefIssues(def.rules, {
    selfId,
    mediaType: def.mediaType,
    resolve: listResolver(db),
  });
  if (issues.length) throw new InvalidListRefError(issues.join('; '));
}

/** Lists are evaluated on a cron schedule checked by the scheduler tick (see jobs/scheduler.ts). */
function checkSchedule(schedule: string | null) {
  if (schedule === null) return;
  const problem = scheduleProblem(schedule);
  if (problem) throw new InvalidScheduleError(problem);
}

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
      checkListRefs(db, req.body);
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
      const current = getList(db, req.params.id);
      checkListRefs(db, req.body, current.id);
      if (req.body.mediaType !== current.mediaType) {
        const users = referencingLists(allLists(db), current.id);
        if (users.length) {
          throw new ListReferencedError(
            `The media type cannot change while other lists use this one in their rules: ${quoted(users)}`,
          );
        }
      }
      // The lists that use this one must still be valid with its new rules (depth, loops).
      const broken = referencingIssues(allLists(db), { id: current.id, ...req.body });
      if (broken.length) throw new InvalidListRefError(broken.join('; '));
      const row = updateList(db, req.params.id, req.body);
      if (row.enabled) evaluateList(db, row);
      // Lists that use this one in their rules ("in list") change with it.
      const all = allLists(db);
      const resolve = resolverOf(all);
      for (const l of referencingLists(all, row.id))
        if (l.enabled) evaluateList(db, l, undefined, resolve);
      return dto(row.id);
    },
  );

  app.delete('/lists/:id', { schema: { params: IdParams } }, async (req, reply) => {
    const users = referencingLists(allLists(db), getList(db, req.params.id).id);
    if (users.length) {
      throw new ListReferencedError(
        `This list is used in the rules of ${quoted(users)}; remove it from there first`,
      );
    }
    deleteList(db, req.params.id);
    return reply.code(204).send();
  });

  /** Evaluate an unsaved list definition: what would match, without changing anything. */
  app.post(
    '/lists/preview',
    { schema: { body: ListPreviewInput, response: { 200: ListPreviewResult } } },
    async (req) => {
      // `id`: the list being edited, so a reference back to it is a loop here too.
      checkListRefs(db, req.body, req.body.id);
      return previewList(db, req.body);
    },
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
      // Entries on lists this list's rules refer to apply here too (decision 69).
      const resolve = listResolver(db);
      const listIds = [l.id, ...referencedListIds(l.rules, resolve)];
      const now = new Date().toISOString();
      const exclusions = ids.length
        ? db
            .select()
            .from(exclusion)
            .where(
              and(
                inArray(exclusion.mediaItemId, ids),
                or(isNull(exclusion.listId), inArray(exclusion.listId, listIds)),
              ),
            )
            .all()
            // An expired entry on a referenced list no longer applies (this list's own and
            // global ones are shown as before).
            .filter(
              (e) =>
                e.listId === null || e.listId === l.id || e.expiresAt === null || e.expiresAt > now,
            )
        : [];
      // Several exclusions can cover one item (global, this list, referenced lists): show the
      // one that lasts longest, preferring global, then this list, on a tie.
      const lasts = (e: (typeof exclusions)[number]) => e.expiresAt ?? '9999';
      const rank = (e: (typeof exclusions)[number]) =>
        e.listId === null ? 2 : e.listId === l.id ? 1 : 0;
      const exByMedia = new Map<number, (typeof exclusions)[number]>();
      for (const e of exclusions) {
        const cur = exByMedia.get(e.mediaItemId);
        if (!cur || lasts(e) > lasts(cur) || (lasts(e) === lasts(cur) && rank(e) > rank(cur)))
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
            ? {
                global: ex.listId === null,
                reason: ex.reason,
                expiresAt: ex.expiresAt,
                viaList:
                  ex.listId !== null && ex.listId !== l.id
                    ? { id: ex.listId, name: resolve(ex.listId)?.name ?? `#${ex.listId}` }
                    : null,
              }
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
      return explain(l.rules, toRuleSubject(m), Date.now(), {
        resolve: listResolver(db),
        mediaType: l.mediaType,
        listId: l.id,
      });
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
          void notifyManualDeletes(db, { results: result.results, outcomes }, l.name).then(
            (errors) => errors.forEach((e) => req.log.warn(e)),
          );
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
