-- Tickets are called Work Orders on screen: update the standard email templates (only if unchanged)
UPDATE "email_templates" SET "name" = 'Work order resolved' WHERE "name" = 'Ticket resolved';
--> statement-breakpoint
UPDATE "email_templates" SET "body" = replace("body", 'quoting the ticket number', 'quoting the work order number') WHERE "body" LIKE '%quoting the ticket number%';
