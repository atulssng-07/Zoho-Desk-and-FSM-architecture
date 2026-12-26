# Runo Integration — Phase 4B Readiness Checklist

**Status:** **Phase 4B.2 COMPLETE — Phase 4B.3 Controlled 2-GET Live Dry Run Ready (Awaiting Explicit Approval)**

| # | Area | Status | Evidence / Detail |
|---|---|---|---|
| 1 | **Official auth contract** | **VERIFIED** | `Auth-Key: <RUNO_API_KEY>` (no prefix), verified verbatim from `https://docs.runo.in/openapi.yaml` v1.10.0 (`securitySchemes["Auth-Key"]`, lines 59–60 & 3840–3847). Covers both `GET /user` and `GET /call/logs`. |
| 2 | **Base URL contract** | **VERIFIED** | Canonical `RUNO_API_BASE=https://api.runo.in/v1` (`server/src/config.ts:67,164`, `.env.example:62`). Local `.env` has `RUNO_BASE_URL` (ignored; default is safe). |
| 3 | **Stable account key** | **PROPOSED** | `RUNO_ACCOUNT_KEY=dreamzcraft-runo-company` (internal PK for `runo_api_budget`). |
| 4 | **Burst limit** | **VERIFIED** | `10` req / `10s` per company (OpenAPI lines 10–17). Enforced by `SharedRunoBudget`. |
| 5 | **Daily quota & remaining allowance** | **BLOCKER** | Formula verified from OpenAPI lines 17–28; company's actual plan tier, license count, volume packs, reset timezone, and consumed quota today are unknown. |
| 6 | **Historical date** | **PROPOSED** | `2026-12-24` (past dates only per OpenAPI `/call/logs` lines 548–595; awaiting explicit approval). |
| 7 | **Budget storage (no prod or test DB)** | **VERIFIED (COMPLETE)** | `helpdesk_runo_live_budget` passed **27/27** security, trigger, semantic FK (`runo_api_reservations_account_key_fkey`), rollback (`0` rows), and IPv4/IPv6 (`10/10` rejected) checks. |
| 8 | **Prepared verifier script** | **READY (UNEXECUTED)** | `server/scripts/verify-runo-live.ts` (uses `createLiveRunoClient`, `Auth-Key`, `SharedRunoBudget`, `maxAttempts: 1`, `>= 10s` spacing, `5 MB` streamed byte cap, `dryRun: true`). |
| 9 | **Full regression & migration** | **PASS** | `task-290`: **41/41 files, 366/366 passed, 0 failed, 0 skipped** (`1120.61s`, exit `0`); `43` migrations, `5` Runo tables, `0` grants. |
| 10 | **Persistent defaults** | **SAFE** | `RUNO_ENABLED=false`, `RUNO_AUTO_SYNC=false`, `RUNO_DAILY_REQUEST_BUDGET=0`. |
