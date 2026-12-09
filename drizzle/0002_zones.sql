CREATE TABLE "zones" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"name" varchar(60) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "zone_id" bigint;--> statement-breakpoint
ALTER TABLE "zones" ADD CONSTRAINT "zones_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zones" ADD CONSTRAINT "zones_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "zones_name_unique" ON "zones" USING btree (lower("name")) WHERE "zones"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_zone_id_zones_id_fk" FOREIGN KEY ("zone_id") REFERENCES "public"."zones"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Starting zones (the list proposed in the spec, Phase 1 question 5)
INSERT INTO "zones" ("name")
SELECT v.name FROM (VALUES ('Dehradun'), ('Rishikesh-Haridwar'), ('Kumaon'), ('Delhi NCR'), ('Mumbai'), ('Gujarat'), ('Other')) AS v(name)
WHERE NOT EXISTS (SELECT 1 FROM "zones" z WHERE lower(z."name") = lower(v.name));--> statement-breakpoint
-- Any other zone name already used on a site becomes a zone too
INSERT INTO "zones" ("name")
SELECT DISTINCT s."zone" FROM "sites" s
WHERE NOT EXISTS (SELECT 1 FROM "zones" z WHERE lower(z."name") = lower(s."zone"));--> statement-breakpoint
UPDATE "sites" s SET "zone_id" = z."id" FROM "zones" z WHERE lower(z."name") = lower(s."zone");
