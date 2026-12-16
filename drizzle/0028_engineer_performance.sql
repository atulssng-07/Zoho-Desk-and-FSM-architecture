CREATE TABLE "lystloc_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"source" varchar(10) NOT NULL,
	"external_id" varchar(140) NOT NULL,
	"employee_ref" varchar(140) NOT NULL,
	"engineer_id" bigint,
	"event_type" varchar(10) NOT NULL,
	"event_at" timestamp with time zone NOT NULL,
	"latitude" numeric(9, 6),
	"longitude" numeric(9, 6),
	"accuracy_m" integer,
	"raw" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"match_status" varchar(20) DEFAULT 'PENDING' NOT NULL,
	"call_id" bigint,
	"distance_m" integer,
	"candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"match_note" text DEFAULT '' NOT NULL,
	"matched_by" integer,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lystloc_events_type_check" CHECK ("lystloc_events"."event_type" in ('check_in', 'check_out')),
	CONSTRAINT "lystloc_events_source_check" CHECK ("lystloc_events"."source" in ('push', 'erpnext', 'lystloc')),
	CONSTRAINT "lystloc_events_match_check" CHECK ("lystloc_events"."match_status" in ('PENDING', 'MATCHED', 'NO_VISIT', 'NEEDS_REVIEW', 'UNKNOWN_ENGINEER'))
);
--> statement-breakpoint
CREATE TABLE "visit_verifications" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"call_id" bigint NOT NULL,
	"engineer_id" bigint NOT NULL,
	"status" varchar(20) NOT NULL,
	"auto_status" varchar(20) NOT NULL,
	"check_in_event_id" bigint,
	"check_out_event_id" bigint,
	"distance_m" integer,
	"geofence_m" integer,
	"recovered_reached_at" timestamp with time zone,
	"recovered_left_at" timestamp with time zone,
	"recovery_reason" text DEFAULT '' NOT NULL,
	"reviewed_by" integer,
	"reviewed_at" timestamp with time zone,
	"review_note" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "visit_verifications_status_check" CHECK ("visit_verifications"."status" in ('VERIFIED', 'FLAGGED', 'UNVERIFIED', 'NEEDS_REVIEW')),
	CONSTRAINT "visit_verifications_auto_check" CHECK ("visit_verifications"."auto_status" in ('VERIFIED', 'FLAGGED', 'UNVERIFIED', 'NEEDS_REVIEW'))
);
--> statement-breakpoint
ALTER TABLE "call_engineers" ADD COLUMN "assigned_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "lystloc_events" ADD CONSTRAINT "lystloc_events_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lystloc_events" ADD CONSTRAINT "lystloc_events_call_id_service_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."service_calls"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lystloc_events" ADD CONSTRAINT "lystloc_events_matched_by_users_id_fk" FOREIGN KEY ("matched_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_verifications" ADD CONSTRAINT "visit_verifications_call_id_service_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."service_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_verifications" ADD CONSTRAINT "visit_verifications_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_verifications" ADD CONSTRAINT "visit_verifications_check_in_event_id_lystloc_events_id_fk" FOREIGN KEY ("check_in_event_id") REFERENCES "public"."lystloc_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_verifications" ADD CONSTRAINT "visit_verifications_check_out_event_id_lystloc_events_id_fk" FOREIGN KEY ("check_out_event_id") REFERENCES "public"."lystloc_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_verifications" ADD CONSTRAINT "visit_verifications_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lystloc_events_source_ext_unique" ON "lystloc_events" USING btree ("source","external_id");--> statement-breakpoint
CREATE INDEX "lystloc_events_engineer_time_idx" ON "lystloc_events" USING btree ("engineer_id","event_at");--> statement-breakpoint
CREATE INDEX "lystloc_events_call_idx" ON "lystloc_events" USING btree ("call_id");--> statement-breakpoint
CREATE UNIQUE INDEX "visit_verifications_call_engineer_unique" ON "visit_verifications" USING btree ("call_id","engineer_id");--> statement-breakpoint
CREATE INDEX "visit_verifications_engineer_idx" ON "visit_verifications" USING btree ("engineer_id");--> statement-breakpoint
-- Existing assignments: when the call was first scheduled (else created)
UPDATE "call_engineers" ce SET "assigned_at" = COALESCE(
  (SELECT min(a."created_at") FROM "call_activities" a WHERE a."call_id" = ce."call_id" AND a."activity_type" = 'Scheduling'),
  (SELECT sc."created_at" FROM "service_calls" sc WHERE sc."id" = ce."call_id"),
  now());
--> statement-breakpoint
-- Engineer Performance: who may see / review (change in Role Permissions)
INSERT INTO "doc_permissions" ("role_id", "doctype", "actions", "only_if_owner")
SELECT r.id, v.doctype, v.actions, v.own FROM (VALUES
  ('Manager', 'Engineer Performance', ARRAY['read','write']::text[], false),
  ('Service Coordinator', 'Engineer Performance', ARRAY['read']::text[], false),
  ('Director', 'Engineer Performance', ARRAY['read']::text[], false),
  ('Engineer', 'Engineer Performance', ARRAY['read']::text[], true)
) AS v(role, doctype, actions, own)
JOIN "roles" r ON r."name" = v.role
ON CONFLICT ("role_id", "doctype") DO NOTHING;
--> statement-breakpoint
INSERT INTO "app_settings" ("key", "value") VALUES
  ('perf_lystloc_enabled', 'true'),
  ('perf_checkin_source', 'push'),
  ('perf_erpnext_device_filter', ''),
  ('perf_geofence_m', '200'),
  ('perf_use_site_geofence', 'true'),
  ('perf_match_window_h', '3'),
  ('perf_recover_arrival', 'true'),
  ('perf_working_days', 'business-hours'),
  ('perf_assigned_statuses', 'Pending Assignment,Scheduled,In Progress,Awaiting Material,Awaiting Approval,Reschedule Required,Completed'),
  ('perf_category_level', 'category'),
  ('perf_min_sample', '5'),
  ('perf_default_period', 'this-month'),
  ('perf_keep_days', '400')
ON CONFLICT ("key") DO NOTHING;
