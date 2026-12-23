CREATE TABLE "feedback_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"request_id" integer NOT NULL,
	"event" varchar(30) NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feedback_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"feedback_no" varchar(20) NOT NULL,
	"ticket_id" integer NOT NULL,
	"customer_id" integer NOT NULL,
	"contact_id" integer,
	"contact_name" varchar(140) DEFAULT '' NOT NULL,
	"contact_mobile" varchar(20) DEFAULT '' NOT NULL,
	"engineer_id" integer,
	"call_id" integer,
	"report_id" integer,
	"completed_at" timestamp with time zone,
	"token_hash" varchar(64) NOT NULL,
	"token_enc" text,
	"status" varchar(20) DEFAULT 'Link Generated' NOT NULL,
	"expires_at" timestamp with time zone,
	"opened_at" timestamp with time zone,
	"whatsapp_opened_at" timestamp with time zone,
	"whatsapp_to" varchar(20) DEFAULT '' NOT NULL,
	"sent_at" timestamp with time zone,
	"overall_rating" integer,
	"behaviour" varchar(12),
	"resolution" varchar(10),
	"comment" text DEFAULT '' NOT NULL,
	"submitted_at" timestamp with time zone,
	"source" varchar(20),
	"revoked_at" timestamp with time zone,
	"revoked_by" integer,
	"revoked_reason" text DEFAULT '' NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_requests_feedback_no_unique" UNIQUE("feedback_no"),
	CONSTRAINT "feedback_requests_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "feedback_requests_status_check" CHECK ("feedback_requests"."status" in ('Link Generated', 'WhatsApp Opened', 'Sent', 'Received', 'Revoked')),
	CONSTRAINT "feedback_requests_rating_check" CHECK ("feedback_requests"."overall_rating" is null or "feedback_requests"."overall_rating" between 1 and 5),
	CONSTRAINT "feedback_requests_behaviour_check" CHECK ("feedback_requests"."behaviour" is null or "feedback_requests"."behaviour" in ('Excellent', 'Good', 'Average', 'Poor')),
	CONSTRAINT "feedback_requests_resolution_check" CHECK ("feedback_requests"."resolution" is null or "feedback_requests"."resolution" in ('Yes', 'Partial', 'No'))
);
--> statement-breakpoint
ALTER TABLE "feedback_events" ADD CONSTRAINT "feedback_events_request_id_feedback_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."feedback_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_events" ADD CONSTRAINT "feedback_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_requests" ADD CONSTRAINT "feedback_requests_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_requests" ADD CONSTRAINT "feedback_requests_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_requests" ADD CONSTRAINT "feedback_requests_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_requests" ADD CONSTRAINT "feedback_requests_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_requests" ADD CONSTRAINT "feedback_requests_call_id_service_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."service_calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_requests" ADD CONSTRAINT "feedback_requests_report_id_service_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."service_reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_requests" ADD CONSTRAINT "feedback_requests_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_requests" ADD CONSTRAINT "feedback_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feedback_events_request_idx" ON "feedback_events" USING btree ("request_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_requests_one_active" ON "feedback_requests" USING btree ("ticket_id") WHERE "feedback_requests"."status" <> 'Revoked' and "feedback_requests"."submitted_at" is null;--> statement-breakpoint
CREATE INDEX "feedback_requests_ticket_idx" ON "feedback_requests" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "feedback_requests_customer_idx" ON "feedback_requests" USING btree ("customer_id","submitted_at");--> statement-breakpoint
CREATE INDEX "feedback_requests_engineer_idx" ON "feedback_requests" USING btree ("engineer_id","submitted_at");--> statement-breakpoint
INSERT INTO "app_settings" ("key", "value") VALUES
  ('feedback_google_review_url', 'https://g.page/r/CUKAqZJ1L3Z0EBM/review'),
  ('feedback_link_days', '30'),
  ('feedback_auto_generate', 'true')
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
INSERT INTO "doc_permissions" ("role_id", "doctype", "actions", "only_if_owner", "permlevel")
SELECT r.id, 'Customer Feedback', v.actions::text[], false, 0
FROM (VALUES
  ('Manager', '{read,generate,send,resend,export,settings}'),
  ('Service Coordinator', '{read,generate,send,resend,export}'),
  ('Support Agent', '{read,generate,send}'),
  ('Director', '{read,export}'),
  ('Read Only', '{read}')
) AS v(role, actions)
JOIN "roles" r ON r.name = v.role
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "permission_defaults" ("role_name", "doctype", "permlevel", "actions", "only_if_owner")
VALUES
  ('Manager', 'Customer Feedback', 0, '{read,generate,send,resend,export,settings}', false),
  ('Service Coordinator', 'Customer Feedback', 0, '{read,generate,send,resend,export}', false),
  ('Support Agent', 'Customer Feedback', 0, '{read,generate,send}', false),
  ('Director', 'Customer Feedback', 0, '{read,export}', false),
  ('Read Only', 'Customer Feedback', 0, '{read}', false)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Links already sent from the old form keep working: their token moves here as a hash.
-- (The plain token is not kept, so staff copy a new link for these; the customer's old link still opens the form.)
INSERT INTO "feedback_requests" ("feedback_no", "ticket_id", "customer_id", "contact_id", "contact_name", "contact_mobile", "engineer_id", "completed_at",
  "token_hash", "status", "overall_rating", "comment", "submitted_at", "source", "created_at", "updated_at")
SELECT 'FB-OLD-' || lpad(t.id::text, 6, '0'), t.id, t.customer_id, t.contact_id, coalesce(c.contact_name, ''), coalesce(nullif(t.caller_mobile, ''), c.mobile, ''),
  (SELECT ce.engineer_id FROM call_engineers ce JOIN service_calls sc ON sc.id = ce.call_id
     WHERE sc.ticket_id = t.id AND sc.status <> 'Cancelled' AND sc.deleted_at IS NULL ORDER BY ce.is_lead DESC, sc.completed_at DESC NULLS LAST LIMIT 1),
  t.resolved_at,
  encode(sha256(convert_to(t.feedback_token, 'UTF8')), 'hex'),
  CASE WHEN t.feedback_at IS NOT NULL THEN 'Received' ELSE 'Link Generated' END,
  CASE WHEN t.feedback_at IS NOT NULL THEN t.feedback_rating END,
  CASE WHEN t.feedback_at IS NOT NULL THEN t.feedback_comment ELSE '' END,
  t.feedback_at,
  CASE WHEN t.feedback_at IS NOT NULL THEN coalesce(t.feedback_source, 'Customer link') END,
  coalesce(t.resolved_at, t.created_at), now()
FROM "tickets" t LEFT JOIN "contacts" c ON c.id = t.contact_id
WHERE t.feedback_token IS NOT NULL AND t.deleted_at IS NULL;
