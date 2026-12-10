ALTER TABLE "zones" ADD COLUMN "state" varchar(60) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "zones" ADD COLUMN "locations" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "zones" ADD COLUMN "notes" text DEFAULT '' NOT NULL;--> statement-breakpoint
-- Starting states and locations of the existing zones (edit in Setup → Zones)
UPDATE "zones" SET "state" = 'Uttarakhand', "locations" = ARRAY['Dehradun','Mussoorie','Vikasnagar','Doiwala','Selaqui','Premnagar'] WHERE lower("name") = 'dehradun' AND "state" = '';--> statement-breakpoint
UPDATE "zones" SET "state" = 'Uttarakhand', "locations" = ARRAY['Rishikesh','Haridwar','Roorkee','Laksar'] WHERE lower("name") = 'rishikesh-haridwar' AND "state" = '';--> statement-breakpoint
UPDATE "zones" SET "state" = 'Uttarakhand', "locations" = ARRAY['Haldwani','Nainital','Rudrapur','Kashipur','Almora','Pithoragarh','Tanakpur'] WHERE lower("name") = 'kumaon' AND "state" = '';--> statement-breakpoint
UPDATE "zones" SET "state" = '', "locations" = ARRAY['New Delhi','Delhi','Noida','Gurugram','Ghaziabad','Faridabad'] WHERE lower("name") = 'delhi ncr' AND "state" = '';--> statement-breakpoint
UPDATE "zones" SET "state" = 'Maharashtra', "locations" = ARRAY['Mumbai','Thane','Navi Mumbai'] WHERE lower("name") = 'mumbai' AND "state" = '';--> statement-breakpoint
UPDATE "zones" SET "state" = 'Gujarat' WHERE lower("name") = 'gujarat' AND "state" = '';--> statement-breakpoint
-- Edit / remove zones: Manager (Admin always)
UPDATE "doc_permissions" SET "actions" = ARRAY['read','create','write','delete']::text[]
WHERE "doctype" = 'Zone' AND "role_id" IN (SELECT id FROM "roles" WHERE "name" = 'Manager');
