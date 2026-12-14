CREATE TABLE "communications" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"channel" varchar(20) NOT NULL,
	"customer_id" bigint NOT NULL,
	"contact_id" bigint,
	"ticket_id" bigint,
	"from_address" varchar(200) DEFAULT '' NOT NULL,
	"to_address" text NOT NULL,
	"cc" text[] DEFAULT '{}'::text[] NOT NULL,
	"bcc" text[] DEFAULT '{}'::text[] NOT NULL,
	"subject" varchar(300) DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"files" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" varchar(20) DEFAULT 'Sent' NOT NULL,
	"error" text DEFAULT '' NOT NULL,
	"message_id" varchar(300) DEFAULT '' NOT NULL,
	"user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "communications_channel_check" CHECK ("communications"."channel" in ('Email', 'WhatsApp', 'Call')),
	CONSTRAINT "communications_status_check" CHECK ("communications"."status" in ('Sent', 'Failed', 'Opened'))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_signature" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "communications_customer_idx" ON "communications" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "communications_ticket_idx" ON "communications" USING btree ("ticket_id");--> statement-breakpoint
-- WhatsApp / Email / Call icons: who may use them (change in Role Permissions)
INSERT INTO "doc_permissions" ("role_id", "doctype", "actions", "only_if_owner")
SELECT r.id, v.doctype, v.actions, v.own FROM (VALUES
  ('Manager', 'Communication', ARRAY['read','whatsapp','email','call']::text[], false),
  ('Service Coordinator', 'Communication', ARRAY['read','whatsapp','email','call']::text[], false),
  ('Support Agent', 'Communication', ARRAY['read','whatsapp','email','call']::text[], false),
  ('Accounts Team', 'Communication', ARRAY['read','email','call']::text[], false),
  ('Director', 'Communication', ARRAY['read']::text[], false),
  ('Engineer', 'Communication', ARRAY['call']::text[], false)
) AS v(role, doctype, actions, own)
JOIN "roles" r ON r."name" = v.role
ON CONFLICT ("role_id", "doctype") DO NOTHING;
