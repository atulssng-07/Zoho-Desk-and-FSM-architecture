ALTER TABLE "service_calls" DROP CONSTRAINT "service_calls_charge_type_check";--> statement-breakpoint
ALTER TABLE "tickets" DROP CONSTRAINT "tickets_charge_check";--> statement-breakpoint
ALTER TABLE "service_calls" ALTER COLUMN "charge_type" SET DATA TYPE varchar(40);--> statement-breakpoint
ALTER TABLE "tickets" ALTER COLUMN "charge_type" SET DATA TYPE varchar(40);--> statement-breakpoint
-- Charge Type is now editable (Setup → Dropdown Options). Free (AMC) / Free (Warranty) still follow coverage.
INSERT INTO "select_options" ("list_key", "value", "sort_order", "is_system") VALUES
  ('chargeTypes', 'Visit charge', 10, true),
  ('chargeTypes', 'Quoted', 20, false)
ON CONFLICT DO NOTHING;
