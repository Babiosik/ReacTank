CREATE TABLE `map_versions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`map_id` text NOT NULL,
	`json` text NOT NULL,
	`comment` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`published_at` integer,
	`is_active` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `map_versions_map_idx` ON `map_versions` (`map_id`);--> statement-breakpoint
CREATE INDEX `map_versions_active_idx` ON `map_versions` (`is_active`);--> statement-breakpoint
ALTER TABLE `matches` ADD `map_version` integer DEFAULT 0 NOT NULL;