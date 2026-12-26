CREATE TABLE "runo_snapshot_follow_ups" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"runo_user_id" varchar(140) NOT NULL,
	"snapshot_fingerprint" varchar(64) NOT NULL,
	"source_date" varchar(10) NOT NULL,
	"external_call_id" varchar(140) NOT NULL,
	"direction" varchar(16) NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"follow_up_status" varchar(16) DEFAULT 'pending' NOT NULL,
	"priority" varchar(16) DEFAULT 'medium' NOT NULL,
	"follow_up_at" timestamp with time zone NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runo_snap_fu_unique_record" UNIQUE("user_id","runo_user_id","snapshot_fingerprint"),
	CONSTRAINT "runo_snap_fu_direction_check" CHECK ("runo_snapshot_follow_ups"."direction" in ('incoming', 'outgoing', 'missed')),
	CONSTRAINT "runo_snap_fu_status_check" CHECK ("runo_snapshot_follow_ups"."follow_up_status" in ('pending', 'completed')),
	CONSTRAINT "runo_snap_fu_priority_check" CHECK ("runo_snapshot_follow_ups"."priority" in ('low', 'medium', 'high', 'urgent'))
);
--> statement-breakpoint
ALTER TABLE "runo_snapshot_follow_ups" ADD CONSTRAINT "runo_snap_fu_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "runo_snapshot_follow_ups" ADD CONSTRAINT "runo_snap_fu_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "runo_snapshot_follow_ups" ADD CONSTRAINT "runo_snap_fu_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "runo_snap_fu_owner_status_idx" ON "runo_snapshot_follow_ups" USING btree ("user_id","runo_user_id","follow_up_status");
--> statement-breakpoint
CREATE INDEX "runo_snap_fu_due_idx" ON "runo_snapshot_follow_ups" USING btree ("follow_up_at");
