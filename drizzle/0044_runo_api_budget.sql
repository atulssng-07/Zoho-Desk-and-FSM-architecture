CREATE TABLE "runo_api_budget" (
	"account_key" varchar(140) PRIMARY KEY NOT NULL,
	"cooldown_until" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "runo_api_reservations" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"account_key" varchar(140) NOT NULL,
	"reserved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "runo_call_logs" ADD COLUMN "source_fingerprint" varchar(64);--> statement-breakpoint
ALTER TABLE "runo_call_logs" ADD COLUMN "contact_match_status" varchar(12) DEFAULT 'unmatched' NOT NULL;--> statement-breakpoint
ALTER TABLE "runo_sync_state" ADD COLUMN "lease_token" varchar(64);--> statement-breakpoint
ALTER TABLE "runo_api_reservations" ADD CONSTRAINT "runo_api_reservations_account_key_runo_api_budget_account_key_fk" FOREIGN KEY ("account_key") REFERENCES "public"."runo_api_budget"("account_key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runo_api_reservations_window_idx" ON "runo_api_reservations" USING btree ("account_key","reserved_at");
