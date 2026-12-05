CREATE TABLE `config_versions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`json` text NOT NULL,
	`comment` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`published_at` integer,
	`is_active` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `config_versions_active_idx` ON `config_versions` (`is_active`);--> statement-breakpoint
CREATE INDEX `config_versions_published_idx` ON `config_versions` (`published_at`);