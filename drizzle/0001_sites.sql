CREATE SEQUENCE "public"."site_code_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "sites" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"site_code" varchar(20) DEFAULT 'SITE-' || lpad(nextval('site_code_seq')::text, 4, '0') NOT NULL,
	"site_name" varchar(140) NOT NULL,
	"customer_id" bigint NOT NULL,
	"address" text NOT NULL,
	"city" varchar(80) NOT NULL,
	"state" varchar(60) NOT NULL,
	"pincode" varchar(6) NOT NULL,
	"zone" varchar(60) NOT NULL,
	"latitude" numeric(9, 6) NOT NULL,
	"longitude" numeric(9, 6) NOT NULL,
	"geofence_m" integer DEFAULT 200 NOT NULL,
	"contact_id" bigint,
	"access_notes" text DEFAULT '' NOT NULL,
	"status" varchar(20) DEFAULT 'Active' NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "sites_site_code_unique" UNIQUE("site_code"),
	CONSTRAINT "sites_status_check" CHECK ("sites"."status" in ('Active', 'Inactive')),
	CONSTRAINT "sites_pincode_check" CHECK ("sites"."pincode" ~ '^[1-9][0-9]{5}$'),
	CONSTRAINT "sites_lat_check" CHECK ("sites"."latitude" between 6 and 38),
	CONSTRAINT "sites_lng_check" CHECK ("sites"."longitude" between 68 and 98),
	CONSTRAINT "sites_geofence_check" CHECK ("sites"."geofence_m" between 50 and 2000)
);
--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sites_customer_idx" ON "sites" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "sites_zone_idx" ON "sites" USING btree ("zone");--> statement-breakpoint
CREATE INDEX "sites_name_idx" ON "sites" USING btree ("site_name");--> statement-breakpoint
CREATE UNIQUE INDEX "sites_name_per_customer" ON "sites" USING btree ("customer_id",lower("site_name")) WHERE "sites"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE restrict ON UPDATE no action;