CREATE TABLE "app_settings" (
	"key" varchar(60) PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "call_activities" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"call_id" bigint NOT NULL,
	"activity_type" varchar(20) NOT NULL,
	"message" text NOT NULL,
	"user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "call_engineers" (
	"call_id" bigint NOT NULL,
	"engineer_id" bigint NOT NULL,
	"is_lead" boolean DEFAULT false NOT NULL,
	CONSTRAINT "call_engineers_call_id_engineer_id_pk" PRIMARY KEY("call_id","engineer_id")
);
--> statement-breakpoint
CREATE TABLE "charge_rates" (
	"id" serial PRIMARY KEY NOT NULL,
	"line_type" varchar(20) NOT NULL,
	"name" varchar(100) NOT NULL,
	"unit" varchar(20) DEFAULT 'per visit' NOT NULL,
	"rate" numeric(12, 2) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "charge_rates_type_check" CHECK ("charge_rates"."line_type" in ('Visit charge', 'Special service', 'Labour', 'Travel', 'Transportation', 'Material', 'Additional visit', 'Discount')),
	CONSTRAINT "charge_rates_rate_check" CHECK ("charge_rates"."rate" >= 0)
);
--> statement-breakpoint
CREATE TABLE "service_calls" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"call_no" varchar(20) NOT NULL,
	"ticket_id" bigint,
	"parent_call_id" bigint,
	"call_type" varchar(30) NOT NULL,
	"customer_id" bigint NOT NULL,
	"site_id" bigint NOT NULL,
	"contact_id" bigint,
	"category_id" bigint NOT NULL,
	"subject" varchar(120) NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"priority" varchar(2) NOT NULL,
	"coverage" varchar(20) NOT NULL,
	"amc_id" bigint,
	"status" varchar(30) DEFAULT 'Pending Assignment' NOT NULL,
	"scheduled_date" date,
	"slot_start" varchar(5),
	"slot_end" varchar(5),
	"est_hours" numeric(5, 2),
	"material_status" varchar(20) DEFAULT 'Not required' NOT NULL,
	"material_notes" text DEFAULT '' NOT NULL,
	"coordinator_id" integer,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"work_done" text DEFAULT '' NOT NULL,
	"cancel_reason" text DEFAULT '' NOT NULL,
	"charge_type" varchar(20) NOT NULL,
	"tax_rate" numeric(5, 2) DEFAULT 18 NOT NULL,
	"estimated_total" numeric(12, 2) DEFAULT 0 NOT NULL,
	"approval_status" varchar(20) DEFAULT 'Not needed' NOT NULL,
	"approved_amount" numeric(12, 2),
	"approved_by_name" varchar(140) DEFAULT '' NOT NULL,
	"approval_method" varchar(20) DEFAULT '' NOT NULL,
	"approved_at" timestamp with time zone,
	"approval_note" text DEFAULT '' NOT NULL,
	"actual_charge" numeric(12, 2),
	"invoice_status" varchar(20) DEFAULT 'Not invoiced' NOT NULL,
	"invoice_ref" varchar(140) DEFAULT '' NOT NULL,
	"payment_status" varchar(20) DEFAULT 'Unpaid' NOT NULL,
	"erpnext_visit_ref" varchar(140) DEFAULT '' NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "service_calls_call_no_unique" UNIQUE("call_no"),
	CONSTRAINT "service_calls_type_check" CHECK ("service_calls"."call_type" in ('Complaint', 'AMC Visit', 'Warranty', 'Installation', 'Inspection', 'Preventive Maintenance')),
	CONSTRAINT "service_calls_status_check" CHECK ("service_calls"."status" in ('Pending Assignment', 'Scheduled', 'In Progress', 'Awaiting Material', 'Awaiting Approval', 'Completed', 'Cancelled')),
	CONSTRAINT "service_calls_material_check" CHECK ("service_calls"."material_status" in ('Not required', 'Required', 'Pending', 'Available')),
	CONSTRAINT "service_calls_approval_check" CHECK ("service_calls"."approval_status" in ('Not needed', 'Pending', 'Approved', 'Rejected')),
	CONSTRAINT "service_calls_invoice_check" CHECK ("service_calls"."invoice_status" in ('Not invoiced', 'Invoiced', 'Not billable')),
	CONSTRAINT "service_calls_payment_check" CHECK ("service_calls"."payment_status" in ('Unpaid', 'Part paid', 'Paid', 'Not applicable')),
	CONSTRAINT "service_calls_coverage_check" CHECK ("service_calls"."coverage" in ('Warranty', 'AMC', 'Chargeable')),
	CONSTRAINT "service_calls_charge_type_check" CHECK ("service_calls"."charge_type" in ('Free (AMC)', 'Free (Warranty)', 'Visit charge', 'Quoted')),
	CONSTRAINT "service_calls_priority_check" CHECK ("service_calls"."priority" in ('P1', 'P2', 'P3', 'P4')),
	CONSTRAINT "service_calls_slot_check" CHECK (("service_calls"."slot_start" is null and "service_calls"."slot_end" is null) or ("service_calls"."slot_start" is not null and "service_calls"."slot_end" is not null and "service_calls"."slot_end" > "service_calls"."slot_start")),
	CONSTRAINT "service_calls_tax_check" CHECK ("service_calls"."tax_rate" between 0 and 50),
	CONSTRAINT "service_calls_scheduled_check" CHECK ("service_calls"."status" in ('Pending Assignment', 'Cancelled') or "service_calls"."scheduled_date" is not null)
);
--> statement-breakpoint
CREATE TABLE "service_charge_lines" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"call_id" bigint NOT NULL,
	"line_type" varchar(20) NOT NULL,
	"description" varchar(200) DEFAULT '' NOT NULL,
	"qty" numeric(10, 2) DEFAULT 1 NOT NULL,
	"rate" numeric(12, 2) NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "service_charge_lines_type_check" CHECK ("service_charge_lines"."line_type" in ('Visit charge', 'Special service', 'Labour', 'Travel', 'Transportation', 'Material', 'Additional visit', 'Discount')),
	CONSTRAINT "service_charge_lines_values_check" CHECK ("service_charge_lines"."qty" > 0 and "service_charge_lines"."rate" >= 0 and "service_charge_lines"."amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_module_check";--> statement-breakpoint
ALTER TABLE "call_activities" ADD CONSTRAINT "call_activities_call_id_service_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."service_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_activities" ADD CONSTRAINT "call_activities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_engineers" ADD CONSTRAINT "call_engineers_call_id_service_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."service_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_engineers" ADD CONSTRAINT "call_engineers_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_calls" ADD CONSTRAINT "service_calls_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_calls" ADD CONSTRAINT "service_calls_parent_call_id_service_calls_id_fk" FOREIGN KEY ("parent_call_id") REFERENCES "public"."service_calls"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_calls" ADD CONSTRAINT "service_calls_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_calls" ADD CONSTRAINT "service_calls_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_calls" ADD CONSTRAINT "service_calls_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_calls" ADD CONSTRAINT "service_calls_category_id_ticket_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."ticket_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_calls" ADD CONSTRAINT "service_calls_amc_id_amc_contracts_id_fk" FOREIGN KEY ("amc_id") REFERENCES "public"."amc_contracts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_calls" ADD CONSTRAINT "service_calls_coordinator_id_users_id_fk" FOREIGN KEY ("coordinator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_calls" ADD CONSTRAINT "service_calls_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_calls" ADD CONSTRAINT "service_calls_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_charge_lines" ADD CONSTRAINT "service_charge_lines_call_id_service_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."service_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "call_activities_call_idx" ON "call_activities" USING btree ("call_id","created_at");--> statement-breakpoint
CREATE INDEX "call_engineers_engineer_idx" ON "call_engineers" USING btree ("engineer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "call_engineers_one_lead" ON "call_engineers" USING btree ("call_id") WHERE "call_engineers"."is_lead";--> statement-breakpoint
CREATE UNIQUE INDEX "charge_rates_name_unique" ON "charge_rates" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "service_calls_ticket_idx" ON "service_calls" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "service_calls_customer_idx" ON "service_calls" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "service_calls_site_idx" ON "service_calls" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "service_calls_date_idx" ON "service_calls" USING btree ("scheduled_date");--> statement-breakpoint
CREATE INDEX "service_calls_status_idx" ON "service_calls" USING btree ("status");--> statement-breakpoint
CREATE INDEX "service_charge_lines_call_idx" ON "service_charge_lines" USING btree ("call_id");--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_module_check" CHECK ("attachments"."ref_module" in ('Ticket', 'Asset', 'AMC', 'Site', 'Call'));--> statement-breakpoint
-- Default GST rate for new service calls (change it on the Rate Card screen)
INSERT INTO "app_settings" ("key", "value") VALUES ('default_tax_rate', '18') ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- New role from the master prompt
INSERT INTO "roles" ("name", "description") VALUES ('Accounts Team', 'Approved service charges, invoice and payment status') ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Starting permissions for the Call Planner (change them in Role Permission Manager)
INSERT INTO "doc_permissions" ("role_id", "doctype", "actions", "only_if_owner")
SELECT r.id, v.doctype, v.actions, v.own FROM (VALUES
  ('Service Coordinator', 'Service Call', ARRAY['read','create','write','assign','overbook','charges','approve','billing','complete','cancel']::text[], false),
  ('Manager', 'Service Call', ARRAY['read','create','write','assign','overbook','charges','approve','billing','complete','cancel']::text[], false),
  ('Support Agent', 'Service Call', ARRAY['read','create','write']::text[], true),
  ('Engineer', 'Service Call', ARRAY['read','write','complete']::text[], true),
  ('Director', 'Service Call', ARRAY['read']::text[], false),
  ('Accounts Team', 'Service Call', ARRAY['read','billing']::text[], false),
  ('Service Coordinator', 'Rate Card', ARRAY['read','write']::text[], false),
  ('Manager', 'Rate Card', ARRAY['read','write']::text[], false),
  ('Support Agent', 'Rate Card', ARRAY['read']::text[], false),
  ('Director', 'Rate Card', ARRAY['read']::text[], false),
  ('Accounts Team', 'Rate Card', ARRAY['read']::text[], false),
  ('Accounts Team', 'Ticket', ARRAY['read']::text[], false),
  ('Accounts Team', 'Customer', ARRAY['read']::text[], false),
  ('Accounts Team', 'Site', ARRAY['read']::text[], false),
  ('Engineer', 'Engineer', ARRAY['read']::text[], false)
) AS v(role, doctype, actions, own)
JOIN "roles" r ON r."name" = v.role
ON CONFLICT ("role_id", "doctype") DO NOTHING;
