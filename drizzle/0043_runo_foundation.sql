CREATE TABLE "runo_call_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"external_call_id" varchar(140) NOT NULL,
	"source_date" date NOT NULL,
	"process_name" varchar(140) DEFAULT 'all' NOT NULL,
	"runo_user_id" varchar(140),
	"runo_customer_id" varchar(140),
	"phone_number" varchar(40) NOT NULL,
	"normalized_phone" varchar(20),
	"started_at" timestamp with time zone NOT NULL,
	"duration_seconds" integer NOT NULL,
	"direction" varchar(30) NOT NULL,
	"source_status" varchar(140),
	"source_tag" varchar(140),
	"customer_id" bigint,
	"contact_id" bigint,
	"engineer_id" bigint,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runo_call_logs_external_call_id_unique" UNIQUE("external_call_id"),
	CONSTRAINT "runo_calls_duration_check" CHECK ("runo_call_logs"."duration_seconds" >= 0)
);
--> statement-breakpoint
CREATE TABLE "runo_sync_state" (
	"id" serial PRIMARY KEY NOT NULL,
	"process_name" varchar(140) NOT NULL,
	"last_completed_date" date,
	"current_date" date,
	"current_page" integer,
	"last_success_at" timestamp with time zone,
	"last_error_code" varchar(40),
	"lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runo_sync_state_process_name_unique" UNIQUE("process_name")
);
--> statement-breakpoint
CREATE TABLE "runo_user_mappings" (
	"runo_user_id" varchar(140) PRIMARY KEY NOT NULL,
	"engineer_id" bigint,
	"user_id" integer,
	"reviewed_by" integer,
	"reviewed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "runo_call_logs" ADD CONSTRAINT "runo_call_logs_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runo_call_logs" ADD CONSTRAINT "runo_call_logs_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runo_call_logs" ADD CONSTRAINT "runo_call_logs_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runo_user_mappings" ADD CONSTRAINT "runo_user_mappings_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runo_user_mappings" ADD CONSTRAINT "runo_user_mappings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runo_user_mappings" ADD CONSTRAINT "runo_user_mappings_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runo_calls_date_idx" ON "runo_call_logs" USING btree ("source_date","started_at");--> statement-breakpoint
CREATE INDEX "runo_calls_customer_idx" ON "runo_call_logs" USING btree ("customer_id","started_at");--> statement-breakpoint
CREATE INDEX "runo_calls_engineer_idx" ON "runo_call_logs" USING btree ("engineer_id","started_at");--> statement-breakpoint
CREATE INDEX "runo_calls_phone_idx" ON "runo_call_logs" USING btree ("normalized_phone");--> statement-breakpoint
CREATE INDEX "runo_calls_direction_idx" ON "runo_call_logs" USING btree ("direction","source_date");--> statement-breakpoint
CREATE UNIQUE INDEX "runo_user_mapping_engineer_unique" ON "runo_user_mappings" USING btree ("engineer_id") WHERE "runo_user_mappings"."engineer_id" is not null;
