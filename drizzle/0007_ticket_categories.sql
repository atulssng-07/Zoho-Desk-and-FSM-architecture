CREATE TABLE "ticket_categories" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"category_name" varchar(80) NOT NULL,
	"parent_id" bigint,
	"default_priority" varchar(2) NOT NULL,
	"skill_id" bigint,
	"est_hours" numeric(5, 2),
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ticket_categories_priority_check" CHECK ("ticket_categories"."default_priority" in ('P1', 'P2', 'P3', 'P4')),
	CONSTRAINT "ticket_categories_hours_check" CHECK ("ticket_categories"."est_hours" is null or ("ticket_categories"."est_hours" > 0 and "ticket_categories"."est_hours" <= 200)),
	CONSTRAINT "ticket_categories_not_own_parent" CHECK ("ticket_categories"."parent_id" is null or "ticket_categories"."parent_id" <> "ticket_categories"."id")
);
--> statement-breakpoint
ALTER TABLE "ticket_categories" ADD CONSTRAINT "ticket_categories_parent_id_ticket_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."ticket_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_categories" ADD CONSTRAINT "ticket_categories_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_categories" ADD CONSTRAINT "ticket_categories_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_categories" ADD CONSTRAINT "ticket_categories_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_categories_parent_idx" ON "ticket_categories" USING btree ("parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_categories_name_unique" ON "ticket_categories" USING btree (coalesce("parent_id", 0),lower("category_name")) WHERE "ticket_categories"."deleted_at" is null;--> statement-breakpoint
-- Starting categories (edit them on the Ticket Categories screen)
INSERT INTO "ticket_categories" ("category_name", "default_priority", "skill_id", "est_hours")
SELECT v.name, v.priority, (SELECT s.id FROM "skills" s WHERE s."name" = v.skill AND s.deleted_at IS NULL LIMIT 1), v.hours
FROM (VALUES
  ('CCTV', 'P3', 'CCTV installation', 2.0),
  ('Fire Alarm', 'P2', 'Fire alarm panel', 2.0),
  ('Network', 'P3', 'Switch / router / firewall', 2.0),
  ('Access Control', 'P3', 'Access control & biometrics', 2.0),
  ('PA', 'P3', 'PA system', 2.0),
  ('AV', 'P3', 'AV / video conferencing', 2.0),
  ('Server/IT', 'P2', 'Server & storage', 3.0),
  ('Other', 'P4', NULL, 1.0)
) AS v(name, priority, skill, hours)
WHERE NOT EXISTS (SELECT 1 FROM "ticket_categories" c WHERE c.parent_id IS NULL AND lower(c."category_name") = lower(v.name) AND c.deleted_at IS NULL);
--> statement-breakpoint
INSERT INTO "ticket_categories" ("category_name", "parent_id", "default_priority", "skill_id", "est_hours")
SELECT v.name, p.id, v.priority, (SELECT s.id FROM "skills" s WHERE s."name" = v.skill AND s.deleted_at IS NULL LIMIT 1), v.hours
FROM (VALUES
  ('CCTV', 'No video / camera offline', 'P3', 'CCTV installation', 2.0),
  ('CCTV', 'NVR not recording', 'P2', 'NVR / VMS configuration', 2.0),
  ('CCTV', 'Playback / footage needed', 'P3', 'NVR / VMS configuration', 1.0),
  ('CCTV', 'Image not clear', 'P4', 'CCTV installation', 1.5),
  ('Fire Alarm', 'Panel showing fault', 'P2', 'Fire alarm panel', 2.0),
  ('Fire Alarm', 'False alarm / hooter not stopping', 'P1', 'Fire alarm panel', 2.0),
  ('Fire Alarm', 'Detector not working', 'P2', 'Fire detector wiring', 1.5),
  ('Network', 'No internet / site down', 'P2', 'Switch / router / firewall', 2.0),
  ('Network', 'Slow network', 'P3', 'Switch / router / firewall', 2.0),
  ('Network', 'Cable / fibre damaged', 'P3', 'Fibre splicing', 3.0),
  ('Access Control', 'Door not opening / closing', 'P2', 'Access control & biometrics', 1.5),
  ('Access Control', 'Biometric not reading', 'P3', 'Access control & biometrics', 1.0),
  ('PA', 'No sound', 'P3', 'PA system', 1.5),
  ('AV', 'Display / projector not working', 'P3', 'AV / video conferencing', 1.5),
  ('AV', 'Video conference not connecting', 'P2', 'AV / video conferencing', 1.0),
  ('Server/IT', 'Server down', 'P1', 'Server & storage', 3.0)
) AS v(parent, name, priority, skill, hours)
JOIN "ticket_categories" p ON p.parent_id IS NULL AND p."category_name" = v.parent AND p.deleted_at IS NULL
WHERE NOT EXISTS (SELECT 1 FROM "ticket_categories" c WHERE c.parent_id = p.id AND lower(c."category_name") = lower(v.name) AND c.deleted_at IS NULL);
