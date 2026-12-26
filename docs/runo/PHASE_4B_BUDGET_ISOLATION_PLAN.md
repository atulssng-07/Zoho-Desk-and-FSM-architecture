# Phase 4B.2 — Persistent Live API Budget Isolation & Tamper-Resistant Provisioning Plan

**Status:** Trigger-hardened SQL & isolation guide READY; **manual PostgreSQL admin execution required** (`psql -w` requires interactive password entry).

## 1. Pre-Provisioning Audit Findings

- **PostgreSQL 18 `pg_hba.conf`:** `C:\Program Files\PostgreSQL\18\data\pg_hba.conf` (no `helpdesk_runo_live_budget` rules present yet).
- **Existing test database isolation:** `helpdesk_runo_phase2_test` verified intact (`IPv4: 9/9 other DBs rejected`, `IPv6: 9/9 other DBs rejected`).
- **Tamper-resistance gaps identified in raw table grants:**
  1. Raw `DELETE` on `runo_api_reservations` would allow deleting **recent** (< 24h) reservations to bypass burst/daily quotas.
  2. Raw `UPDATE (cooldown_until)` on `runo_api_budget` would allow clearing or shortening an active `429` cooldown.
  3. Raw `INSERT` on `runo_api_reservations` could supply a backdated `reserved_at` so it is immediately prunable.
- **Resolution:** Add three engine-level triggers owned by `helpdesk_runo_budget_owner` (zero changes required to `SharedRunoBudget.ts` or existing migration `0042`!).

---

## 2. Step 1 — Pre-Existence Check (run interactively as `postgres`)

```powershell
psql -h 127.0.0.1 -p 5432 -U postgres -d postgres -c "SELECT datname FROM pg_database WHERE datname = 'helpdesk_runo_live_budget'; SELECT rolname FROM pg_roles WHERE rolname IN ('helpdesk_runo_budget_owner', 'helpdesk_runo_budget_app');"
```

Expected: **0 rows** for both queries.

---

## 3. Step 2 — Create Roles & Database (interactive password, never in chat/history)

```sql
CREATE ROLE helpdesk_runo_budget_owner
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

CREATE ROLE helpdesk_runo_budget_app
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

-- Enter a strong generated password interactively (never print or commit it):
\password helpdesk_runo_budget_app

CREATE DATABASE helpdesk_runo_live_budget OWNER helpdesk_runo_budget_owner;

REVOKE ALL ON DATABASE helpdesk_runo_live_budget FROM PUBLIC;
GRANT CONNECT ON DATABASE helpdesk_runo_live_budget TO helpdesk_runo_budget_app;
```

---

## 4. Step 3 — Transactional Schema, Constraints, Tamper-Resistance Triggers & Grants

Connect to `helpdesk_runo_live_budget` as `postgres`. Wrapped in `BEGIN; ... COMMIT;` so any failure leaves zero partial schema behind:

```sql
BEGIN;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO helpdesk_runo_budget_owner;
GRANT USAGE ON SCHEMA public TO helpdesk_runo_budget_app;

-- Matches drizzle/0042_unique_gabe_jones.sql + canonical account_key CHECK constraint
CREATE TABLE public.runo_api_budget (
  account_key varchar(140) PRIMARY KEY NOT NULL,
  cooldown_until timestamp with time zone,
  CONSTRAINT runo_api_budget_canonical_key CHECK (account_key = 'dreamzcraft-runo-company')
);

CREATE TABLE public.runo_api_reservations (
  id bigserial PRIMARY KEY NOT NULL,
  account_key varchar(140) NOT NULL
    REFERENCES public.runo_api_budget(account_key) ON DELETE cascade,
  reserved_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX runo_api_reservations_window_idx
  ON public.runo_api_reservations USING btree (account_key, reserved_at);

-- Trigger 1: block deleting reservations inside the active 24-hour rolling window
CREATE OR REPLACE FUNCTION public.runo_prevent_recent_reservation_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.reserved_at > pg_catalog.clock_timestamp() - interval '24 hours' THEN
    RAISE EXCEPTION 'Cannot delete Runo API reservation within the active 24-hour window'
      USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER trg_runo_prevent_recent_reservation_delete
  BEFORE DELETE ON public.runo_api_reservations
  FOR EACH ROW EXECUTE FUNCTION public.runo_prevent_recent_reservation_delete();

-- Trigger 2: enforce database-controlled reservation timestamps (compatible with SharedRunoBudget clock_timestamp())
CREATE OR REPLACE FUNCTION public.runo_enforce_reservation_timestamp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamp with time zone := pg_catalog.clock_timestamp();
BEGIN
  IF NEW.reserved_at IS NULL THEN
    NEW.reserved_at := v_now;
  ELSIF NEW.reserved_at < v_now - interval '5 seconds'
     OR NEW.reserved_at > v_now + interval '5 seconds' THEN
    RAISE EXCEPTION 'Runo API reservation timestamp must match database clock'
      USING ERRCODE = '42501';
  ELSE
    NEW.reserved_at := v_now;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_runo_enforce_reservation_timestamp
  BEFORE INSERT ON public.runo_api_reservations
  FOR EACH ROW EXECUTE FUNCTION public.runo_enforce_reservation_timestamp();

-- Trigger 3: block changing account_key and protect active cooldowns from being cleared or shortened
-- (Allows legitimate expired-cooldown replacement when OLD.cooldown_until <= clock_timestamp().)
CREATE OR REPLACE FUNCTION public.runo_prevent_cooldown_shorten()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamp with time zone := pg_catalog.clock_timestamp();
BEGIN
  IF NEW.account_key <> OLD.account_key THEN
    RAISE EXCEPTION 'Cannot modify Runo budget account_key'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.cooldown_until IS NOT NULL
     AND OLD.cooldown_until > v_now
     AND (NEW.cooldown_until IS NULL OR NEW.cooldown_until < OLD.cooldown_until) THEN
    RAISE EXCEPTION 'Cannot clear or shorten an active Runo cooldown'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_runo_prevent_cooldown_shorten
  BEFORE UPDATE ON public.runo_api_budget
  FOR EACH ROW EXECUTE FUNCTION public.runo_prevent_cooldown_shorten();

-- Transfer ownership to NOLOGIN owner role and revoke PUBLIC execute on trigger functions
ALTER TABLE public.runo_api_budget OWNER TO helpdesk_runo_budget_owner;
ALTER TABLE public.runo_api_reservations OWNER TO helpdesk_runo_budget_owner;
ALTER SEQUENCE public.runo_api_reservations_id_seq OWNER TO helpdesk_runo_budget_owner;
ALTER FUNCTION public.runo_prevent_recent_reservation_delete() OWNER TO helpdesk_runo_budget_owner;
ALTER FUNCTION public.runo_enforce_reservation_timestamp() OWNER TO helpdesk_runo_budget_owner;
ALTER FUNCTION public.runo_prevent_cooldown_shorten() OWNER TO helpdesk_runo_budget_owner;

REVOKE ALL ON FUNCTION public.runo_prevent_recent_reservation_delete() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.runo_enforce_reservation_timestamp() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.runo_prevent_cooldown_shorten() FROM PUBLIC;

-- Minimal runtime privileges only (no CREATE, DROP, ALTER, TRUNCATE, TRIGGER, or sequence setval)
GRANT SELECT, INSERT ON TABLE public.runo_api_budget TO helpdesk_runo_budget_app;
GRANT UPDATE (cooldown_until) ON TABLE public.runo_api_budget TO helpdesk_runo_budget_app;
GRANT SELECT, INSERT, DELETE ON TABLE public.runo_api_reservations TO helpdesk_runo_budget_app;
GRANT USAGE, SELECT ON SEQUENCE public.runo_api_reservations_id_seq TO helpdesk_runo_budget_app;

COMMIT;
```

> **Privilege note on raw table access:** Triggers prevent deleting active reservations, backdating timestamps, creating alternate account keys, and shortening active cooldowns. They cannot stop `helpdesk_runo_budget_app` from *adding* extra reservation rows (which only consumes quota conservatively, never bypasses it). Full numeric quota enforcement remains atomic inside `SharedRunoBudget.acquire()`.

> **Sequence note:** `GRANT USAGE, SELECT` permits `nextval()` / `currval()` for `INSERT`, while denying `setval()` (`UPDATE` on sequence).

---

## 5. Step 4 — Back Up & Update `pg_hba.conf` (IPv4 & IPv6)

Back up first:

```powershell
Copy-Item "C:\Program Files\PostgreSQL\18\data\pg_hba.conf" "C:\Program Files\PostgreSQL\18\data\pg_hba.conf.bak-runo-budget"
```

Insert these 6 lines **above** `local all all` (matching the existing `helpdesk_runo_phase2_test` pattern):

```text
local   helpdesk_runo_live_budget   helpdesk_runo_budget_app                     scram-sha-256
local   all                         helpdesk_runo_budget_app                     reject
host    helpdesk_runo_live_budget   helpdesk_runo_budget_app   127.0.0.1/32      scram-sha-256
host    helpdesk_runo_live_budget   helpdesk_runo_budget_app   ::1/128           scram-sha-256
host    all                         helpdesk_runo_budget_app   0.0.0.0/0         reject
host    all                         helpdesk_runo_budget_app   ::/0              reject
```

Validate syntax **before** reloading (as `postgres`):

```sql
SELECT line_number, type, database, user_name, address, auth_method, error
FROM pg_hba_file_rules
WHERE error IS NOT NULL;
```

Expected: **0 rows** with errors. Then reload:

```sql
SELECT pg_reload_conf();
```

---

## 6. Step 5 — Transactionally Isolated Post-Provisioning Verification

Connected as `helpdesk_runo_budget_app` to `helpdesk_runo_live_budget`. Every mutation runs inside `BEGIN; ... ROLLBACK;` with `SAVEPOINT`s so **zero test data is committed** to the persistent live budget:

```sql
-- 1. Confirm zero elevated role attributes and zero membership in owner/other roles
SELECT current_database(), current_user,
  r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls
FROM pg_roles r WHERE r.rolname = current_user;

SELECT r.rolname AS member_of
FROM pg_auth_members m
JOIN pg_roles r ON r.oid = m.roleid
JOIN pg_roles u ON u.oid = m.member
WHERE u.rolname = 'helpdesk_runo_budget_app';
-- Expected: 0 rows

-- 2. Confirm schema contains ONLY runo_api_budget & runo_api_reservations owned by helpdesk_runo_budget_owner
SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;

-- 3. Transactional negative & tamper-resistance tests (rolled back completely)
BEGIN;

SAVEPOINT sp_ddl1;
CREATE TABLE public.should_fail (id int);                              -- MUST fail (42501)
ROLLBACK TO SAVEPOINT sp_ddl1;

SAVEPOINT sp_ddl2;
TRUNCATE TABLE public.runo_api_reservations;                           -- MUST fail (42501)
ROLLBACK TO SAVEPOINT sp_ddl2;

SAVEPOINT sp_ddl3;
DROP SCHEMA public;                                                    -- MUST fail (42501)
ROLLBACK TO SAVEPOINT sp_ddl3;

SAVEPOINT sp_altkey;
INSERT INTO public.runo_api_budget (account_key) VALUES ('rogue-key'); -- MUST fail (23514 check_violation)
ROLLBACK TO SAVEPOINT sp_altkey;

-- Insert canonical row inside this rolled-back transaction (or skip if already seeded)
INSERT INTO public.runo_api_budget (account_key, cooldown_until)
VALUES ('dreamzcraft-runo-company', clock_timestamp() + interval '1 hour')
ON CONFLICT (account_key) DO NOTHING;

-- If already present, ensure active cooldown is set within this transaction for the test
SAVEPOINT sp_clear_cd;
UPDATE public.runo_api_budget SET cooldown_until = NULL
WHERE account_key = 'dreamzcraft-runo-company';                        -- MUST fail (42501)
ROLLBACK TO SAVEPOINT sp_clear_cd;

SAVEPOINT sp_shorten_cd;
UPDATE public.runo_api_budget SET cooldown_until = clock_timestamp()
WHERE account_key = 'dreamzcraft-runo-company';                        -- MUST fail (42501)
ROLLBACK TO SAVEPOINT sp_shorten_cd;

SAVEPOINT sp_backdate;
INSERT INTO public.runo_api_reservations (account_key, reserved_at)
VALUES ('dreamzcraft-runo-company', clock_timestamp() - interval '25 hours'); -- MUST fail (42501)
ROLLBACK TO SAVEPOINT sp_backdate;

SAVEPOINT sp_seq;
SELECT setval('public.runo_api_reservations_id_seq', 1);               -- MUST fail (42501)
ROLLBACK TO SAVEPOINT sp_seq;

INSERT INTO public.runo_api_reservations (account_key, reserved_at)
VALUES ('dreamzcraft-runo-company', clock_timestamp());

SAVEPOINT sp_del_recent;
DELETE FROM public.runo_api_reservations
WHERE account_key = 'dreamzcraft-runo-company';                        -- MUST fail (42501)
ROLLBACK TO SAVEPOINT sp_del_recent;

ROLLBACK;
```

> Note: Confirm `SELECT count(*) FROM public.runo_api_reservations;` is unchanged after `ROLLBACK`.

Also verify cross-database rejection over IPv4 (`127.0.0.1`) and IPv6 (`::1`) against `postgres`, `helpdesk_runo_phase2_test`, and all other connectable databases.

---

## 7. Secure Process-Scoped Configuration

Keep persistent `.env` defaults unchanged (`RUNO_ENABLED=false`, `RUNO_AUTO_SYNC=false`, `RUNO_DAILY_REQUEST_BUDGET=0`). Supply `RUNO_BUDGET_DATABASE_URL` process-scoped only inside a `try { ... } finally { ... }` block when explicitly approved in Phase 4B.3.

---

## 8. Rollback Plan

1. Unset `RUNO_BUDGET_DATABASE_URL`.
2. Restore `pg_hba.conf` from `pg_hba.conf.bak-runo-budget` and run `SELECT pg_reload_conf();`.
3. Only under explicit teardown approval (as `postgres` connected to `postgres`):

```sql
DROP DATABASE IF EXISTS helpdesk_runo_live_budget;
DROP ROLE IF EXISTS helpdesk_runo_budget_app;
DROP ROLE IF EXISTS helpdesk_runo_budget_owner;
```
