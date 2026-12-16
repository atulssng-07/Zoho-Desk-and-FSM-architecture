ALTER TABLE "lystloc_attendance" ADD COLUMN "lystloc_status" varchar(60) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "lystloc_attendance" ADD COLUMN "raw" jsonb;