# Runo Integration — Phase 4B.3 Controlled Live Dry-Run Plan (Awaiting Approval)

**Status:** **READY — STOPPED AT PRE-EXECUTION APPROVAL GATE**
**Outbound live Runo API requests made:** **0**
**Persistent budget database:** `helpdesk_runo_live_budget` (Phase 4B.2 **COMPLETE** — 27/27 checks passed)

---

## 1. Exact Request Scope

- **Maximum outbound requests:** **2 GET requests total** (no retries, no additional pagination, no polling)
  1. `GET https://api.runo.in/v1/user`
  2. Wait `>= 10 seconds` from start of request 1, then:
     `GET https://api.runo.in/v1/call/logs?date=2026-12-25&pageNo=1&processName=all&isLatestOnly=false`
- **Proposed historical date:** `2026-12-25` (Friday, strictly in the past relative to `2026-12-26`; awaiting explicit approval)
- **Authentication:** `Auth-Key: <RUNO_API_KEY>` (from worktree `.env`, never printed)
- **Timeout / body limit:** `15s` per request; `5,000,000` streamed bytes max; `redirect: 'error'`; JSON `Content-Type` required
- **Failure behavior:** Stop immediately on any auth (`401`/`403`), plan (`402`), quota/rate-limit (`429`), network, or contract error; request 1 failure prevents request 2

---

## 2. Expected Persistent Budget Accounting Behavior

- **Only** `helpdesk_runo_live_budget` is written to (account key: `dreamzcraft-runo-company`):
  - `public.runo_api_budget`: **1 row** (`account_key = 'dreamzcraft-runo-company'`, `cooldown_until = NULL` unless HTTP `429` occurs).
  - `public.runo_api_reservations`: **2 rows** (1 inserted *before* each outbound attempt, with database-controlled `reserved_at`; kept for 24h rolling window).
- **Zero writes** to `runo_call_logs`, `runo_sync_state`, `helpdesk_runo_phase2_test`, or any production/dev application database.
- **Note:** `callId` stability and global uniqueness are **not** assumed; contract validation counts and import eligibility (`dryRun: true`, `persisted: false`) are reported separately with all PII/raw bodies redacted.

---

## 3. Exact Execution & Cleanup Command (DO NOT RUN Until Approved)

```powershell
$sec = Read-Host -Prompt "Enter password for helpdesk_runo_budget_app" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
try {
  $pw = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  $enc = [Uri]::EscapeDataString($pw)
  Remove-Item Env:TEST_DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:HELPDESK_TEST_DATABASE_URL -ErrorAction SilentlyContinue
  $env:RUNO_ENABLED = 'true'
  $env:RUNO_AUTO_SYNC = 'false'
  $env:RUNO_API_BASE = 'https://api.runo.in/v1'
  $env:RUNO_ACCOUNT_KEY = 'dreamzcraft-runo-company'
  $env:RUNO_BUDGET_DATABASE_URL = "postgres://helpdesk_runo_budget_app:$enc@127.0.0.1:5432/helpdesk_runo_live_budget"
  $env:RUNO_DAILY_REQUEST_BUDGET = '<CONFIRMED_SAFE_BUDGET>'
  $env:RUNO_VERIFY_DATE = '2026-12-25'
  $env:RUNO_LIVE_VERIFY_CONFIRM = 'TWO_GET_DRY_RUN'

  node --env-file=.env --import tsx server/scripts/verify-runo-live.ts
} finally {
  Remove-Item Env:RUNO_ENABLED, Env:RUNO_AUTO_SYNC, Env:RUNO_API_BASE, Env:RUNO_ACCOUNT_KEY, Env:RUNO_BUDGET_DATABASE_URL, Env:RUNO_DAILY_REQUEST_BUDGET, Env:RUNO_VERIFY_DATE, Env:RUNO_LIVE_VERIFY_CONFIRM -ErrorAction SilentlyContinue
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  Remove-Variable pw, enc, sec, bstr -ErrorAction SilentlyContinue
}
```

---

## 4. Outstanding Provider Contract Questions (To Verify After Approval)

1. Actual company Runo plan tier, license count, volume packs, reset timezone, and remaining daily quota today (required before replacing `<CONFIRMED_SAFE_BUDGET>`).
2. Permanence & global uniqueness of `callId` across retries and historical re-fetches.
3. Exact timezone defining the `date=YYYY-MM-DD` query boundary and plan historical retention window.
4. Deterministic page ordering when new calls arrive during pagination.
