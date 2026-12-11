CREATE TABLE "call_reschedules" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"call_id" bigint NOT NULL,
	"from_date" date,
	"from_slot" varchar(20) DEFAULT '' NOT NULL,
	"to_date" date NOT NULL,
	"to_slot" varchar(20) DEFAULT '' NOT NULL,
	"requested_by" varchar(10) NOT NULL,
	"reason" text NOT NULL,
	"user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "call_reschedules_by_check" CHECK ("call_reschedules"."requested_by" in ('Customer', 'Engineer', 'Office'))
);
--> statement-breakpoint
CREATE TABLE "call_visit_days" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"call_id" bigint NOT NULL,
	"visit_date" date NOT NULL,
	"engineer_names" text DEFAULT '' NOT NULL,
	"reached_at" timestamp with time zone,
	"left_at" timestamp with time zone DEFAULT now() NOT NULL,
	"work_done" text DEFAULT '' NOT NULL,
	"pending_work" text DEFAULT '' NOT NULL,
	"reason" varchar(30) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"user_id" integer
);
--> statement-breakpoint
ALTER TABLE "service_calls" DROP CONSTRAINT "service_calls_status_check";--> statement-breakpoint
DROP INDEX "travel_claims_call_engineer_unique";--> statement-breakpoint
ALTER TABLE "call_reschedules" ADD CONSTRAINT "call_reschedules_call_id_service_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."service_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_visit_days" ADD CONSTRAINT "call_visit_days_call_id_service_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."service_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "call_reschedules_call_idx" ON "call_reschedules" USING btree ("call_id");--> statement-breakpoint
CREATE INDEX "call_visit_days_call_idx" ON "call_visit_days" USING btree ("call_id");--> statement-breakpoint
CREATE UNIQUE INDEX "travel_claims_call_engineer_day_unique" ON "travel_claims" USING btree ("call_id","engineer_id","visit_date");--> statement-breakpoint
ALTER TABLE "service_calls" ADD CONSTRAINT "service_calls_status_check" CHECK ("service_calls"."status" in ('Pending Assignment', 'Scheduled', 'In Progress', 'Reschedule Required', 'Awaiting Material', 'Awaiting Approval', 'Completed', 'Cancelled'));