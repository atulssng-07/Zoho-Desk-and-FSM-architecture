CREATE TABLE "runo_user_directory" (
	"runo_user_id" varchar(140) PRIMARY KEY NOT NULL,
	"display_name" varchar(140) DEFAULT '' NOT NULL,
	"phone_number" varchar(40) DEFAULT '' NOT NULL,
	"email" varchar(140) DEFAULT '' NOT NULL,
	"designation" varchar(140) DEFAULT '' NOT NULL,
	"processes" text[] DEFAULT '{}'::text[] NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
