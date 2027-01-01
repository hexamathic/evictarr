CREATE TABLE `disk_snapshot` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`taken_at` text NOT NULL,
	`disk_key` text NOT NULL,
	`path` text NOT NULL,
	`total_bytes` integer NOT NULL,
	`free_bytes` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `disk_snapshot_key_taken_idx` ON `disk_snapshot` (`disk_key`,`taken_at`);