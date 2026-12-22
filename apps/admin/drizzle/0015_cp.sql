ALTER TABLE `match_players` ADD `point_captures` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `match_players` ADD `point_neutralizes` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `matches` ADD `cp` text;