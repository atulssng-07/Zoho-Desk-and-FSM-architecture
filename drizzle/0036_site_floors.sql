CREATE TABLE "site_floors" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"site_id" bigint NOT NULL,
	"name" varchar(60) NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "floor_id" bigint;--> statement-breakpoint
ALTER TABLE "site_floors" ADD CONSTRAINT "site_floors_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "site_floors_site_name_unique" ON "site_floors" USING btree ("site_id",lower("name"));--> statement-breakpoint
CREATE INDEX "site_floors_site_idx" ON "site_floors" USING btree ("site_id","sort_order");--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_floor_id_site_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."site_floors"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tickets_history_idx" ON "tickets" ("site_id", "floor_id", "category_id", "subcategory_id", "created_at" DESC) WHERE "deleted_at" IS NULL;--> statement-breakpoint
-- Repeat complaint rules (Settings → Work Order history)
INSERT INTO "app_settings" ("key", "value") VALUES
  ('repeat_min_count', '2'),
  ('repeat_days', '90'),
  ('repeat_exact_sub', 'true'),
  ('repeat_resolved_only', 'false'),
  ('repeat_reopen_separate', 'true')
ON CONFLICT ("key") DO NOTHING;
