CREATE TABLE "module_guides" (
	"key" varchar(40) PRIMARY KEY NOT NULL,
	"title" varchar(120),
	"summary" text,
	"steps" jsonb,
	"notes" jsonb,
	"enabled" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_guide_prefs" (
	"user_id" integer NOT NULL,
	"guide_key" varchar(40) NOT NULL,
	"state" varchar(12) NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_guide_prefs_user_id_guide_key_pk" PRIMARY KEY("user_id","guide_key"),
	CONSTRAINT "user_guide_prefs_state_check" CHECK ("user_guide_prefs"."state" in ('expanded', 'collapsed', 'dismissed'))
);
--> statement-breakpoint
ALTER TABLE "module_guides" ADD CONSTRAINT "module_guides_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_guide_prefs" ADD CONSTRAINT "user_guide_prefs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
INSERT INTO "app_settings" ("key", "value") VALUES
  ('guides_enabled', 'true'),
  ('guides_default', 'expanded')
ON CONFLICT ("key") DO NOTHING;
