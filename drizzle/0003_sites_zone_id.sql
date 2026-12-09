DROP INDEX "sites_zone_idx";--> statement-breakpoint
ALTER TABLE "sites" ALTER COLUMN "zone_id" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "sites_zone_idx" ON "sites" USING btree ("zone_id");--> statement-breakpoint
ALTER TABLE "sites" DROP COLUMN "zone";