CREATE TABLE "doc_permissions" (
	"id" serial PRIMARY KEY NOT NULL,
	"role_id" integer NOT NULL,
	"doctype" varchar(40) NOT NULL,
	"actions" text[] DEFAULT '{}'::text[] NOT NULL,
	"only_if_owner" boolean DEFAULT false NOT NULL,
	"updated_by" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "role_profile_roles" (
	"profile_id" integer NOT NULL,
	"role_id" integer NOT NULL,
	CONSTRAINT "role_profile_roles_profile_id_role_id_pk" PRIMARY KEY("profile_id","role_id")
);
--> statement-breakpoint
CREATE TABLE "role_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(60) NOT NULL,
	"description" varchar(300) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(60) NOT NULL,
	"description" varchar(300) DEFAULT '' NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_roles" (
	"user_id" integer NOT NULL,
	"role_id" integer NOT NULL,
	CONSTRAINT "user_roles_user_id_role_id_pk" PRIMARY KEY("user_id","role_id")
);
--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_role_check";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "role_profile_id" integer;--> statement-breakpoint
ALTER TABLE "doc_permissions" ADD CONSTRAINT "doc_permissions_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_profile_roles" ADD CONSTRAINT "role_profile_roles_profile_id_role_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."role_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_profile_roles" ADD CONSTRAINT "role_profile_roles_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "doc_permissions_role_doctype_unique" ON "doc_permissions" USING btree ("role_id","doctype");--> statement-breakpoint
CREATE UNIQUE INDEX "role_profiles_name_unique" ON "role_profiles" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "roles_name_unique" ON "roles" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "user_roles_role_idx" ON "user_roles" USING btree ("role_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_profile_id_role_profiles_id_fk" FOREIGN KEY ("role_profile_id") REFERENCES "public"."role_profiles"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
-- The 6 starting roles (Admin is a system role: every permission, can't be removed)
INSERT INTO "roles" ("name", "description", "is_system") VALUES
  ('Admin', 'Everything, including users, roles and permissions', true),
  ('Service Coordinator', 'All tickets, planner and masters', false),
  ('Manager', 'All tickets, reports and approvals', false),
  ('Support Agent', 'Logs tickets and works on own tickets', false),
  ('Engineer', 'Own assigned tickets', false),
  ('Director', 'Reads everything, changes nothing', false)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Starting permissions = what each role could do before (change them in Role Permission Manager)
INSERT INTO "doc_permissions" ("role_id", "doctype", "actions", "only_if_owner")
SELECT r.id, v.doctype, v.actions, v.own FROM (VALUES
  ('Service Coordinator', 'Ticket', ARRAY['read', 'create', 'write', 'status', 'cancel', 'close', 'reopen']::text[], false),
  ('Service Coordinator', 'Attachment', ARRAY['create', 'delete']::text[], false),
  ('Service Coordinator', 'Customer', ARRAY['read', 'sync']::text[], false),
  ('Service Coordinator', 'Contact', ARRAY['read', 'create', 'write', 'delete']::text[], false),
  ('Service Coordinator', 'Site', ARRAY['read', 'create', 'write', 'delete']::text[], false),
  ('Service Coordinator', 'Zone', ARRAY['read', 'create']::text[], false),
  ('Service Coordinator', 'Asset', ARRAY['read', 'create', 'write', 'delete']::text[], false),
  ('Service Coordinator', 'AMC Contract', ARRAY['read', 'create', 'write', 'delete']::text[], false),
  ('Service Coordinator', 'Engineer', ARRAY['read', 'create', 'write', 'delete']::text[], false),
  ('Service Coordinator', 'Skill', ARRAY['read', 'create', 'write']::text[], false),
  ('Service Coordinator', 'Ticket Category', ARRAY['read', 'create', 'write']::text[], false),
  ('Service Coordinator', 'SLA Policy', ARRAY['read', 'create', 'write']::text[], false),
  ('Service Coordinator', 'Holiday', ARRAY['read', 'create', 'write', 'delete', 'sync']::text[], false),
  ('Manager', 'Ticket', ARRAY['read', 'create', 'write', 'status', 'cancel', 'close', 'reopen']::text[], false),
  ('Manager', 'Attachment', ARRAY['create', 'delete']::text[], false),
  ('Manager', 'Customer', ARRAY['read', 'sync']::text[], false),
  ('Manager', 'Contact', ARRAY['read', 'create', 'write', 'delete']::text[], false),
  ('Manager', 'Site', ARRAY['read', 'create', 'write', 'delete']::text[], false),
  ('Manager', 'Zone', ARRAY['read', 'create']::text[], false),
  ('Manager', 'Asset', ARRAY['read', 'create', 'write', 'delete']::text[], false),
  ('Manager', 'AMC Contract', ARRAY['read', 'create', 'write', 'delete']::text[], false),
  ('Manager', 'Engineer', ARRAY['read', 'create', 'write', 'delete']::text[], false),
  ('Manager', 'Skill', ARRAY['read', 'create', 'write']::text[], false),
  ('Manager', 'Ticket Category', ARRAY['read', 'create', 'write']::text[], false),
  ('Manager', 'SLA Policy', ARRAY['read', 'create', 'write']::text[], false),
  ('Manager', 'Holiday', ARRAY['read', 'create', 'write', 'delete', 'sync']::text[], false),
  ('Support Agent', 'Ticket', ARRAY['read', 'create', 'write', 'status', 'reopen']::text[], true),
  ('Support Agent', 'Attachment', ARRAY['create', 'delete']::text[], true),
  ('Support Agent', 'Customer', ARRAY['read']::text[], false),
  ('Support Agent', 'Contact', ARRAY['read']::text[], false),
  ('Support Agent', 'Site', ARRAY['read']::text[], false),
  ('Support Agent', 'Zone', ARRAY['read']::text[], false),
  ('Support Agent', 'Asset', ARRAY['read']::text[], false),
  ('Support Agent', 'AMC Contract', ARRAY['read']::text[], false),
  ('Support Agent', 'Engineer', ARRAY['read']::text[], false),
  ('Support Agent', 'Skill', ARRAY['read']::text[], false),
  ('Support Agent', 'Ticket Category', ARRAY['read']::text[], false),
  ('Support Agent', 'SLA Policy', ARRAY['read']::text[], false),
  ('Support Agent', 'Holiday', ARRAY['read']::text[], false),
  ('Engineer', 'Ticket', ARRAY['read', 'status']::text[], true),
  ('Engineer', 'Attachment', ARRAY['create', 'delete']::text[], true),
  ('Engineer', 'Customer', ARRAY['read']::text[], false),
  ('Engineer', 'Contact', ARRAY['read']::text[], false),
  ('Engineer', 'Site', ARRAY['read']::text[], false),
  ('Engineer', 'Asset', ARRAY['read']::text[], false),
  ('Director', 'Ticket', ARRAY['read']::text[], false),
  ('Director', 'Customer', ARRAY['read']::text[], false),
  ('Director', 'Contact', ARRAY['read']::text[], false),
  ('Director', 'Site', ARRAY['read']::text[], false),
  ('Director', 'Zone', ARRAY['read']::text[], false),
  ('Director', 'Asset', ARRAY['read']::text[], false),
  ('Director', 'AMC Contract', ARRAY['read']::text[], false),
  ('Director', 'Engineer', ARRAY['read']::text[], false),
  ('Director', 'Skill', ARRAY['read']::text[], false),
  ('Director', 'Ticket Category', ARRAY['read']::text[], false),
  ('Director', 'SLA Policy', ARRAY['read']::text[], false),
  ('Director', 'Holiday', ARRAY['read']::text[], false)
) AS v(role, doctype, actions, own)
JOIN "roles" r ON r."name" = v.role;
--> statement-breakpoint
-- Each existing user keeps the role they had
INSERT INTO "user_roles" ("user_id", "role_id")
SELECT u.id, r.id FROM "users" u JOIN "roles" r ON r."name" = u."role"
ON CONFLICT DO NOTHING;
