CREATE TABLE `action_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ts` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`action` text NOT NULL,
	`actor` text NOT NULL,
	`media_item_id` integer,
	`list_id` integer,
	`title` text NOT NULL,
	`media_type` text,
	`arr_service_id` integer,
	`arr_id` integer,
	`size_bytes` integer,
	`dry_run` integer NOT NULL,
	`success` integer NOT NULL,
	`details` text
);
--> statement-breakpoint
CREATE INDEX `action_log_ts_idx` ON `action_log` (`ts`);--> statement-breakpoint
CREATE TABLE `exclusion` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`media_item_id` integer NOT NULL,
	`list_id` integer,
	`reason` text,
	`expires_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`media_item_id`) REFERENCES `media_item`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`list_id`) REFERENCES `list`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `exclusion_media_idx` ON `exclusion` (`media_item_id`);--> statement-breakpoint
CREATE TABLE `job_run` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job` text NOT NULL,
	`status` text NOT NULL,
	`trigger` text NOT NULL,
	`started_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`finished_at` text,
	`stats` text,
	`error` text
);
--> statement-breakpoint
CREATE INDEX `job_run_job_started_idx` ON `job_run` (`job`,`started_at`);--> statement-breakpoint
CREATE TABLE `list` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`media_type` text NOT NULL,
	`scope` text DEFAULT '{}' NOT NULL,
	`rules` text NOT NULL,
	`schedule` text,
	`action_config` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `list_item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`list_id` integer NOT NULL,
	`media_item_id` integer NOT NULL,
	`added_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`delete_at` text,
	`status` text DEFAULT 'active' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`list_id`) REFERENCES `list`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`media_item_id`) REFERENCES `media_item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `list_item_list_media_uq` ON `list_item` (`list_id`,`media_item_id`);--> statement-breakpoint
CREATE INDEX `list_item_delete_at_idx` ON `list_item` (`delete_at`);--> statement-breakpoint
CREATE TABLE `media_item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`year` integer,
	`tmdb_id` integer,
	`tvdb_id` integer,
	`imdb_id` text,
	`plex_rating_key` text,
	`plex_section_id` text,
	`plex_library_title` text,
	`plex_guid` text,
	`plex_thumb` text,
	`plex_added_at` text,
	`plex_last_viewed_at` text,
	`plex_view_count` integer,
	`tautulli_last_played` text,
	`tautulli_play_count` integer,
	`arr_service_id` integer,
	`arr_id` integer,
	`arr_path` text,
	`size_bytes` integer,
	`arr_added_at` text,
	`release_date` text,
	`match_status` text NOT NULL,
	`facts` text DEFAULT '{}' NOT NULL,
	`first_seen_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_synced_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`removed_at` text,
	FOREIGN KEY (`arr_service_id`) REFERENCES `service`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_item_plex_rating_key_uq` ON `media_item` (`plex_rating_key`);--> statement-breakpoint
CREATE INDEX `media_item_tmdb_idx` ON `media_item` (`tmdb_id`);--> statement-breakpoint
CREATE INDEX `media_item_tvdb_idx` ON `media_item` (`tvdb_id`);--> statement-breakpoint
CREATE INDEX `media_item_arr_idx` ON `media_item` (`arr_service_id`,`arr_id`);--> statement-breakpoint
CREATE TABLE `service` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`api_key` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`settings` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `setting` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `user` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_username_unique` ON `user` (`username`);