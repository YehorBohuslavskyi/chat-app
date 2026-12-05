CREATE TABLE `auth_access_tokens` (`id` integer not null primary key autoincrement, `tokenable_id` integer not null, `type` varchar(255) not null, `name` varchar(255) null, `hash` varchar(255) not null, `abilities` text not null, `created_at` datetime, `updated_at` datetime, `last_used_at` datetime null, `expires_at` datetime null, foreign key(`tokenable_id`) references `users`(`id`) on delete CASCADE);

CREATE TABLE `channel_bans` (`channel_id` integer not null, `user_id` integer not null, `reason` text check (`reason` in ('admin', 'votes')) not null, `banned_at` datetime not null, foreign key(`channel_id`) references `channels`(`id`) on delete CASCADE, foreign key(`user_id`) references `users`(`id`) on delete CASCADE, primary key (`channel_id`, `user_id`));

CREATE TABLE `channel_members` (`channel_id` integer not null, `user_id` integer not null, `joined_at` datetime not null, `invited_at` datetime null, `invitation_seen` boolean not null default '1', foreign key(`channel_id`) references `channels`(`id`) on delete CASCADE, foreign key(`user_id`) references `users`(`id`) on delete CASCADE, primary key (`channel_id`, `user_id`));

CREATE TABLE `channels` (`id` integer not null primary key autoincrement, `name` varchar(32) not null, `description` varchar(160) not null default '', `type` text check (`type` in ('public', 'private')) not null, `admin_id` integer not null, `created_at` datetime not null, `last_message_at` datetime not null, foreign key(`admin_id`) references `users`(`id`));

CREATE TABLE `kick_votes` (`channel_id` integer not null, `target_id` integer not null, `voter_id` integer not null, `created_at` datetime not null, foreign key(`channel_id`) references `channels`(`id`) on delete CASCADE, foreign key(`target_id`) references `users`(`id`) on delete CASCADE, foreign key(`voter_id`) references `users`(`id`) on delete CASCADE, primary key (`channel_id`, `target_id`, `voter_id`));

CREATE TABLE `message_mentions` (`message_id` integer not null, `user_id` integer not null, foreign key(`message_id`) references `messages`(`id`) on delete CASCADE, foreign key(`user_id`) references `users`(`id`) on delete CASCADE, primary key (`message_id`, `user_id`));

CREATE TABLE `messages` (`id` integer not null primary key autoincrement, `channel_id` integer not null, `sender_id` integer not null, `body` text not null, `created_at` datetime not null, foreign key(`channel_id`) references `channels`(`id`) on delete CASCADE, foreign key(`sender_id`) references `users`(`id`) on delete CASCADE);

CREATE TABLE "users" (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `full_name` varchar(255) NULL, `email` varchar(254) NOT NULL, `password` varchar(255) NOT NULL, `created_at` datetime NOT NULL, `updated_at` datetime NULL, `first_name` varchar(100) NOT NULL DEFAULT '', `last_name` varchar(100) NOT NULL DEFAULT '', `nickname` varchar(32) NOT NULL, status varchar(8) NOT NULL DEFAULT 'online'
       CHECK (status IN ('online', 'dnd', 'offline')), notification_mode varchar(8) NOT NULL DEFAULT 'all'
       CHECK (notification_mode IN ('all', 'mentions')));
