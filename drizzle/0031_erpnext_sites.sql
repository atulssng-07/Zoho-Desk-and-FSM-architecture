ALTER TABLE "sites" ADD COLUMN "erpnext_address_id" varchar(255);--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "address_type" varchar(40) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "last_synced_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "sites_erpnext_address_per_customer" ON "sites" USING btree ("customer_id","erpnext_address_id") WHERE "sites"."erpnext_address_id" is not null;