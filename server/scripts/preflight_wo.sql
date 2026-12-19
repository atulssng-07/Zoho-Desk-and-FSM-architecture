-- Run separately before approval. Aggregate results only.
BEGIN READ ONLY;
SELECT count(*) FILTER (WHERE ticket_no LIKE 'TKT-%') AS legacy,
       count(*) FILTER (WHERE ticket_no LIKE 'WO-%') AS current_wo,
       count(*) FILTER (WHERE ticket_no !~ '^(TKT|WO)-[0-9]{2}(0[1-9]|1[012])-[0-9]{4,}$') AS unexpected
FROM tickets;
SELECT count(*) AS collisions FROM tickets t JOIN tickets w
 ON w.ticket_no = 'WO-' || substring(t.ticket_no FROM 5)
 WHERE t.ticket_no LIKE 'TKT-%';
WITH monthly AS (
  SELECT substring(ticket_no FROM '-([0-9]{4})-') AS month,
         substring(ticket_no FROM '([0-9]+)$')::integer AS serial
  FROM tickets WHERE ticket_no ~ '^(WO|TKT)-[0-9]{4}-[0-9]{4,}$'
  UNION ALL
  SELECT right(key, 4), last FROM doc_counters WHERE key ~ '^(WO|TKT)-[0-9]{4}$'
)
SELECT 'WO-' || month AS key, max(serial) AS high_water FROM monthly GROUP BY month
ORDER BY key;
ROLLBACK;
