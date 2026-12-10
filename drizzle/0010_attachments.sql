CREATE TABLE "attachments" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"ref_module" varchar(10) NOT NULL,
	"ref_id" bigint NOT NULL,
	"file_path" varchar(255) NOT NULL,
	"file_name" varchar(255) NOT NULL,
	"file_type" varchar(10) NOT NULL,
	"mime_type" varchar(100) NOT NULL,
	"size_bytes" integer NOT NULL,
	"caption" varchar(300) DEFAULT '' NOT NULL,
	"uploaded_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attachments_file_path_unique" UNIQUE("file_path"),
	CONSTRAINT "attachments_module_check" CHECK ("attachments"."ref_module" in ('Ticket', 'Asset', 'AMC', 'Site')),
	CONSTRAINT "attachments_type_check" CHECK ("attachments"."file_type" in ('Photo', 'Video', 'Document')),
	CONSTRAINT "attachments_size_check" CHECK ("attachments"."size_bytes" > 0)
);
--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_ref_idx" ON "attachments" USING btree ("ref_module","ref_id");