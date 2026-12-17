CREATE TABLE "service_report_approvals" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"report_id" bigint NOT NULL,
	"action" varchar(20) NOT NULL,
	"action_by" integer,
	"remarks" text DEFAULT '' NOT NULL,
	"action_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_report_materials" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"report_id" bigint NOT NULL,
	"item_code" varchar(140) DEFAULT '' NOT NULL,
	"item_name" varchar(200) NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"qty" numeric(12, 3) NOT NULL,
	"uom" varchar(20) DEFAULT 'Nos' NOT NULL,
	"serial_no" varchar(140) DEFAULT '' NOT NULL,
	"remarks" text DEFAULT '' NOT NULL,
	"est_cost" numeric(12, 2),
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "service_report_materials_qty_check" CHECK ("service_report_materials"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "service_report_photos" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"report_id" bigint NOT NULL,
	"category" varchar(20) NOT NULL,
	"file_path" varchar(300) NOT NULL,
	"mime_type" varchar(40) NOT NULL,
	"size_bytes" integer NOT NULL,
	"width" integer,
	"height" integer,
	"caption" varchar(300) DEFAULT '' NOT NULL,
	"uploaded_by" integer,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_report_photos_category_check" CHECK ("service_report_photos"."category" in ('Before', 'During', 'After', 'Equipment', 'Additional'))
);
--> statement-breakpoint
CREATE TABLE "service_report_revisions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"report_id" bigint NOT NULL,
	"revision_no" integer NOT NULL,
	"previous_data" jsonb,
	"updated_data" jsonb NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"revised_by" integer,
	"revised_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_report_signatures" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"report_id" bigint NOT NULL,
	"signer_type" varchar(10) NOT NULL,
	"signer_name" varchar(140) NOT NULL,
	"designation" varchar(100) DEFAULT '' NOT NULL,
	"file_path" varchar(300) NOT NULL,
	"signed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"device" varchar(300) DEFAULT '' NOT NULL,
	"user_id" integer,
	CONSTRAINT "service_report_signatures_type_check" CHECK ("service_report_signatures"."signer_type" in ('Customer', 'Engineer'))
);
--> statement-breakpoint
CREATE TABLE "service_reports" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"report_no" varchar(30) NOT NULL,
	"call_id" bigint NOT NULL,
	"ticket_id" bigint,
	"customer_id" bigint NOT NULL,
	"site_id" bigint NOT NULL,
	"engineer_id" bigint,
	"status" varchar(20) DEFAULT 'Draft' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"alt_contact_name" varchar(140) DEFAULT '' NOT NULL,
	"alt_contact_mobile" varchar(20) DEFAULT '' NOT NULL,
	"alt_contact_designation" varchar(100) DEFAULT '' NOT NULL,
	"technical_notes" text DEFAULT '' NOT NULL,
	"problem_observed" text DEFAULT '' NOT NULL,
	"initial_inspection" text DEFAULT '' NOT NULL,
	"diagnosis" text DEFAULT '' NOT NULL,
	"work_performed" text DEFAULT '' NOT NULL,
	"rectification" text DEFAULT '' NOT NULL,
	"testing" text DEFAULT '' NOT NULL,
	"equipment_status" varchar(40) DEFAULT '' NOT NULL,
	"status_reason" text DEFAULT '' NOT NULL,
	"pending_issues" text DEFAULT '' NOT NULL,
	"recommendations" text DEFAULT '' NOT NULL,
	"follow_up_required" boolean DEFAULT false NOT NULL,
	"follow_up_note" text DEFAULT '' NOT NULL,
	"remarks" text DEFAULT '' NOT NULL,
	"photo_exception" text DEFAULT '' NOT NULL,
	"arrival_at" timestamp with time zone,
	"work_start_at" timestamp with time zone,
	"work_end_at" timestamp with time zone,
	"checkout_at" timestamp with time zone,
	"labour_hours" numeric(6, 2),
	"travel_minutes" integer,
	"technicians" integer DEFAULT 1 NOT NULL,
	"additional_work_note" text DEFAULT '' NOT NULL,
	"rating" integer,
	"feedback" text DEFAULT '' NOT NULL,
	"customer_remarks" text DEFAULT '' NOT NULL,
	"issue_resolved" boolean,
	"equipment_working" boolean,
	"another_visit" boolean,
	"would_recommend" boolean,
	"feedback_name" varchar(140) DEFAULT '' NOT NULL,
	"feedback_designation" varchar(100) DEFAULT '' NOT NULL,
	"feedback_at" timestamp with time zone,
	"customer_not_available" boolean DEFAULT false NOT NULL,
	"not_available_reason" text DEFAULT '' NOT NULL,
	"ack_confirmed" boolean DEFAULT false NOT NULL,
	"ack_at" timestamp with time zone,
	"ack_device" varchar(300) DEFAULT '' NOT NULL,
	"signature_refused" boolean DEFAULT false NOT NULL,
	"refusal_reason" text DEFAULT '' NOT NULL,
	"submit_token" varchar(64),
	"submitted_at" timestamp with time zone,
	"submitted_by" integer,
	"verified_at" timestamp with time zone,
	"verified_by" integer,
	"review_remarks" text DEFAULT '' NOT NULL,
	"pdf_attachment_id" bigint,
	"pdf_error" text DEFAULT '' NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "service_reports_report_no_unique" UNIQUE("report_no"),
	CONSTRAINT "service_reports_status_check" CHECK ("service_reports"."status" in ('Draft', 'Submitted', 'Verified', 'Rejected')),
	CONSTRAINT "service_reports_rating_check" CHECK ("service_reports"."rating" is null or "service_reports"."rating" between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "service_report_approvals" ADD CONSTRAINT "service_report_approvals_report_id_service_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."service_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_report_approvals" ADD CONSTRAINT "service_report_approvals_action_by_users_id_fk" FOREIGN KEY ("action_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_report_materials" ADD CONSTRAINT "service_report_materials_report_id_service_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."service_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_report_photos" ADD CONSTRAINT "service_report_photos_report_id_service_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."service_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_report_photos" ADD CONSTRAINT "service_report_photos_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_report_revisions" ADD CONSTRAINT "service_report_revisions_report_id_service_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."service_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_report_revisions" ADD CONSTRAINT "service_report_revisions_revised_by_users_id_fk" FOREIGN KEY ("revised_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_report_signatures" ADD CONSTRAINT "service_report_signatures_report_id_service_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."service_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_report_signatures" ADD CONSTRAINT "service_report_signatures_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reports" ADD CONSTRAINT "service_reports_call_id_service_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."service_calls"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reports" ADD CONSTRAINT "service_reports_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reports" ADD CONSTRAINT "service_reports_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reports" ADD CONSTRAINT "service_reports_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reports" ADD CONSTRAINT "service_reports_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reports" ADD CONSTRAINT "service_reports_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reports" ADD CONSTRAINT "service_reports_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reports" ADD CONSTRAINT "service_reports_pdf_attachment_id_attachments_id_fk" FOREIGN KEY ("pdf_attachment_id") REFERENCES "public"."attachments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reports" ADD CONSTRAINT "service_reports_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reports" ADD CONSTRAINT "service_reports_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_report_approvals_report_idx" ON "service_report_approvals" USING btree ("report_id","action_at");--> statement-breakpoint
CREATE INDEX "service_report_materials_report_idx" ON "service_report_materials" USING btree ("report_id");--> statement-breakpoint
CREATE INDEX "service_report_photos_report_idx" ON "service_report_photos" USING btree ("report_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_report_revisions_unique" ON "service_report_revisions" USING btree ("report_id","revision_no");--> statement-breakpoint
CREATE UNIQUE INDEX "service_report_signatures_unique" ON "service_report_signatures" USING btree ("report_id","signer_type");--> statement-breakpoint
CREATE UNIQUE INDEX "service_reports_call_unique" ON "service_reports" USING btree ("call_id");--> statement-breakpoint
CREATE INDEX "service_reports_ticket_idx" ON "service_reports" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "service_reports_status_idx" ON "service_reports" USING btree ("status","submitted_at");--> statement-breakpoint
CREATE INDEX "service_reports_engineer_idx" ON "service_reports" USING btree ("engineer_id");--> statement-breakpoint
-- Service Report: who may do what (change in Role Permissions)
INSERT INTO "doc_permissions" ("role_id", "doctype", "actions", "only_if_owner")
SELECT r.id, v.doctype, v.actions, v.own FROM (VALUES
  ('Manager', 'Service Report', ARRAY['read','write','approve']::text[], false),
  ('Service Coordinator', 'Service Report', ARRAY['read','write','approve']::text[], false),
  ('Director', 'Service Report', ARRAY['read']::text[], false),
  ('Accounts Team', 'Service Report', ARRAY['read']::text[], false),
  ('Engineer', 'Service Report', ARRAY['read','write','submit']::text[], true)
) AS v(role, doctype, actions, own)
JOIN "roles" r ON r."name" = v.role
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "app_settings" ("key", "value") VALUES
  ('sr_photos_chargeable', 'true'),
  ('sr_photos_resolved', 'true')
ON CONFLICT ("key") DO NOTHING;
