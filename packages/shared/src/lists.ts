import { z } from 'zod';
import { MediaItemDto, MediaItemIds, MediaType } from './media.js';
import { RuleTree } from './rules/tree.js';

export const ListScope = z.object({
  /** Plex library section ids. Empty = all libraries. */
  plexSectionIds: z.array(z.string()).default([]),
  /** Sonarr/Radarr service ids. Empty = all instances. */
  arrServiceIds: z.array(z.number().int()).default([]),
});
export type ListScope = z.infer<typeof ListScope>;

export const ListPlexConfig = z.object({
  enabled: z.boolean().default(false),
  collectionTitle: z.string().max(200).optional(),
  collectionSummary: z.string().max(2000).optional(),
  promoteToHome: z.boolean().default(false),
  promoteToLibraryRecommended: z.boolean().default(false),
  sortByDeletionDate: z.boolean().default(true),
});

/**
 * Automatic deletion never happens sooner than this many days after an item is scheduled: lists
 * with auto-delete need deleteAfterDays >= this, and turning auto-delete on (or shortening the
 * days) never brings a date closer than this from now.
 */
export const AUTO_DELETE_MIN_DAYS = 7;

export const ListActionConfig = z.object({
  /** Delete items automatically when their deleteAt passes (runs from the auto-delete job). */
  autoDelete: z.boolean().default(false),
  /** Days between an item joining the list and its deletion date. */
  deleteAfterDays: z.number().int().min(0).max(3650).default(30),
  /** Ask Sonarr/Radarr to add an import exclusion when deleting, so it is not re-added. */
  addImportExclusion: z.boolean().default(false),
  /** Keep items on the list when they stop matching (e.g. after being watched). */
  stickyItems: z.boolean().default(false),
  plex: ListPlexConfig.default(ListPlexConfig.parse({})),
});
export type ListActionConfig = z.infer<typeof ListActionConfig>;

export const ListInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    mediaType: MediaType,
    scope: ListScope.default({ plexSectionIds: [], arrServiceIds: [] }),
    rules: RuleTree,
    /**
     * Cron expression (5 fields, server time zone) for evaluating the list against the cache, or
     * null to evaluate after every library sync. The server checks the syntax.
     */
    schedule: z
      .string()
      .trim()
      .max(100)
      .nullable()
      .default(null)
      .transform((v) => (v ? v : null)),
    actionConfig: ListActionConfig.default(ListActionConfig.parse({})),
    enabled: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.actionConfig.autoDelete && v.actionConfig.deleteAfterDays < AUTO_DELETE_MIN_DAYS) {
      ctx.addIssue({
        code: 'custom',
        path: ['actionConfig', 'deleteAfterDays'],
        message: `Automatic deletion needs at least ${AUTO_DELETE_MIN_DAYS} days between joining the list and deletion`,
      });
    }
  });
export type ListInput = z.input<typeof ListInput>;
export type ListInputParsed = z.output<typeof ListInput>;

export const ListStats = z.object({
  active: z.number().int(),
  whitelisted: z.number().int(),
  activeSizeBytes: z.number(),
  /** Earliest deleteAt among active items. */
  nextDeleteAt: z.string().nullable(),
});
export type ListStats = z.infer<typeof ListStats>;

export const ListDto = z.object({
  id: z.number().int(),
  name: z.string(),
  mediaType: MediaType,
  scope: ListScope,
  rules: RuleTree,
  schedule: z.string().nullable(),
  actionConfig: ListActionConfig,
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastEvaluatedAt: z.string().nullable(),
  stats: ListStats,
});
export type ListDto = z.infer<typeof ListDto>;

/**
 * The one order lists are shown and picked in: name case-insensitively (the exact name breaks
 * ties, so "apple" and "Apple" stay put), then media type (movie before series, alphabetical),
 * then id.
 */
export function compareLists(
  a: Pick<ListDto, 'id' | 'name' | 'mediaType'>,
  b: Pick<ListDto, 'id' | 'name' | 'mediaType'>,
): number {
  return (
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
    a.mediaType.localeCompare(b.mediaType) ||
    a.id - b.id
  );
}

export const ListItemStatus = z.enum(['active', 'whitelisted', 'deleted', 'removed']);
export type ListItemStatus = z.infer<typeof ListItemStatus>;

export const ListItemDto = z.object({
  id: z.number().int(),
  listId: z.number().int(),
  status: ListItemStatus,
  addedAt: z.string(),
  deleteAt: z.string().nullable(),
  /** Whitelist details when status is whitelisted. */
  exclusion: z
    .object({
      global: z.boolean(),
      reason: z.string().nullable(),
      expiresAt: z.string().nullable(),
      /** Set when the entry is on a list this list's rules refer to ("in list", decision 69). */
      viaList: z.object({ id: z.number().int(), name: z.string() }).nullable(),
    })
    .nullable(),
  media: MediaItemDto,
});
export type ListItemDto = z.infer<typeof ListItemDto>;

export const ListPreviewInput = z.object({
  /** The stored list being edited, if any: a reference back to it is a loop. */
  id: z.number().int().positive().optional(),
  mediaType: MediaType,
  scope: ListScope.default({ plexSectionIds: [], arrServiceIds: [] }),
  rules: RuleTree,
});
export type ListPreviewInput = z.input<typeof ListPreviewInput>;

export const ListPreviewResult = z.object({
  /** Items in scope that were evaluated. */
  evaluated: z.number().int(),
  count: z.number().int(),
  totalSizeBytes: z.number(),
  /** Matches that cannot be deleted (not matched to exactly one Sonarr/Radarr item). */
  notDeletable: z.number().int(),
  /** Already whitelisted (globally, or on a list the rules refer to). */
  whitelisted: z.number().int(),
  /** First matches, largest first. */
  items: z.array(MediaItemDto),
});
export type ListPreviewResult = z.infer<typeof ListPreviewResult>;

export const ListEvaluationResult = z.object({
  listId: z.number().int(),
  matched: z.number().int(),
  added: z.number().int(),
  removed: z.number().int(),
  whitelisted: z.number().int(),
});
export type ListEvaluationResult = z.infer<typeof ListEvaluationResult>;

const ids = MediaItemIds;

export const ListItemAction = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('whitelist'),
    mediaItemIds: ids,
    /** "list" = only this list, "global" = every list. */
    scope: z.enum(['list', 'global']),
    expiresAt: z.string().datetime().nullable().optional(),
    reason: z.string().trim().max(500).optional(),
  }),
  z.object({ action: z.literal('unwhitelist'), mediaItemIds: ids }),
  z.object({ action: z.literal('resetTimer'), mediaItemIds: ids }),
  z.object({
    action: z.literal('delete'),
    mediaItemIds: ids,
    addImportExclusion: z.boolean(),
    /**
     * The dry run state the user saw when confirming. The server refuses the request (409) if the
     * setting has changed since, so a stale "dry run" dialog can never delete for real.
     */
    expectDryRun: z.boolean(),
  }),
]);
export type ListItemAction = z.infer<typeof ListItemAction>;

export const ActionItemResult = z.object({
  mediaItemId: z.number().int(),
  title: z.string(),
  ok: z.boolean(),
  message: z.string(),
});
export type ActionItemResult = z.infer<typeof ActionItemResult>;

export const ListItemActionResult = z.object({
  action: z.string(),
  dryRun: z.boolean(),
  succeeded: z.number().int(),
  failed: z.number().int(),
  results: z.array(ActionItemResult),
  /** Problems after the action that did not change its outcome (e.g. Seerr not cleared). */
  warnings: z.array(z.string()).optional(),
});
export type ListItemActionResult = z.infer<typeof ListItemActionResult>;

export const ActionLogAction = z.enum([
  'delete',
  /**
   * Written right before a real DELETE is sent to Sonarr/Radarr. The outcome follows as a
   * `delete` row with `details.attemptId`; an attempt without one means the process stopped in
   * between and the result is unknown.
   */
  'delete_attempt',
  'dry_run_delete',
  'whitelist',
  'unwhitelist',
  'reset_timer',
  /**
   * Legacy, written only by 0.3.0-rc.1: it removed a deleted title's Seerr media entry. Kept so
   * those rows (action_log is append-only) still parse and show on Activity.
   */
  'seerr_clear',
  /** After a batch with real deletes, Seerr was asked to run its availability sync. */
  'seerr_sync',
]);
export type ActionLogAction = z.infer<typeof ActionLogAction>;

export const ActionLogDto = z.object({
  id: z.number().int(),
  ts: z.string(),
  action: ActionLogAction,
  actor: z.string(),
  mediaItemId: z.number().int().nullable(),
  listId: z.number().int().nullable(),
  listName: z.string().nullable(),
  title: z.string(),
  mediaType: z.string().nullable(),
  arrServiceId: z.number().int().nullable(),
  sizeBytes: z.number().nullable(),
  dryRun: z.boolean(),
  success: z.boolean(),
  details: z.record(z.string(), z.unknown()).nullable(),
});
export type ActionLogDto = z.infer<typeof ActionLogDto>;

/** Values present in the library, for scope pickers and rule value suggestions. */
export const MediaFacets = z.object({
  libraries: z.array(z.object({ sectionId: z.string(), title: z.string(), type: MediaType })),
  instances: z.array(z.object({ id: z.number().int(), name: z.string(), type: z.string() })),
  values: z.record(z.string(), z.array(z.string())),
});
export type MediaFacets = z.infer<typeof MediaFacets>;
