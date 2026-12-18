CREATE TABLE "erp_serial_syncs" (
	"customer_id" bigint PRIMARY KEY NOT NULL,
	"synced_at" timestamp with time zone,
	"serials" integer DEFAULT 0 NOT NULL,
	"error" text DEFAULT '' NOT NULL,
	"by_user" integer
);
--> statement-breakpoint
CREATE TABLE "erp_serials" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"serial_no" varchar(140) NOT NULL,
	"exists_in_erpnext" boolean DEFAULT true NOT NULL,
	"item_code" varchar(140) DEFAULT '' NOT NULL,
	"item_name" varchar(200) DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"item_group" varchar(140) DEFAULT '' NOT NULL,
	"brand" varchar(140) DEFAULT '' NOT NULL,
	"erp_status" varchar(40) DEFAULT '' NOT NULL,
	"warehouse" varchar(140) DEFAULT '' NOT NULL,
	"company" varchar(140) DEFAULT '' NOT NULL,
	"erp_customer" varchar(255),
	"customer_id" bigint,
	"ownership" varchar(30) DEFAULT 'Unknown' NOT NULL,
	"sales_order" varchar(140),
	"sales_order_date" date,
	"sales_order_status" varchar(40) DEFAULT '' NOT NULL,
	"sales_order_qty" numeric(14, 3),
	"salesperson" varchar(200) DEFAULT '' NOT NULL,
	"delivery_note" varchar(140),
	"delivery_date" date,
	"sales_invoice" varchar(140),
	"invoice_date" date,
	"warranty_period_days" integer,
	"warranty_start" date,
	"warranty_expiry" date,
	"warranty_source" varchar(120) DEFAULT '' NOT NULL,
	"amc_expiry" date,
	"trace_status" varchar(40) DEFAULT 'Original Sales Order Not Found' NOT NULL,
	"issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "serial_no" varchar(140) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "serial_info" jsonb;--> statement-breakpoint
ALTER TABLE "erp_serial_syncs" ADD CONSTRAINT "erp_serial_syncs_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "erp_serials" ADD CONSTRAINT "erp_serials_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "erp_serials_serial_unique" ON "erp_serials" USING btree (lower("serial_no"));--> statement-breakpoint
CREATE INDEX "erp_serials_customer_idx" ON "erp_serials" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "erp_serials_erp_customer_idx" ON "erp_serials" USING btree ("erp_customer");--> statement-breakpoint
CREATE INDEX "erp_serials_item_idx" ON "erp_serials" USING btree ("item_code");--> statement-breakpoint
CREATE INDEX "erp_serials_so_idx" ON "erp_serials" USING btree ("sales_order");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tickets_serial_no_idx" ON "tickets" (lower("serial_no")) WHERE "serial_no" <> '';--> statement-breakpoint
-- Serial Number & Warranty Verification permissions (Role Permissions Manager)
INSERT INTO "doc_permissions" ("role_id", "doctype", "permlevel", "actions")
SELECT r.id, 'Serial Number', d.lvl, d.actions FROM "roles" r JOIN (VALUES
  ('manager', 0, ARRAY['read','sync','print','export']), ('manager', 1, ARRAY['read']),
  ('service coordinator', 0, ARRAY['read','sync','print','export']), ('service coordinator', 1, ARRAY['read']),
  ('support agent', 0, ARRAY['read','sync','print']), ('support agent', 1, ARRAY['read']),
  ('director', 0, ARRAY['read','print','export']), ('director', 1, ARRAY['read']),
  ('accounts team', 0, ARRAY['read','export']), ('accounts team', 1, ARRAY['read']),
  ('engineer', 0, ARRAY['read']),
  ('read only', 0, ARRAY['read'])
) AS d(role, lvl, actions) ON lower(r.name) = d.role
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "permission_levels" ("doctype", "level", "name", "description") VALUES ('Serial Number', 1, 'Sales details', 'Sales Order, salesperson, quantity and Sales Invoice behind the serial number') ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "permission_level_fields" ("doctype", "field_name", "permlevel") VALUES ('Serial Number', 'salesDetails', 1), ('Serial Number', 'salesperson', 1) ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "permission_defaults" ("role_name", "doctype", "permlevel", "actions", "only_if_owner")
SELECT r.name, p.doctype, p.permlevel, p.actions, p.only_if_owner FROM "doc_permissions" p JOIN "roles" r ON r.id = p.role_id WHERE p.doctype = 'Serial Number' ON CONFLICT DO NOTHING;
