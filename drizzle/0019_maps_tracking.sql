CREATE TABLE "engineer_locations" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"engineer_id" bigint NOT NULL,
	"latitude" numeric(9, 6) NOT NULL,
	"longitude" numeric(9, 6) NOT NULL,
	"accuracy_m" integer,
	"speed_kmh" numeric(6, 1),
	"heading" integer,
	"recorded_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" varchar(10) NOT NULL,
	"call_id" bigint,
	CONSTRAINT "engineer_locations_source_check" CHECK ("engineer_locations"."source" in ('App', 'Lystloc'))
);
--> statement-breakpoint
CREATE TABLE "location_requests" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"token" varchar(64) NOT NULL,
	"site_id" bigint NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"latitude" numeric(9, 6),
	"longitude" numeric(9, 6),
	"accuracy_m" integer,
	"method" varchar(20),
	CONSTRAINT "location_requests_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "route_cache" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"from_lat" numeric(9, 5) NOT NULL,
	"from_lng" numeric(9, 5) NOT NULL,
	"to_lat" numeric(9, 5) NOT NULL,
	"to_lng" numeric(9, 5) NOT NULL,
	"distance_km" numeric(8, 2) NOT NULL,
	"minutes" integer NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "travel_claims" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"call_id" bigint NOT NULL,
	"engineer_id" bigint NOT NULL,
	"site_id" bigint NOT NULL,
	"visit_date" date NOT NULL,
	"from_label" varchar(140) DEFAULT '' NOT NULL,
	"one_way_km" numeric(8, 2) DEFAULT 0 NOT NULL,
	"round_trip_km" numeric(8, 2) DEFAULT 0 NOT NULL,
	"method" varchar(10) NOT NULL,
	"rate_per_km" numeric(8, 2) DEFAULT 0 NOT NULL,
	"amount" numeric(12, 2) DEFAULT 0 NOT NULL,
	"reached_at" timestamp with time zone,
	"reached_distance_m" integer,
	"status" varchar(10) DEFAULT 'Pending' NOT NULL,
	"adjust_reason" text DEFAULT '' NOT NULL,
	"decided_by" integer,
	"decided_at" timestamp with time zone,
	"decision_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "travel_claims_status_check" CHECK ("travel_claims"."status" in ('Pending', 'Approved', 'Rejected', 'Paid')),
	CONSTRAINT "travel_claims_method_check" CHECK ("travel_claims"."method" in ('road', 'estimated', 'manual')),
	CONSTRAINT "travel_claims_km_check" CHECK ("travel_claims"."one_way_km" >= 0 and "travel_claims"."one_way_km" <= 2000)
);
--> statement-breakpoint
ALTER TABLE "sites" ALTER COLUMN "latitude" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "sites" ALTER COLUMN "longitude" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "call_engineers" ADD COLUMN "on_the_way_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "call_engineers" ADD COLUMN "reached_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "call_engineers" ADD COLUMN "reached_distance_m" integer;--> statement-breakpoint
ALTER TABLE "engineers" ADD COLUMN "base_label" varchar(140) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "engineers" ADD COLUMN "base_latitude" numeric(9, 6);--> statement-breakpoint
ALTER TABLE "engineers" ADD COLUMN "base_longitude" numeric(9, 6);--> statement-breakpoint
ALTER TABLE "engineers" ADD COLUMN "last_latitude" numeric(9, 6);--> statement-breakpoint
ALTER TABLE "engineers" ADD COLUMN "last_longitude" numeric(9, 6);--> statement-breakpoint
ALTER TABLE "engineers" ADD COLUMN "last_accuracy_m" integer;--> statement-breakpoint
ALTER TABLE "engineers" ADD COLUMN "last_speed_kmh" numeric(6, 1);--> statement-breakpoint
ALTER TABLE "engineers" ADD COLUMN "last_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "engineers" ADD COLUMN "last_source" varchar(10);--> statement-breakpoint
ALTER TABLE "service_calls" ADD COLUMN "track_token" varchar(64);--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "location_source" varchar(30) DEFAULT 'Entered' NOT NULL;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "location_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "location_accuracy_m" integer;--> statement-breakpoint
ALTER TABLE "engineer_locations" ADD CONSTRAINT "engineer_locations_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineer_locations" ADD CONSTRAINT "engineer_locations_call_id_service_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."service_calls"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_requests" ADD CONSTRAINT "location_requests_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_claims" ADD CONSTRAINT "travel_claims_call_id_service_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."service_calls"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_claims" ADD CONSTRAINT "travel_claims_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_claims" ADD CONSTRAINT "travel_claims_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "engineer_locations_engineer_time_idx" ON "engineer_locations" USING btree ("engineer_id","recorded_at");--> statement-breakpoint
CREATE INDEX "engineer_locations_time_idx" ON "engineer_locations" USING btree ("recorded_at");--> statement-breakpoint
CREATE INDEX "location_requests_site_idx" ON "location_requests" USING btree ("site_id");--> statement-breakpoint
CREATE UNIQUE INDEX "route_cache_points_unique" ON "route_cache" USING btree ("from_lat","from_lng","to_lat","to_lng");--> statement-breakpoint
CREATE UNIQUE INDEX "travel_claims_call_engineer_unique" ON "travel_claims" USING btree ("call_id","engineer_id");--> statement-breakpoint
CREATE INDEX "travel_claims_engineer_date_idx" ON "travel_claims" USING btree ("engineer_id","visit_date");--> statement-breakpoint
CREATE INDEX "travel_claims_date_idx" ON "travel_claims" USING btree ("visit_date");--> statement-breakpoint
ALTER TABLE "service_calls" ADD CONSTRAINT "service_calls_track_token_unique" UNIQUE("track_token");--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_latlng_both" CHECK (("sites"."latitude" is null) = ("sites"."longitude" is null));--> statement-breakpoint
-- Travel settings (Setup → Travel Allowance → Settings). Office blank until Admin pins it.
INSERT INTO "app_settings" ("key", "value") VALUES
  ('office_label', 'Head office'),
  ('office_latitude', ''),
  ('office_longitude', ''),
  ('travel_rate_per_km', '0'),
  ('office_phone', '')
ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint
INSERT INTO "doc_permissions" ("role_id", "doctype", "actions", "only_if_owner")
SELECT r.id, v.doctype, v.actions, v.own FROM (VALUES
  ('Manager', 'Travel Allowance', ARRAY['read','write','approve']::text[], false),
  ('Service Coordinator', 'Travel Allowance', ARRAY['read','write']::text[], false),
  ('Director', 'Travel Allowance', ARRAY['read']::text[], false),
  ('Accounts Team', 'Travel Allowance', ARRAY['read','approve']::text[], false),
  ('Engineer', 'Travel Allowance', ARRAY['read']::text[], true),
  ('Manager', 'Live Location', ARRAY['read']::text[], false),
  ('Service Coordinator', 'Live Location', ARRAY['read']::text[], false),
  ('Director', 'Live Location', ARRAY['read']::text[], false)
) AS v(role, doctype, actions, own)
JOIN "roles" r ON r."name" = v.role
ON CONFLICT ("role_id", "doctype") DO NOTHING;
