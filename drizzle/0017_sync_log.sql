ALTER TABLE "sync_logs" ADD COLUMN "direction" varchar(3) DEFAULT 'in' NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_logs" ADD COLUMN "trigger" varchar(15) DEFAULT 'schedule' NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_logs" ADD COLUMN "triggered_by" integer;--> statement-breakpoint
ALTER TABLE "sync_logs" ADD COLUMN "retry_of_id" bigint;--> statement-breakpoint
CREATE INDEX "sync_logs_retry_idx" ON "sync_logs" USING btree ("retry_of_id");--> statement-breakpoint
-- Sync Log screen: who can see runs and who can run / retry a sync
INSERT INTO "doc_permissions" ("role_id", "doctype", "actions", "only_if_owner")
SELECT r.id, v.doctype, v.actions, v.own FROM (VALUES
  ('Manager', 'Sync Log', ARRAY['read','sync']::text[], false),
  ('Service Coordinator', 'Sync Log', ARRAY['read']::text[], false),
  ('Director', 'Sync Log', ARRAY['read']::text[], false),
  ('Accounts Team', 'Sync Log', ARRAY['read']::text[], false)
) AS v(role, doctype, actions, own)
JOIN "roles" r ON r."name" = v.role
ON CONFLICT ("role_id", "doctype") DO NOTHING;
