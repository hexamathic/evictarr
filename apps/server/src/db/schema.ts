import { sql } from 'drizzle-orm';
import type { ListActionConfig, ListScope, NotificationEvent, RuleTree } from '@evictarr/shared';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;
/** ISO-8601 UTC timestamps stored as TEXT. */
const timestamp = (name: string) => text(name);

export const service = sqliteTable('service', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  type: text('type', { enum: ['sonarr', 'radarr', 'tautulli', 'plex', 'seerr'] }).notNull(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  /** Address the browser uses for links out, when it differs from `url` (null = use `url`). */
  externalUrl: text('external_url'),
  apiKey: text('api_key').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  /** Service-specific state and options: Plex `machineIdentifier`, Seerr `syncAfterDelete`. */
  settings: text('settings', { mode: 'json' }).$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at').notNull().default(now),
  updatedAt: timestamp('updated_at').notNull().default(now),
});

export const mediaItem = sqliteTable(
  'media_item',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    type: text('type', { enum: ['movie', 'series'] }).notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    tmdbId: integer('tmdb_id'),
    tvdbId: integer('tvdb_id'),
    imdbId: text('imdb_id'),
    plexRatingKey: text('plex_rating_key'),
    plexSectionId: text('plex_section_id'),
    plexLibraryTitle: text('plex_library_title'),
    plexGuid: text('plex_guid'),
    plexThumb: text('plex_thumb'),
    plexAddedAt: timestamp('plex_added_at'),
    plexLastViewedAt: timestamp('plex_last_viewed_at'),
    plexViewCount: integer('plex_view_count'),
    tautulliLastPlayed: timestamp('tautulli_last_played'),
    tautulliPlayCount: integer('tautulli_play_count'),
    arrServiceId: integer('arr_service_id').references(() => service.id, { onDelete: 'set null' }),
    arrId: integer('arr_id'),
    arrPath: text('arr_path'),
    sizeBytes: integer('size_bytes'),
    arrAddedAt: timestamp('arr_added_at'),
    releaseDate: timestamp('release_date'),
    matchStatus: text('match_status', {
      enum: ['matched', 'unmatched', 'ambiguous', 'arr_only'],
    }).notNull(),
    /** Less common provider fields (tags, genres, ratings, monitored, status, candidates...). */
    facts: text('facts', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    firstSeenAt: timestamp('first_seen_at').notNull().default(now),
    lastSyncedAt: timestamp('last_synced_at').notNull().default(now),
    /** Set when an item no longer appears in any source; cleared if it comes back. */
    removedAt: timestamp('removed_at'),
  },
  (t) => [
    uniqueIndex('media_item_plex_rating_key_uq').on(t.plexRatingKey),
    index('media_item_tmdb_idx').on(t.tmdbId),
    index('media_item_tvdb_idx').on(t.tvdbId),
    index('media_item_arr_idx').on(t.arrServiceId, t.arrId),
  ],
);

export const list = sqliteTable('list', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  mediaType: text('media_type', { enum: ['movie', 'series'] }).notNull(),
  /** Library sections / arr instances this list applies to. */
  scope: text('scope', { mode: 'json' }).$type<Partial<ListScope>>().notNull().default({}),
  rules: text('rules', { mode: 'json' }).$type<RuleTree>().notNull(),
  /** Cron expression for evaluation; null = follow sync. */
  schedule: text('schedule'),
  actionConfig: text('action_config', { mode: 'json' }).$type<ListActionConfig>().notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  lastEvaluatedAt: timestamp('last_evaluated_at'),
  createdAt: timestamp('created_at').notNull().default(now),
  updatedAt: timestamp('updated_at').notNull().default(now),
});

export const listItem = sqliteTable(
  'list_item',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    listId: integer('list_id')
      .notNull()
      .references(() => list.id, { onDelete: 'cascade' }),
    mediaItemId: integer('media_item_id')
      .notNull()
      .references(() => mediaItem.id, { onDelete: 'cascade' }),
    addedAt: timestamp('added_at').notNull().default(now),
    deleteAt: timestamp('delete_at'),
    status: text('status', { enum: ['active', 'whitelisted', 'deleted', 'removed'] })
      .notNull()
      .default('active'),
    updatedAt: timestamp('updated_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('list_item_list_media_uq').on(t.listId, t.mediaItemId),
    index('list_item_delete_at_idx').on(t.deleteAt),
  ],
);

export const exclusion = sqliteTable(
  'exclusion',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    mediaItemId: integer('media_item_id')
      .notNull()
      .references(() => mediaItem.id, { onDelete: 'cascade' }),
    /** Null = global exclusion (all lists). */
    listId: integer('list_id').references(() => list.id, { onDelete: 'cascade' }),
    reason: text('reason'),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').notNull().default(now),
  },
  (t) => [index('exclusion_media_idx').on(t.mediaItemId)],
);

/**
 * Immutable audit log. UPDATE and DELETE are blocked by triggers (see the custom migration).
 * No foreign keys, so entries survive the deletion of lists or media items.
 */
export const actionLog = sqliteTable(
  'action_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ts: timestamp('ts').notNull().default(now),
    action: text('action', {
      enum: [
        'delete',
        'delete_attempt',
        'dry_run_delete',
        'whitelist',
        'unwhitelist',
        'reset_timer',
        // Legacy (0.3.0-rc.1), see ActionLogAction.
        'seerr_clear',
        'seerr_sync',
      ],
    }).notNull(),
    /** "user:<name>", "job:auto-delete", ... */
    actor: text('actor').notNull(),
    mediaItemId: integer('media_item_id'),
    listId: integer('list_id'),
    /** Snapshots, so the log stays readable after the item is gone. */
    title: text('title').notNull(),
    mediaType: text('media_type'),
    arrServiceId: integer('arr_service_id'),
    arrId: integer('arr_id'),
    sizeBytes: integer('size_bytes'),
    dryRun: integer('dry_run', { mode: 'boolean' }).notNull(),
    success: integer('success', { mode: 'boolean' }).notNull(),
    details: text('details', { mode: 'json' }).$type<Record<string, unknown>>(),
  },
  (t) => [index('action_log_ts_idx').on(t.ts)],
);

export const jobRun = sqliteTable(
  'job_run',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    job: text('job').notNull(),
    status: text('status', { enum: ['running', 'success', 'failed'] }).notNull(),
    trigger: text('trigger', { enum: ['manual', 'schedule', 'startup'] }).notNull(),
    startedAt: timestamp('started_at').notNull().default(now),
    finishedAt: timestamp('finished_at'),
    /** Last sign of progress while running (see jobs/runner.ts). */
    heartbeatAt: timestamp('heartbeat_at'),
    stats: text('stats', { mode: 'json' }).$type<Record<string, unknown>>(),
    error: text('error'),
  },
  (t) => [index('job_run_job_started_idx').on(t.job, t.startedAt)],
);

/** Discord / generic webhook targets. `url` is a secret, like service API keys. */
export const notification = sqliteTable('notification', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  type: text('type', { enum: ['discord', 'webhook'] }).notNull(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  events: text('events', { mode: 'json' }).$type<NotificationEvent[]>().notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: timestamp('created_at').notNull().default(now),
  updatedAt: timestamp('updated_at').notNull().default(now),
});

export const setting = sqliteTable('setting', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).notNull(),
  updatedAt: timestamp('updated_at').notNull().default(now),
});

export const user = sqliteTable('user', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  createdAt: timestamp('created_at').notNull().default(now),
});

/**
 * Hourly usage of media disks (see disks/history.ts). Rows older than 30 days are thinned to one
 * per disk per UTC day. Not a log: nothing here records a change made by Evictarr.
 */
export const diskSnapshot = sqliteTable(
  'disk_snapshot',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    takenAt: timestamp('taken_at').notNull(),
    /** `${path}|${totalBytes}`, as in DiskDto. */
    diskKey: text('disk_key').notNull(),
    path: text('path').notNull(),
    totalBytes: integer('total_bytes').notNull(),
    freeBytes: integer('free_bytes').notNull(),
  },
  (t) => [index('disk_snapshot_key_taken_idx').on(t.diskKey, t.takenAt)],
);
