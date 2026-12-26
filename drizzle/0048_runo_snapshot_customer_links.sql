CREATE TABLE "runo_snapshot_customer_links" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"runo_user_id" varchar(140) NOT NULL,
	"snapshot_fingerprint" varchar(64) NOT NULL,
	"customer_id" integer NOT NULL,
	"contact_id" integer,
	"reason" text NOT NULL,
	"linked_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runo_snap_cl_unique_record" UNIQUE("user_id","runo_user_id","snapshot_fingerprint"),
	CONSTRAINT "runo_snap_cl_reason_nonempty" CHECK (length(trim("runo_snapshot_customer_links"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "runo_snapshot_customer_link_audit" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"runo_user_id" varchar(140) NOT NULL,
	"snapshot_fingerprint" varchar(64) NOT NULL,
	"action" varchar(16) NOT NULL,
	"prev_customer_id" integer,
	"prev_contact_id" integer,
	"new_customer_id" integer,
	"new_contact_id" integer,
	"reason" text NOT NULL,
	"actor_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runo_snap_cl_audit_action_check" CHECK ("runo_snapshot_customer_link_audit"."action" in ('link', 'update', 'unlink')),
	CONSTRAINT "runo_snap_cl_audit_reason_nonempty" CHECK (length(trim("runo_snapshot_customer_link_audit"."reason")) > 0)
);
--> statement-breakpoint
ALTER TABLE "runo_snapshot_customer_links" ADD CONSTRAINT "runo_snap_cl_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "runo_snapshot_customer_links" ADD CONSTRAINT "runo_snap_cl_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "runo_snapshot_customer_links" ADD CONSTRAINT "runo_snap_cl_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "runo_snapshot_customer_links" ADD CONSTRAINT "runo_snap_cl_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "runo_snapshot_customer_links" ADD CONSTRAINT "runo_snap_cl_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "runo_snapshot_customer_link_audit" ADD CONSTRAINT "runo_snap_cl_audit_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "runo_snapshot_customer_link_audit" ADD CONSTRAINT "runo_snap_cl_audit_actor_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "runo_snap_cl_owner_idx" ON "runo_snapshot_customer_links" USING btree ("user_id","runo_user_id");
--> statement-breakpoint
CREATE INDEX "runo_snap_cl_customer_idx" ON "runo_snapshot_customer_links" USING btree ("customer_id");
--> statement-breakpoint
CREATE INDEX "runo_snap_cl_audit_owner_idx" ON "runo_snapshot_customer_link_audit" USING btree ("user_id","runo_user_id","snapshot_fingerprint");
