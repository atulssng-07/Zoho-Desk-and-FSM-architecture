ALTER TABLE "users" ADD COLUMN "email" varchar(140);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mobile" varchar(20) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "telegram_chat_id" varchar(40) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "role" varchar(30) DEFAULT 'Support Agent' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_login_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique" ON "users" USING btree (lower("email")) WHERE "users"."email" is not null;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_check" CHECK ("users"."role" in ('Admin', 'Service Coordinator', 'Support Agent', 'Engineer', 'Manager', 'Director'));--> statement-breakpoint
-- Existing admins become the Admin role; everyone else starts as Service Coordinator (change on the Users screen)
UPDATE "users" SET "role" = CASE WHEN "is_admin" THEN 'Admin' ELSE 'Service Coordinator' END;
