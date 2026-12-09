CREATE TABLE "ticket_activities" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"ticket_id" bigint NOT NULL,
	"activity_type" varchar(20) NOT NULL,
	"message" text NOT NULL,
	"is_public" boolean DEFAULT false NOT NULL,
	"user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_activities_type_check" CHECK ("ticket_activities"."activity_type" in ('Note', 'Call', 'WhatsApp', 'Email', 'Status change', 'Assignment', 'System'))
);
--> statement-breakpoint
CREATE TABLE "ticket_assets" (
	"ticket_id" bigint NOT NULL,
	"asset_id" bigint NOT NULL,
	CONSTRAINT "ticket_assets_ticket_id_asset_id_pk" PRIMARY KEY("ticket_id","asset_id")
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"ticket_no" varchar(20) NOT NULL,
	"source" varchar(20) NOT NULL,
	"customer_id" bigint NOT NULL,
	"site_id" bigint NOT NULL,
	"contact_id" bigint NOT NULL,
	"caller_name" varchar(140) DEFAULT '' NOT NULL,
	"caller_mobile" varchar(20) DEFAULT '' NOT NULL,
	"affected_count" integer,
	"category_id" bigint NOT NULL,
	"subcategory_id" bigint NOT NULL,
	"subject" varchar(120) NOT NULL,
	"description" text NOT NULL,
	"amc_id" bigint,
	"coverage" varchar(20) NOT NULL,
	"coverage_overridden" boolean DEFAULT false NOT NULL,
	"priority" varchar(2) NOT NULL,
	"sla_policy_id" bigint NOT NULL,
	"response_due_at" timestamp with time zone NOT NULL,
	"resolution_due_at" timestamp with time zone NOT NULL,
	"first_response_at" timestamp with time zone,
	"sla_status" varchar(20) DEFAULT 'On track' NOT NULL,
	"sla_paused_minutes" integer DEFAULT 0 NOT NULL,
	"hold_started_at" timestamp with time zone,
	"status" varchar(30) DEFAULT 'New' NOT NULL,
	"agent_id" integer,
	"charge_type" varchar(20) NOT NULL,
	"service_charge" numeric(12, 2),
	"visit_needed" boolean DEFAULT false NOT NULL,
	"resolution_type" varchar(30),
	"resolution_notes" text DEFAULT '' NOT NULL,
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"reopen_count" integer DEFAULT 0 NOT NULL,
	"feedback_rating" integer,
	"feedback_comment" text DEFAULT '' NOT NULL,
	"feedback_at" timestamp with time zone,
	"parent_ticket_id" bigint,
	"fsm_wo_id" varchar(60) DEFAULT '' NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "tickets_ticket_no_unique" UNIQUE("ticket_no"),
	CONSTRAINT "tickets_source_check" CHECK ("tickets"."source" in ('Phone', 'WhatsApp', 'Email', 'Walk-in', 'Portal', 'Internal')),
	CONSTRAINT "tickets_status_check" CHECK ("tickets"."status" in ('New', 'Acknowledged', 'In Progress', 'Visit Required', 'On Hold: Customer', 'On Hold: Material', 'Resolved', 'Closed', 'Cancelled')),
	CONSTRAINT "tickets_coverage_check" CHECK ("tickets"."coverage" in ('Warranty', 'AMC', 'Chargeable')),
	CONSTRAINT "tickets_charge_check" CHECK ("tickets"."charge_type" in ('Free (AMC)', 'Free (Warranty)', 'Visit charge', 'Quoted')),
	CONSTRAINT "tickets_priority_check" CHECK ("tickets"."priority" in ('P1', 'P2', 'P3', 'P4')),
	CONSTRAINT "tickets_sla_status_check" CHECK ("tickets"."sla_status" in ('On track', 'At risk', 'Breached', 'Met')),
	CONSTRAINT "tickets_rating_check" CHECK ("tickets"."feedback_rating" is null or "tickets"."feedback_rating" between 1 and 5),
	CONSTRAINT "tickets_affected_check" CHECK ("tickets"."affected_count" is null or "tickets"."affected_count" >= 0),
	CONSTRAINT "tickets_charge_value_check" CHECK ("tickets"."service_charge" is null or "tickets"."service_charge" >= 0),
	CONSTRAINT "tickets_not_own_parent" CHECK ("tickets"."parent_ticket_id" is null or "tickets"."parent_ticket_id" <> "tickets"."id")
);
--> statement-breakpoint
ALTER TABLE "ticket_activities" ADD CONSTRAINT "ticket_activities_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_activities" ADD CONSTRAINT "ticket_activities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_assets" ADD CONSTRAINT "ticket_assets_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_assets" ADD CONSTRAINT "ticket_assets_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_category_id_ticket_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."ticket_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_subcategory_id_ticket_categories_id_fk" FOREIGN KEY ("subcategory_id") REFERENCES "public"."ticket_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_amc_id_amc_contracts_id_fk" FOREIGN KEY ("amc_id") REFERENCES "public"."amc_contracts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_sla_policy_id_sla_policies_id_fk" FOREIGN KEY ("sla_policy_id") REFERENCES "public"."sla_policies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_agent_id_users_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_parent_ticket_id_tickets_id_fk" FOREIGN KEY ("parent_ticket_id") REFERENCES "public"."tickets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_activities_ticket_idx" ON "ticket_activities" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE INDEX "ticket_assets_asset_idx" ON "ticket_assets" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "tickets_customer_idx" ON "tickets" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "tickets_site_idx" ON "tickets" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "tickets_status_idx" ON "tickets" USING btree ("status");--> statement-breakpoint
CREATE INDEX "tickets_agent_idx" ON "tickets" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "tickets_created_idx" ON "tickets" USING btree ("created_at");