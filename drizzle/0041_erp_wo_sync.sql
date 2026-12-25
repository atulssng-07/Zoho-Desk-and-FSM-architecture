CREATE TABLE "erp_wo_sync_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"ticket_id" bigint,
	"customer_id" bigint,
	"direction" varchar(12) NOT NULL,
	"operation" varchar(12) NOT NULL,
	"status" varchar(10) NOT NULL,
	"source_doc" varchar(140) DEFAULT '' NOT NULL,
	"dest_doc" varchar(140) DEFAULT '' NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"next_retry_at" timestamp with time zone,
	"sent" jsonb,
	"previous" jsonb,
	"reviewed_at" timestamp with time zone,
	"reviewed_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "erp_mv_name" varchar(140);--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "erp_source" varchar(10) DEFAULT 'helpdesk' NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "erp_include" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "erp_sync_status" varchar(12);--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "erp_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "erp_sync_error" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "erp_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "erp_next_retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "erp_payload_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "erp_attempt_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "erp_pushed" jsonb;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "erp_docstatus" integer;--> statement-breakpoint
ALTER TABLE "erp_wo_sync_log" ADD CONSTRAINT "erp_wo_sync_log_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "erp_wo_sync_log_ticket_idx" ON "erp_wo_sync_log" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "erp_wo_sync_log_created_idx" ON "erp_wo_sync_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "erp_wo_sync_log_status_idx" ON "erp_wo_sync_log" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "tickets_erp_mv_unique" ON "tickets" USING btree ("erp_mv_name");--> statement-breakpoint
CREATE INDEX "tickets_erp_sync_idx" ON "tickets" USING btree ("erp_sync_status");