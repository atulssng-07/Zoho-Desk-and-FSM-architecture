-- Manual only. Stop writers, take a verified backup and run preflight_wo.sql first.
-- Require explicit approval. Never register in Drizzle. Run with ON_ERROR_STOP.
-- Rehearse with ROLLBACK instead of COMMIT. After commit, restore the backup
-- before reopening writes if necessary. Never reverse every WO or delete counters.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE doc_counters, tickets IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM tickets WHERE ticket_no !~ '^(TKT|WO)-[0-9]{2}(0[1-9]|1[012])-[0-9]{4,}$')
    THEN RAISE EXCEPTION 'Unexpected ticket number format'; END IF;
  IF EXISTS (SELECT FROM tickets t JOIN tickets w
             ON w.ticket_no = 'WO-' || substring(t.ticket_no FROM 5)
             WHERE t.ticket_no LIKE 'TKT-%')
    THEN RAISE EXCEPTION 'Work Order number collision'; END IF;
END $$;

UPDATE tickets SET ticket_no = 'WO-' || substring(ticket_no FROM 5)
WHERE ticket_no LIKE 'TKT-%';

INSERT INTO doc_counters (key, last)
WITH monthly AS (
  SELECT substring(ticket_no FROM '-([0-9]{4})-') AS month,
         substring(ticket_no FROM '([0-9]+)$')::integer AS serial
  FROM tickets WHERE ticket_no ~ '^(WO|TKT)-[0-9]{4}-[0-9]{4,}$'
  UNION ALL
  SELECT right(key, 4), last FROM doc_counters WHERE key ~ '^(WO|TKT)-[0-9]{4}$'
)
SELECT 'WO-' || month AS key, max(serial) AS high_water FROM monthly GROUP BY month
ON CONFLICT (key) DO UPDATE SET last = excluded.last
WHERE doc_counters.last < excluded.last;
COMMIT;
