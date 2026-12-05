CREATE TABLE `match_players` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`match_id` integer NOT NULL,
	`account_id` integer,
	`name` text NOT NULL,
	`bot` integer NOT NULL,
	`team` integer NOT NULL,
	`hull_id` text NOT NULL,
	`weapon_id` text NOT NULL,
	`kills` integer NOT NULL,
	`deaths` integer NOT NULL,
	`damage` integer NOT NULL,
	`healing` integer NOT NULL,
	`shots` integer NOT NULL,
	`hits` integer NOT NULL,
	`played_ms` integer NOT NULL,
	`loadouts` text NOT NULL,
	FOREIGN KEY (`match_id`) REFERENCES `matches`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `match_players_match_idx` ON `match_players` (`match_id`);--> statement-breakpoint
CREATE INDEX `match_players_account_idx` ON `match_players` (`account_id`);--> statement-breakpoint
CREATE TABLE `matches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`key` text NOT NULL,
	`room_id` text NOT NULL,
	`battle_name` text NOT NULL,
	`map_id` text NOT NULL,
	`mode` text NOT NULL,
	`seed` integer NOT NULL,
	`bot_difficulty` text NOT NULL,
	`settings` text NOT NULL,
	`duration_ms` integer NOT NULL,
	`winner` integer NOT NULL,
	`score0` integer NOT NULL,
	`score1` integer NOT NULL,
	`balance_version` integer NOT NULL,
	`config_hash` text NOT NULL,
	`ended_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `matches_key_idx` ON `matches` (`key`);--> statement-breakpoint
CREATE INDEX `matches_ended_idx` ON `matches` (`ended_at`);--> statement-breakpoint
CREATE INDEX `matches_version_idx` ON `matches` (`balance_version`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`login` text NOT NULL,
	`name` text NOT NULL,
	`role` text DEFAULT 'player' NOT NULL,
	`password_hash` text NOT NULL,
	`garage` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_login_idx` ON `users` (`login`);