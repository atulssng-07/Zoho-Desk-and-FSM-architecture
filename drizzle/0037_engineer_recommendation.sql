CREATE TABLE "assignment_audits" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"call_id" bigint NOT NULL,
	"ticket_id" bigint,
	"engineer_id" bigint NOT NULL,
	"is_lead" boolean DEFAULT false NOT NULL,
	"rank" integer,
	"score" integer,
	"match" varchar(20) DEFAULT '' NOT NULL,
	"availability" varchar(30) DEFAULT '' NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"override_reason" text DEFAULT '' NOT NULL,
	"assigned_by" integer,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_relations" (
	"skill_id" bigint NOT NULL,
	"related_skill_id" bigint NOT NULL,
	CONSTRAINT "skill_relations_skill_id_related_skill_id_pk" PRIMARY KEY("skill_id","related_skill_id"),
	CONSTRAINT "skill_relations_not_self" CHECK ("skill_relations"."skill_id" <> "skill_relations"."related_skill_id")
);
--> statement-breakpoint
ALTER TABLE "engineer_skills" DROP CONSTRAINT "engineer_skills_level_check";--> statement-breakpoint
ALTER TABLE "engineer_skills" ADD COLUMN "years_experience" numeric(4, 1);--> statement-breakpoint
ALTER TABLE "engineer_skills" ADD COLUMN "is_certified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "engineer_skills" ADD COLUMN "is_active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "engineer_skills" ADD COLUMN "remarks" varchar(300) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "assignment_audits" ADD CONSTRAINT "assignment_audits_call_id_service_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."service_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_audits" ADD CONSTRAINT "assignment_audits_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_relations" ADD CONSTRAINT "skill_relations_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_relations" ADD CONSTRAINT "skill_relations_related_skill_id_skills_id_fk" FOREIGN KEY ("related_skill_id") REFERENCES "public"."skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assignment_audits_call_idx" ON "assignment_audits" USING btree ("call_id");--> statement-breakpoint
CREATE INDEX "assignment_audits_engineer_idx" ON "assignment_audits" USING btree ("engineer_id");--> statement-breakpoint
ALTER TABLE "engineer_skills" ADD CONSTRAINT "engineer_skills_years_check" CHECK ("engineer_skills"."years_experience" is null or "engineer_skills"."years_experience" between 0 and 60);--> statement-breakpoint
ALTER TABLE "engineer_skills" ADD CONSTRAINT "engineer_skills_level_check" CHECK ("engineer_skills"."level" between 1 and 4);--> statement-breakpoint
-- Skill levels from 3 steps to 4: Basic -> Beginner, Independent -> Advanced, Expert -> Expert (Intermediate is new)
UPDATE "engineer_skills" SET "level" = CASE "level" WHEN 3 THEN 4 WHEN 2 THEN 3 ELSE "level" END;--> statement-breakpoint
-- Engineer Recommendation Settings
INSERT INTO "app_settings" ("key", "value") VALUES
  ('rec_enabled', 'true'),
  ('rec_w_skill', '40'), ('rec_w_level', '20'), ('rec_w_experience', '10'), ('rec_w_availability', '10'), ('rec_w_workload', '10'), ('rec_w_zone', '10'),
  ('rec_allow_category_only', 'true'),
  ('rec_allow_override', 'true'),
  ('rec_require_reason', 'true'),
  ('rec_min_score', '50')
ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint
-- New right: assign an engineer the recommendation does not qualify (Service Call -> Override skill recommendation)
UPDATE "doc_permissions" SET "actions" = array_append("actions", 'override')
WHERE "doctype" = 'Service Call' AND "permlevel" = 0 AND "role_id" IN (SELECT id FROM roles WHERE lower(name) IN ('manager', 'service coordinator')) AND NOT 'override' = ANY("actions");--> statement-breakpoint
UPDATE "permission_defaults" SET "actions" = array_append("actions", 'override')
WHERE "doctype" = 'Service Call' AND "permlevel" = 0 AND lower("role_name") IN ('manager', 'service coordinator') AND NOT 'override' = ANY("actions");
