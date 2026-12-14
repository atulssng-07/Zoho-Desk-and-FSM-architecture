CREATE TABLE "record_activity" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"record_key" varchar(20) NOT NULL,
	"record_id" bigint NOT NULL,
	"user_id" integer,
	"action" varchar(20) NOT NULL,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "record_activity_key_check" CHECK ("record_activity"."record_key" in ('ticket', 'call', 'customer', 'site', 'asset', 'amc', 'engineer'))
);
--> statement-breakpoint
CREATE TABLE "record_assignments" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"record_key" varchar(20) NOT NULL,
	"record_id" bigint NOT NULL,
	"user_id" integer NOT NULL,
	"note" varchar(300) DEFAULT '' NOT NULL,
	"assigned_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "record_assignments_key_check" CHECK ("record_assignments"."record_key" in ('ticket', 'call', 'customer', 'site', 'asset', 'amc', 'engineer'))
);
--> statement-breakpoint
CREATE TABLE "record_comments" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"record_key" varchar(20) NOT NULL,
	"record_id" bigint NOT NULL,
	"user_id" integer,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "record_comments_key_check" CHECK ("record_comments"."record_key" in ('ticket', 'call', 'customer', 'site', 'asset', 'amc', 'engineer'))
);
--> statement-breakpoint
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_module_check";--> statement-breakpoint
ALTER TABLE "record_assignments" ADD CONSTRAINT "record_assignments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "record_activity_record_idx" ON "record_activity" USING btree ("record_key","record_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "record_assignments_unique" ON "record_assignments" USING btree ("record_key","record_id","user_id");--> statement-breakpoint
CREATE INDEX "record_assignments_user_idx" ON "record_assignments" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "record_comments_record_idx" ON "record_comments" USING btree ("record_key","record_id");--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_module_check" CHECK ("attachments"."ref_module" in ('Ticket', 'Asset', 'AMC', 'Site', 'Call', 'Customer', 'Engineer'));