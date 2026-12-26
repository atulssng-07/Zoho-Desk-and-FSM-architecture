# Phase 6A Live Verification Evidence & Phase 6B Safe Persistent Integration Report

## 1. Phase 6A Controlled Live Verification — COMPLETED

The administrator executed the controlled, read-only two-GET Runo API dry run against `https://api.runo.in/v1` using the dedicated persistent budget database (`helpdesk_runo_live_budget`) and the verified `Auth-Key` header.

### Actual Verified Terminal Output
```json
{"step":"GET /user","ok":true,"userCount":5}
{"step":"GET /call/logs","ok":true,"date":"2026-12-25","pages":1,"requestsUsed":1,"duplicates":0,"rejected":0,"rejectionReasons":{},"stoppedAtPageLimit":false,"completedDate":true,"persisted":false}
```

### Confirmed Facts (No Unverified Values Invented)
- **Total live Runo API requests executed:** `2` (`1 × GET /v1/user` + `1 × GET /v1/call/logs`).
- **Authentication:** `Auth-Key` header succeeded live against both endpoints.
- **Returned Runo users:** `5`.
- **Call-log dry run (`2026-12-25`, `pageNo=1`, `processName=all`, `isLatestOnly=false`):** `pages: 1`, `requestsUsed: 1`, `duplicates: 0`, `rejected: 0`, `rejectionReasons: {}`, `stoppedAtPageLimit: false`, `completedDate: true`.
- **Total call record count:** **Not recorded** in the dry-run summary output (intentionally not invented).
- **Persistence:** `persisted: false` — zero business records imported, updated, or deleted.
- **Configuration safety:** `RUNO_ENABLED=false` and `RUNO_AUTO_SYNC=false` remain persistent defaults in `.env`.

> To inspect persistent budget reservations without modifying anything, run a read-only query as `helpdesk_runo_budget_app` against `helpdesk_runo_live_budget`:
> ```sql
> SELECT account_key, cooldown_until FROM public.runo_api_budget;
> SELECT count(*) AS reservations_last_24h FROM public.runo_api_reservations
> WHERE reserved_at > clock_timestamp() - interval '24 hours';
> ```

---

## 2. Phase 6B Prerequisites & Remaining Blockers

Persistent live call-log import remains **DISABLED** until all of the following are confirmed:

1. **Intended Business Database Target (`DATABASE_URL`):**
   - Current worktree `.env` sets only `TEST_DATABASE_URL` (`helpdesk_runo_phase2_test`); `DATABASE_URL` is `MISSING`.
   - `helpdesk_runo_live_budget` must **never** be used as the business database.
   - Confirm the intended business database host/name before running any persistent import.

2. **Timestamped Backup & Integrity Verification (Required Before Import):**
   ```powershell
   $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
   $backup = "helpdesk-pre-runo-import-$stamp.dump"
   pg_dump -Fc --no-owner --no-acl -d "<INTENDED_BUSINESS_DB>" -f $backup
   pg_restore --list $backup | Select-Object -First 20
   ```
   Recovery procedure: restore to a clean database via `pg_restore --no-owner --no-acl -d "<RECOVERY_DB>" $backup` and verify row counts before switching application traffic.

3. **Provider `callId` Identity & Stability:**
   - Phase 6A confirmed `duplicates: 0` within a single day/page (`2026-12-25`).
   - One single-day sample does **not** establish global uniqueness or immutability across re-fetches or multiple days.
   - Existing schema safeguards (`runo_call_logs.external_call_id` unique constraint + `source_fingerprint` + transactional upsert) preserve existing employee mappings, customer links, notes, follow-ups, and linked Work Orders.

4. **Minimum Additional Live API Requests Required (When Approved):**
   - `1 × GET /v1/user` — cache the 5 Runo users locally in the admin-reviewed Runo user directory (zero auto-created HelpDesk logins, zero automatic permission grants, zero overwriting of existing mappings).
   - `1 × GET /v1/call/logs?date=2026-12-25&pageNo=1&processName=all&isLatestOnly=false` — repeat the completed date once to confirm `callId` stability across re-fetches before enabling broader historical sync.
   - **Total minimum additional requests:** **`2`** (strictly admin-triggered, zero polling, zero automatic retries).

---

## 3. Application Integration Status (Verified Local PostgreSQL Only)

- All Call Management pages (`Dashboard`, `My Workspace`, `Call Logs`, `Missed Calls`, `Follow-ups`, `Customer Matching`, `User Mapping`, `Integration Status`) and `/home` (`UnifiedOpsPanel`) read strictly from local PostgreSQL with **zero Runo API calls** on login, navigation, dashboard refresh, search, or filtering.
- Atomic Call-to-Work-Order creation (`POST /api/tickets` with `runoCallId` + `FOR UPDATE` row lock) is implemented and verified (`server/tests/runo-db.test.ts`: **7/7 passed**).
- Independent `Attendance` and `Live Map` permissions are implemented and verified.
- Admin Settings visibility is fixed (`canSeeSettingsLink` in `Shell.tsx`).
- Offline verification suite: **4/4 unit files, 69/69 tests passed** (`npm run typecheck` PASS, `npm run build` PASS, `git diff --check` PASS).
- Live two-employee isolation verified for Work Orders (`ISO-WO-A` / `ISO-WO-B` → `404`), Runo Calls (`6` scoped / `0` leaked), and Projects (`POST /api/projects/sync` → `403`).
- Automated browser screenshots remain pending manual verification at `http://127.0.0.1:4177` (Playwright not installed in workspace; Chrome `DevToolsActivePort` unavailable).
