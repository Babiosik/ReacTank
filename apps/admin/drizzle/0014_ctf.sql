ALTER TABLE `match_players` ADD `steals` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `match_players` ADD `captures` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `match_players` ADD `returns` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `matches` ADD `ctf` text;