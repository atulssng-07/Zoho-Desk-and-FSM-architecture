CREATE TABLE "erp_projects" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(140) NOT NULL,
	"project_name" varchar(255) DEFAULT '' NOT NULL,
	"status" varchar(40) DEFAULT '' NOT NULL,
	"project_type" varchar(140) DEFAULT '' NOT NULL,
	"priority" varchar(40) DEFAULT '' NOT NULL,
	"customer_erpnext_id" varchar(140) DEFAULT '' NOT NULL,
	"customer_id" bigint,
	"company" varchar(140) DEFAULT '' NOT NULL,
	"department" varchar(140) DEFAULT '' NOT NULL,
	"sales_order" varchar(140) DEFAULT '' NOT NULL,
	"expected_start" date,
	"expected_end" date,
	"actual_start" date,
	"actual_end" date,
	"percent_complete" numeric(5, 1),
	"notes" text DEFAULT '' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"erp_modified_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "erp_projects_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "project_id" varchar(140);--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "project_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "project_set_by" integer;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "project_mismatch_reason" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "erp_projects" ADD CONSTRAINT "erp_projects_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "erp_projects_customer_idx" ON "erp_projects" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "erp_projects_status_idx" ON "erp_projects" USING btree ("status");--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_project_id_erp_projects_name_fk" FOREIGN KEY ("project_id") REFERENCES "public"."erp_projects"("name") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "tickets_project_idx" ON "tickets" USING btree ("project_id");--> statement-breakpoint
INSERT INTO "app_settings" ("key", "value") VALUES
  ('project_required', 'false'),
  ('project_allow_mismatch', 'true')
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
INSERT INTO "doc_permissions" ("role_id", "doctype", "actions", "only_if_owner", "permlevel")
SELECT r.id, 'Project', v.actions::text[], false, 0
FROM (VALUES
  ('Manager', '{read,sync,write,report,export}'),
  ('Service Coordinator', '{read,sync,write,report,export}'),
  ('Support Agent', '{read,report}'),
  ('Director', '{read,report,export}'),
  ('Accounts Team', '{read,report}'),
  ('Engineer', '{read}'),
  ('Read Only', '{read,report}')
) AS v(role, actions)
JOIN "roles" r ON r.name = v.role
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "permission_defaults" ("role_name", "doctype", "permlevel", "actions", "only_if_owner")
VALUES
  ('Manager', 'Project', 0, '{read,sync,write,report,export}', false),
  ('Service Coordinator', 'Project', 0, '{read,sync,write,report,export}', false),
  ('Support Agent', 'Project', 0, '{read,report}', false),
  ('Director', 'Project', 0, '{read,report,export}', false),
  ('Accounts Team', 'Project', 0, '{read,report}', false),
  ('Engineer', 'Project', 0, '{read}', false),
  ('Read Only', 'Project', 0, '{read,report}', false)
ON CONFLICT DO NOTHING;
