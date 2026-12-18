CREATE TABLE "permission_audit_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"changed_by" integer,
	"action" varchar(40) NOT NULL,
	"target_type" varchar(30) NOT NULL,
	"target" varchar(200) DEFAULT '' NOT NULL,
	"doctype" varchar(40),
	"previous_values" jsonb,
	"new_values" jsonb,
	"remarks" varchar(500) DEFAULT '' NOT NULL,
	"ip" varchar(60) DEFAULT '' NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "permission_defaults" (
	"id" serial PRIMARY KEY NOT NULL,
	"role_name" varchar(60) NOT NULL,
	"doctype" varchar(40) NOT NULL,
	"permlevel" integer DEFAULT 0 NOT NULL,
	"actions" text[] DEFAULT '{}'::text[] NOT NULL,
	"only_if_owner" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "permission_level_fields" (
	"id" serial PRIMARY KEY NOT NULL,
	"doctype" varchar(40) NOT NULL,
	"field_name" varchar(60) NOT NULL,
	"permlevel" integer NOT NULL,
	CONSTRAINT "permission_level_fields_level_check" CHECK ("permission_level_fields"."permlevel" between 0 and 9)
);
--> statement-breakpoint
CREATE TABLE "permission_levels" (
	"id" serial PRIMARY KEY NOT NULL,
	"doctype" varchar(40) NOT NULL,
	"level" integer NOT NULL,
	"name" varchar(60) NOT NULL,
	"description" varchar(300) DEFAULT '' NOT NULL,
	CONSTRAINT "permission_levels_level_check" CHECK ("permission_levels"."level" between 1 and 9)
);
--> statement-breakpoint
CREATE TABLE "permission_snapshots" (
	"id" serial PRIMARY KEY NOT NULL,
	"reason" varchar(300) DEFAULT '' NOT NULL,
	"data" jsonb NOT NULL,
	"taken_by" integer,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "doc_permissions_role_doctype_unique";--> statement-breakpoint
ALTER TABLE "doc_permissions" ADD COLUMN "permlevel" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "doc_permissions" ADD COLUMN "is_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "doc_permissions" ADD COLUMN "is_custom" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "doc_permissions" ADD COLUMN "created_by" integer;--> statement-breakpoint
ALTER TABLE "doc_permissions" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "permission_audit_logs_at_idx" ON "permission_audit_logs" USING btree ("changed_at");--> statement-breakpoint
CREATE INDEX "permission_audit_logs_doctype_idx" ON "permission_audit_logs" USING btree ("doctype");--> statement-breakpoint
CREATE UNIQUE INDEX "permission_defaults_unique" ON "permission_defaults" USING btree ("role_name","doctype","permlevel");--> statement-breakpoint
CREATE UNIQUE INDEX "permission_level_fields_unique" ON "permission_level_fields" USING btree ("doctype","field_name");--> statement-breakpoint
CREATE UNIQUE INDEX "permission_levels_unique" ON "permission_levels" USING btree ("doctype","level");--> statement-breakpoint
CREATE UNIQUE INDEX "doc_permissions_role_doctype_level_unique" ON "doc_permissions" USING btree ("role_id","doctype","permlevel");--> statement-breakpoint
CREATE INDEX "doc_permissions_doctype_idx" ON "doc_permissions" USING btree ("doctype");--> statement-breakpoint
ALTER TABLE "doc_permissions" ADD CONSTRAINT "doc_permissions_level_check" CHECK ("doc_permissions"."permlevel" between 0 and 9);--> statement-breakpoint
-- New actions keep today's behaviour: whoever could read could also print, export and see dashboards
UPDATE "doc_permissions" SET "actions" = array_append("actions", 'report') WHERE "doctype" IN ('Ticket', 'Service Call', 'AMC Contract', 'Engineer') AND 'read' = ANY("actions") AND NOT 'report' = ANY("actions");--> statement-breakpoint
UPDATE "doc_permissions" SET "actions" = array_append("actions", 'export') WHERE "doctype" IN ('Ticket', 'Engineer Performance') AND 'read' = ANY("actions") AND NOT 'export' = ANY("actions");--> statement-breakpoint
UPDATE "doc_permissions" SET "actions" = array_append("actions", 'print') WHERE "doctype" IN ('Ticket', 'Service Report') AND 'read' = ANY("actions") AND NOT 'print' = ANY("actions");--> statement-breakpoint
-- Read Only User: can look, can't change anything, no commercial figures
INSERT INTO "roles" ("name", "description") VALUES ('Read Only', 'Can view work orders, visits, reports and masters. Cannot create, change or delete anything, and does not see charges.') ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "doc_permissions" ("role_id", "doctype", "actions")
SELECT r.id, d.doctype, d.actions FROM "roles" r CROSS JOIN (VALUES
  ('Ticket', ARRAY['read','report']), ('Service Call', ARRAY['read','report']), ('Service Report', ARRAY['read']), ('Customer', ARRAY['read']), ('Contact', ARRAY['read']),
  ('Site', ARRAY['read']), ('Zone', ARRAY['read']), ('Asset', ARRAY['read']), ('AMC Contract', ARRAY['read','report']), ('Engineer', ARRAY['read','report']),
  ('Skill', ARRAY['read']), ('Ticket Category', ARRAY['read']), ('SLA Policy', ARRAY['read']), ('Holiday', ARRAY['read']), ('Communication', ARRAY['read'])
) AS d(doctype, actions)
WHERE lower(r.name) = 'read only' ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Level 1 "Commercial": charges, approved amounts, billing, contract values
INSERT INTO "permission_levels" ("doctype", "level", "name", "description") VALUES
  ('Ticket', 1, 'Commercial', 'Service charge of the work order'),
  ('Service Call', 1, 'Commercial', 'Estimate, customer approval amount, actual charge, invoice and payment'),
  ('AMC Contract', 1, 'Commercial', 'Contract value');--> statement-breakpoint
INSERT INTO "permission_level_fields" ("doctype", "field_name", "permlevel") VALUES
  ('Ticket', 'serviceCharge', 1),
  ('Service Call', 'estimate', 1), ('Service Call', 'approvalAmount', 1), ('Service Call', 'billing', 1),
  ('AMC Contract', 'contractValue', 1);--> statement-breakpoint
-- Level 1 rules: everyone who reads the document today keeps seeing its figures; editors keep editing them
INSERT INTO "doc_permissions" ("role_id", "doctype", "permlevel", "actions")
SELECT p.role_id, p.doctype, 1,
  CASE WHEN (p.doctype IN ('Ticket', 'AMC Contract') AND p.actions && ARRAY['create','write'])
         OR (p.doctype = 'Service Call' AND p.actions && ARRAY['charges','approve','billing','complete'])
       THEN ARRAY['read','write'] ELSE ARRAY['read'] END
FROM "doc_permissions" p JOIN "roles" r ON r.id = p.role_id
WHERE p.permlevel = 0 AND p.doctype IN ('Ticket', 'Service Call', 'AMC Contract') AND 'read' = ANY(p.actions) AND lower(r.name) <> 'read only'
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- The original setup, for "Restore Original Permissions"
INSERT INTO "permission_defaults" ("role_name", "doctype", "permlevel", "actions", "only_if_owner")
SELECT r.name, p.doctype, p.permlevel, p.actions, p.only_if_owner FROM "doc_permissions" p JOIN "roles" r ON r.id = p.role_id ON CONFLICT DO NOTHING;
