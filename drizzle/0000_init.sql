CREATE TABLE "contacts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"contact_name" varchar(140) NOT NULL,
	"customer_id" bigint NOT NULL,
	"site_id" bigint,
	"designation" varchar(140) DEFAULT '' NOT NULL,
	"mobile" varchar(20) DEFAULT '' NOT NULL,
	"whatsapp" varchar(20) DEFAULT '' NOT NULL,
	"email" varchar(140) DEFAULT '' NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"erpnext_id" varchar(255),
	"last_synced_at" timestamp with time zone,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"customer_name" varchar(255) NOT NULL,
	"erpnext_id" varchar(255) NOT NULL,
	"customer_group" varchar(140) DEFAULT '' NOT NULL,
	"gstin" varchar(15) DEFAULT '' NOT NULL,
	"billing_address" text DEFAULT '' NOT NULL,
	"status" varchar(20) DEFAULT 'Active' NOT NULL,
	"last_synced_at" timestamp with time zone,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "customers_erpnext_id_unique" UNIQUE("erpnext_id"),
	CONSTRAINT "customers_status_check" CHECK ("customers"."status" in ('Active', 'Blocked'))
);
--> statement-breakpoint
CREATE TABLE "sync_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"source" varchar(30) DEFAULT 'erpnext' NOT NULL,
	"entity" varchar(30) NOT NULL,
	"mode" varchar(15) NOT NULL,
	"status" varchar(15) DEFAULT 'running' NOT NULL,
	"created_count" integer DEFAULT 0 NOT NULL,
	"updated_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"username" varchar(80) NOT NULL,
	"full_name" varchar(140) DEFAULT '' NOT NULL,
	"password_hash" text NOT NULL,
	"is_admin" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_unique" UNIQUE("username")
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contacts_customer_idx" ON "contacts" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "contacts_mobile_idx" ON "contacts" USING btree ("mobile");--> statement-breakpoint
CREATE INDEX "contacts_site_idx" ON "contacts" USING btree ("site_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_erpnext_id_per_customer" ON "contacts" USING btree ("erpnext_id","customer_id") WHERE "contacts"."erpnext_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_one_primary_per_customer" ON "contacts" USING btree ("customer_id") WHERE "contacts"."is_primary" and "contacts"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "customers_name_idx" ON "customers" USING btree ("customer_name");--> statement-breakpoint
CREATE INDEX "customers_status_idx" ON "customers" USING btree ("status");--> statement-breakpoint
CREATE INDEX "customers_deleted_at_idx" ON "customers" USING btree ("deleted_at");--> statement-breakpoint
CREATE INDEX "sync_logs_lookup_idx" ON "sync_logs" USING btree ("source","entity","status");