CREATE TABLE "engineer_skills" (
	"engineer_id" bigint NOT NULL,
	"skill_id" bigint NOT NULL,
	"level" integer NOT NULL,
	CONSTRAINT "engineer_skills_engineer_id_skill_id_pk" PRIMARY KEY("engineer_id","skill_id"),
	CONSTRAINT "engineer_skills_level_check" CHECK ("engineer_skills"."level" between 1 and 3)
);
--> statement-breakpoint
CREATE TABLE "engineers" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"engineer_name" varchar(140) NOT NULL,
	"erpnext_employee_id" varchar(140) NOT NULL,
	"lystloc_employee_id" varchar(60) DEFAULT '' NOT NULL,
	"mobile" varchar(20) NOT NULL,
	"whatsapp" varchar(20) DEFAULT '' NOT NULL,
	"designation" varchar(140) DEFAULT '' NOT NULL,
	"base_zone_id" bigint NOT NULL,
	"can_lead" boolean DEFAULT false NOT NULL,
	"max_jobs_per_day" integer DEFAULT 4 NOT NULL,
	"user_id" integer,
	"status" varchar(20) DEFAULT 'Active' NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "engineers_status_check" CHECK ("engineers"."status" in ('Active', 'On leave', 'Left')),
	CONSTRAINT "engineers_max_jobs_check" CHECK ("engineers"."max_jobs_per_day" between 1 and 20)
);
--> statement-breakpoint
CREATE TABLE "skills" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"name" varchar(80) NOT NULL,
	"category" varchar(40) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "skills_category_check" CHECK ("skills"."category" in ('CCTV', 'Fire Alarm', 'Network', 'Access Control', 'PA', 'AV', 'Server/IT', 'Other'))
);
--> statement-breakpoint
ALTER TABLE "engineer_skills" ADD CONSTRAINT "engineer_skills_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineer_skills" ADD CONSTRAINT "engineer_skills_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineers" ADD CONSTRAINT "engineers_base_zone_id_zones_id_fk" FOREIGN KEY ("base_zone_id") REFERENCES "public"."zones"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineers" ADD CONSTRAINT "engineers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineers" ADD CONSTRAINT "engineers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineers" ADD CONSTRAINT "engineers_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "engineer_skills_skill_idx" ON "engineer_skills" USING btree ("skill_id");--> statement-breakpoint
CREATE INDEX "engineers_zone_idx" ON "engineers" USING btree ("base_zone_id");--> statement-breakpoint
CREATE INDEX "engineers_name_idx" ON "engineers" USING btree ("engineer_name");--> statement-breakpoint
CREATE UNIQUE INDEX "engineers_erpnext_id_unique" ON "engineers" USING btree (lower("erpnext_employee_id")) WHERE "engineers"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "engineers_lystloc_id_unique" ON "engineers" USING btree (lower("lystloc_employee_id")) WHERE "engineers"."lystloc_employee_id" <> '' and "engineers"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "engineers_mobile_unique" ON "engineers" USING btree ("mobile") WHERE "engineers"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "engineers_user_unique" ON "engineers" USING btree ("user_id") WHERE "engineers"."user_id" is not null and "engineers"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "skills_name_unique" ON "skills" USING btree (lower("name")) WHERE "skills"."deleted_at" is null;--> statement-breakpoint
-- Starting skill list (users can add, rename or switch off skills on the Skills screen)
INSERT INTO "skills" ("name", "category")
SELECT v.name, v.category FROM (VALUES
  ('CCTV installation', 'CCTV'), ('NVR / VMS configuration', 'CCTV'),
  ('Fire alarm panel', 'Fire Alarm'), ('Fire detector wiring', 'Fire Alarm'),
  ('Structured cabling', 'Network'), ('Fibre splicing', 'Network'), ('Switch / router / firewall', 'Network'),
  ('Access control & biometrics', 'Access Control'),
  ('PA system', 'PA'),
  ('AV / video conferencing', 'AV'),
  ('Server & storage', 'Server/IT')
) AS v(name, category)
WHERE NOT EXISTS (SELECT 1 FROM "skills" s WHERE lower(s."name") = lower(v.name));
