ALTER TABLE `match_players` ADD `boxes` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `match_players` ADD `box_crystals` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `matches` ADD `drops` text;