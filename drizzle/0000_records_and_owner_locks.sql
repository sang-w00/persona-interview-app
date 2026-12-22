CREATE TABLE `records` (
  `kind` text NOT NULL,
  `id` text NOT NULL,
  `owner` text NOT NULL,
  `body` text NOT NULL,
  `updated` integer NOT NULL,
  PRIMARY KEY (`kind`, `id`)
);
--> statement-breakpoint
CREATE INDEX `by_owner` ON `records` (`owner`, `kind`, `updated`);
--> statement-breakpoint
CREATE TABLE `owner_locks` (
  `owner` text PRIMARY KEY NOT NULL,
  `token` text NOT NULL,
  `expires` integer NOT NULL
);
