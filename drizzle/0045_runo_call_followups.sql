CREATE TABLE "runo_call_follow_ups" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"call_id" bigint NOT NULL,
	"follow_up_status" varchar(16) DEFAULT 'none' NOT NULL,
	"follow_up_at" timestamp with time zone,
	"note" text DEFAULT '' NOT NULL,
	"linked_ticket_id" bigint,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runo_call_follow_ups_call_id_unique" UNIQUE("call_id"),
	CONSTRAINT "runo_call_follow_ups_status_check" CHECK ("runo_call_follow_ups"."follow_up_status" in ('none', 'pending', 'completed'))
);
--> statement-breakpoint
ALTER TABLE "runo_call_follow_ups" ADD CONSTRAINT "runo_call_follow_ups_call_id_runo_call_logs_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."runo_call_logs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "runo_call_follow_ups" ADD CONSTRAINT "runo_call_follow_ups_linked_ticket_id_tickets_id_fk" FOREIGN KEY ("linked_ticket_id") REFERENCES "public"."tickets"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "runo_call_follow_ups" ADD CONSTRAINT "runo_call_follow_ups_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "runo_call_follow_ups_status_idx" ON "runo_call_follow_ups" USING btree ("follow_up_status");
--> statement-breakpoint
CREATE INDEX "runo_call_follow_ups_ticket_idx" ON "runo_call_follow_ups" USING btree ("linked_ticket_id");
