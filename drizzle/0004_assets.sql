CREATE SEQUENCE "public"."asset_code_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "assets" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"asset_code" varchar(20) DEFAULT 'AST-' || lpad(nextval('asset_code_seq')::text, 5, '0') NOT NULL,
	"customer_id" bigint NOT NULL,
	"site_id" bigint NOT NULL,
	"category" varchar(40) NOT NULL,
	"erpnext_item_code" varchar(140) DEFAULT '' NOT NULL,
	"brand" varchar(80) NOT NULL,
	"model_no" varchar(80) NOT NULL,
	"serial_no" varchar(80) DEFAULT '' NOT NULL,
	"location_detail" varchar(200) DEFAULT '' NOT NULL,
	"parent_asset_id" bigint,
	"ip_address" varchar(45) DEFAULT '' NOT NULL,
	"installed_on" date,
	"erpnext_so" varchar(140) DEFAULT '' NOT NULL,
	"warranty_end" date,
	"amc_id" bigint,
	"status" varchar(20) DEFAULT 'Active' NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "assets_asset_code_unique" UNIQUE("asset_code"),
	CONSTRAINT "assets_status_check" CHECK ("assets"."status" in ('Active', 'Under repair', 'Replaced', 'Scrapped')),
	CONSTRAINT "assets_category_check" CHECK ("assets"."category" in ('CCTV', 'Fire Alarm', 'Network', 'Access Control', 'PA', 'AV', 'Server/IT', 'Other')),
	CONSTRAINT "assets_warranty_after_install" CHECK ("assets"."warranty_end" is null or "assets"."installed_on" is null or "assets"."warranty_end" >= "assets"."installed_on"),
	CONSTRAINT "assets_not_own_parent" CHECK ("assets"."parent_asset_id" is null or "assets"."parent_asset_id" <> "assets"."id")
);
--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_parent_asset_id_assets_id_fk" FOREIGN KEY ("parent_asset_id") REFERENCES "public"."assets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assets_customer_idx" ON "assets" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "assets_site_idx" ON "assets" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "assets_parent_idx" ON "assets" USING btree ("parent_asset_id");--> statement-breakpoint
CREATE INDEX "assets_category_idx" ON "assets" USING btree ("category");--> statement-breakpoint
CREATE INDEX "assets_ip_idx" ON "assets" USING btree ("ip_address");--> statement-breakpoint
CREATE UNIQUE INDEX "assets_serial_per_brand" ON "assets" USING btree (lower("brand"),lower("serial_no")) WHERE "assets"."serial_no" <> '' and "assets"."deleted_at" is null;