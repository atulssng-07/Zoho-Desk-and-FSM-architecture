CREATE TABLE "amc_contract_sites" (
	"contract_id" bigint NOT NULL,
	"site_id" bigint NOT NULL,
	CONSTRAINT "amc_contract_sites_contract_id_site_id_pk" PRIMARY KEY("contract_id","site_id")
);
--> statement-breakpoint
CREATE TABLE "amc_contracts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"contract_no" varchar(20) NOT NULL,
	"customer_id" bigint NOT NULL,
	"contract_type" varchar(30) NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"contract_value" numeric(14, 2) NOT NULL,
	"categories" text[] NOT NULL,
	"pm_visits_per_year" integer NOT NULL,
	"parts_covered" boolean DEFAULT false NOT NULL,
	"sla_policy_id" bigint,
	"erpnext_so" varchar(140) DEFAULT '' NOT NULL,
	"renewal_alert_days" integer DEFAULT 30 NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"is_draft" boolean DEFAULT true NOT NULL,
	"renewed_from_id" bigint,
	"renewed_by_id" bigint,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "amc_contracts_contract_no_unique" UNIQUE("contract_no"),
	CONSTRAINT "amc_type_check" CHECK ("amc_contracts"."contract_type" in ('Comprehensive', 'Non-comprehensive', 'Labour only')),
	CONSTRAINT "amc_dates_check" CHECK ("amc_contracts"."end_date" >= "amc_contracts"."start_date"),
	CONSTRAINT "amc_value_check" CHECK ("amc_contracts"."contract_value" >= 0),
	CONSTRAINT "amc_pm_visits_check" CHECK ("amc_contracts"."pm_visits_per_year" between 0 and 52),
	CONSTRAINT "amc_alert_days_check" CHECK ("amc_contracts"."renewal_alert_days" between 0 and 365),
	CONSTRAINT "amc_categories_check" CHECK (cardinality("amc_contracts"."categories") > 0)
);
--> statement-breakpoint
CREATE TABLE "doc_counters" (
	"key" varchar(40) PRIMARY KEY NOT NULL,
	"last" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "amc_contract_sites" ADD CONSTRAINT "amc_contract_sites_contract_id_amc_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."amc_contracts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "amc_contract_sites" ADD CONSTRAINT "amc_contract_sites_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "amc_contracts" ADD CONSTRAINT "amc_contracts_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "amc_contracts" ADD CONSTRAINT "amc_contracts_renewed_from_id_amc_contracts_id_fk" FOREIGN KEY ("renewed_from_id") REFERENCES "public"."amc_contracts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "amc_contracts" ADD CONSTRAINT "amc_contracts_renewed_by_id_amc_contracts_id_fk" FOREIGN KEY ("renewed_by_id") REFERENCES "public"."amc_contracts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "amc_contracts" ADD CONSTRAINT "amc_contracts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "amc_contracts" ADD CONSTRAINT "amc_contracts_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "amc_sites_site_idx" ON "amc_contract_sites" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "amc_customer_idx" ON "amc_contracts" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "amc_end_date_idx" ON "amc_contracts" USING btree ("end_date");--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_amc_id_amc_contracts_id_fk" FOREIGN KEY ("amc_id") REFERENCES "public"."amc_contracts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assets_amc_idx" ON "assets" USING btree ("amc_id");