CREATE TABLE "lystloc_attendance" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"emp_id" varchar(140) NOT NULL,
	"emp_name" varchar(140) DEFAULT '' NOT NULL,
	"engineer_id" bigint,
	"day" date NOT NULL,
	"status" varchar(20) NOT NULL,
	"first_in" timestamp with time zone,
	"last_out" timestamp with time zone,
	"worked_min" integer DEFAULT 0 NOT NULL,
	"visit_count" integer DEFAULT 0 NOT NULL,
	"visit_min" integer DEFAULT 0 NOT NULL,
	"sessions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"visits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lystloc_attendance_status_check" CHECK ("lystloc_attendance"."status" in ('Present', 'Checked out', 'Absent'))
);
--> statement-breakpoint
CREATE TABLE "lystloc_customer_contacts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"lystloc_customer_id" bigint NOT NULL,
	"added_on" varchar(30) DEFAULT '' NOT NULL,
	"name" varchar(200) DEFAULT '' NOT NULL,
	"phone" varchar(40) DEFAULT '' NOT NULL,
	"email" varchar(200) DEFAULT '' NOT NULL,
	"address" text DEFAULT '' NOT NULL,
	"website" varchar(300) DEFAULT '' NOT NULL,
	"card_image" varchar(500) DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lystloc_customers" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"customer_id" varchar(60) NOT NULL,
	"customer_code" varchar(60) DEFAULT '' NOT NULL,
	"customer_name" varchar(200) NOT NULL,
	"address" text DEFAULT '' NOT NULL,
	"latitude" numeric(9, 6),
	"longitude" numeric(9, 6),
	"added_on" varchar(30) DEFAULT '' NOT NULL,
	"contacts_count" integer DEFAULT 0 NOT NULL,
	"emp_id" varchar(140) DEFAULT '' NOT NULL,
	"emp_name" varchar(140) DEFAULT '' NOT NULL,
	"site_id" bigint,
	"contacts_synced_at" timestamp with time zone,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lystloc_customers_customer_id_unique" UNIQUE("customer_id")
);
--> statement-breakpoint
CREATE TABLE "lystloc_employees" (
	"emp_id" varchar(140) PRIMARY KEY NOT NULL,
	"name" varchar(140) DEFAULT '' NOT NULL,
	"latitude" numeric(9, 6),
	"longitude" numeric(9, 6),
	"last_seen_at" timestamp with time zone,
	"short_address" varchar(300) DEFAULT '' NOT NULL,
	"long_address" text DEFAULT '' NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "engineers" ADD COLUMN "last_address" varchar(300) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "lystloc_attendance" ADD CONSTRAINT "lystloc_attendance_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lystloc_customer_contacts" ADD CONSTRAINT "lystloc_customer_contacts_lystloc_customer_id_lystloc_customers_id_fk" FOREIGN KEY ("lystloc_customer_id") REFERENCES "public"."lystloc_customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lystloc_customers" ADD CONSTRAINT "lystloc_customers_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lystloc_attendance_emp_day_unique" ON "lystloc_attendance" USING btree ("emp_id","day");--> statement-breakpoint
CREATE INDEX "lystloc_attendance_day_idx" ON "lystloc_attendance" USING btree ("day");--> statement-breakpoint
CREATE INDEX "lystloc_attendance_engineer_idx" ON "lystloc_attendance" USING btree ("engineer_id","day");--> statement-breakpoint
CREATE INDEX "lystloc_customer_contacts_customer_idx" ON "lystloc_customer_contacts" USING btree ("lystloc_customer_id");--> statement-breakpoint
CREATE INDEX "lystloc_customers_name_idx" ON "lystloc_customers" USING btree ("customer_name");--> statement-breakpoint
CREATE INDEX "lystloc_customers_site_idx" ON "lystloc_customers" USING btree ("site_id");--> statement-breakpoint
INSERT INTO "app_settings" ("key", "value") VALUES ('perf_live_poll_min', '2') ON CONFLICT ("key") DO NOTHING;
