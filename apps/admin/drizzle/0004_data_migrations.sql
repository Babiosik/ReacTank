CREATE TABLE `data_migrations` (
	`id` text PRIMARY KEY NOT NULL,
	`applied_at` integer NOT NULL,
	`backup` text DEFAULT '' NOT NULL
);
