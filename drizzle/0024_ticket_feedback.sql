CREATE TABLE "ticket_engineer_ratings" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"ticket_id" bigint NOT NULL,
	"engineer_id" bigint NOT NULL,
	"rating" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_engineer_ratings_rating_check" CHECK ("ticket_engineer_ratings"."rating" between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "feedback_experience" integer;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "feedback_source" varchar(20);--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "feedback_by" varchar(140) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "feedback_token" varchar(64);--> statement-breakpoint
ALTER TABLE "ticket_engineer_ratings" ADD CONSTRAINT "ticket_engineer_ratings_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_engineer_ratings" ADD CONSTRAINT "ticket_engineer_ratings_engineer_id_engineers_id_fk" FOREIGN KEY ("engineer_id") REFERENCES "public"."engineers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_engineer_ratings_unique" ON "ticket_engineer_ratings" USING btree ("ticket_id","engineer_id");--> statement-breakpoint
CREATE INDEX "ticket_engineer_ratings_engineer_idx" ON "ticket_engineer_ratings" USING btree ("engineer_id");--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_feedback_token_unique" UNIQUE("feedback_token");--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_experience_check" CHECK ("tickets"."feedback_experience" is null or "tickets"."feedback_experience" between 1 and 5);--> statement-breakpoint
UPDATE "tickets" SET "feedback_source" = 'Staff' WHERE "feedback_at" IS NOT NULL;
