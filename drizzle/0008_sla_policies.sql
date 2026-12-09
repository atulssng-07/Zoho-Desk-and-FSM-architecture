CREATE TABLE "business_hours" (
	"day_of_week" integer PRIMARY KEY NOT NULL,
	"is_working" boolean NOT NULL,
	"start_time" varchar(5) NOT NULL,
	"end_time" varchar(5) NOT NULL,
	"updated_by" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_hours_day_check" CHECK ("business_hours"."day_of_week" between 0 and 6),
	CONSTRAINT "business_hours_time_check" CHECK ("business_hours"."start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and "business_hours"."end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and "business_hours"."end_time" > "business_hours"."start_time")
);
--> statement-breakpoint
CREATE TABLE "holidays" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"holiday_date" date NOT NULL,
	"description" varchar(140) DEFAULT '' NOT NULL,
	"source" varchar(10) DEFAULT 'manual' NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "holidays_holiday_date_unique" UNIQUE("holiday_date"),
	CONSTRAINT "holidays_source_check" CHECK ("holidays"."source" in ('manual', 'erpnext'))
);
--> statement-breakpoint
CREATE TABLE "sla_policies" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"policy_name" varchar(80) NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sla_policy_rules" (
	"policy_id" bigint NOT NULL,
	"priority" varchar(2) NOT NULL,
	"response_hrs" numeric(6, 2) NOT NULL,
	"resolution_hrs" numeric(6, 2) NOT NULL,
	"business_hours_only" boolean DEFAULT true NOT NULL,
	"include_saturday" boolean DEFAULT false NOT NULL,
	"escalate_l1_user_id" integer NOT NULL,
	"escalate_l2_user_id" integer NOT NULL,
	CONSTRAINT "sla_policy_rules_policy_id_priority_pk" PRIMARY KEY("policy_id","priority"),
	CONSTRAINT "sla_rules_priority_check" CHECK ("sla_policy_rules"."priority" in ('P1', 'P2', 'P3', 'P4')),
	CONSTRAINT "sla_rules_hours_check" CHECK ("sla_policy_rules"."response_hrs" > 0 and "sla_policy_rules"."resolution_hrs" >= "sla_policy_rules"."response_hrs" and "sla_policy_rules"."resolution_hrs" <= 2160)
);
--> statement-breakpoint
ALTER TABLE "business_hours" ADD CONSTRAINT "business_hours_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policy_rules" ADD CONSTRAINT "sla_policy_rules_policy_id_sla_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."sla_policies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policy_rules" ADD CONSTRAINT "sla_policy_rules_escalate_l1_user_id_users_id_fk" FOREIGN KEY ("escalate_l1_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policy_rules" ADD CONSTRAINT "sla_policy_rules_escalate_l2_user_id_users_id_fk" FOREIGN KEY ("escalate_l2_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sla_policies_name_unique" ON "sla_policies" USING btree (lower("policy_name")) WHERE "sla_policies"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "sla_policies_one_default" ON "sla_policies" USING btree ("is_default") WHERE "sla_policies"."is_default" and "sla_policies"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "amc_contracts" ADD CONSTRAINT "amc_contracts_sla_policy_id_sla_policies_id_fk" FOREIGN KEY ("sla_policy_id") REFERENCES "public"."sla_policies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Office hours: Mon-Fri 09:30-18:00. Saturday is off by default; a policy can count it per priority.
INSERT INTO "business_hours" ("day_of_week", "is_working", "start_time", "end_time") VALUES
  (0, false, '09:30', '18:00'), (1, true, '09:30', '18:00'), (2, true, '09:30', '18:00'), (3, true, '09:30', '18:00'),
  (4, true, '09:30', '18:00'), (5, true, '09:30', '18:00'), (6, false, '09:30', '18:00')
ON CONFLICT ("day_of_week") DO NOTHING;
