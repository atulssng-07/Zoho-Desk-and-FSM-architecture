CREATE TABLE "email_templates" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"name" varchar(100) NOT NULL,
	"subject" varchar(300) DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"is_shared" boolean DEFAULT true NOT NULL,
	"created_by" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "email_templates" ADD CONSTRAINT "email_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_templates_owner_idx" ON "email_templates" USING btree ("created_by");--> statement-breakpoint
INSERT INTO "email_templates" ("name", "subject", "body", "is_shared") VALUES
('Service visit scheduled', '{{ticket_no}}: Engineer visit scheduled', '<p>Dear {{contact_name}},</p><p>Greetings from Dreamzcraft.</p><p>This is to inform you that our engineer will visit <b>{{site_name}}</b> regarding your request <b>{{ticket_no}} – {{ticket_subject}}</b>.</p><p>Visit: <b>{{visit_date}}</b></p><p>Kindly ensure site access and the presence of a coordinator at the site.</p><p>Regards,</p>', true),
('Ticket resolved', '{{ticket_no}}: Resolved – {{ticket_subject}}', '<p>Dear {{contact_name}},</p><p>We are happy to inform you that your request <b>{{ticket_no}} – {{ticket_subject}}</b> has been resolved.</p><p>If the issue appears again, please reply to this email or call us quoting the ticket number.</p><p>Thank you for choosing Dreamzcraft.</p><p>Regards,</p>', true),
('AMC renewal reminder', 'AMC renewal – {{customer_name}}', '<p>Dear {{contact_name}},</p><p>Greetings from Dreamzcraft.</p><p>Your Annual Maintenance Contract for <b>{{customer_name}}</b> is due for renewal. Renewing on time keeps your systems covered with preventive maintenance visits and priority support.</p><p>Please find our renewal proposal attached. We would be glad to discuss any changes in scope.</p><p>Regards,</p>', true),
('Quotation follow-up', 'Follow-up on our quotation – {{customer_name}}', '<p>Dear {{contact_name}},</p><p>We had shared our quotation for your requirement. Kindly let us know if you need any clarification or a revision so that we can proceed.</p><p>Looking forward to your response.</p><p>Regards,</p>', true),
('Payment reminder', 'Payment reminder – {{customer_name}}', '<p>Dear {{contact_name}},</p><p>This is a gentle reminder that payment against our invoice for the services provided is pending. Kindly arrange the payment at the earliest, or let us know if any document is needed from our side.</p><p>Regards,</p>', true);
