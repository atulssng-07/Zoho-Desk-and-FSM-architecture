# Runo Integration — Phase 4B Implementation Plan

**Status:** Implemented (fixture/mock verified; awaiting explicit approval for bounded live verification)
**Worktree:** `C:\projects\helpdesk-pro.worktrees\runo-integration-phase-2-safe-foundation-impleme`

## Design Principles

- Reuse existing Phase 4A abstractions (`RunoClient`, `SharedRunoBudget`, `validateCallPage`, `requireStableCallId`, `matchContact`, `mappedEmployee`, `runo_sync_state`, `runo_call_logs`, `runo_user_mappings`).
- Zero database schema or migration changes required (existing migration `0042` already provides `runo_api_budget`, `runo_api_reservations`, `source_fingerprint`, `contact_match_status`, and `lease_token`).
- Zero automatic scheduling or startup wiring in `server/src/server.ts`.
- Strictly read-only (`GET /user` and `GET /call/logs` only).

## Modules Added / Updated

1. `server/src/runo/transport.ts` — HTTPS-only, origin-pinned (`https://api.runo.in/v1/`), GET-only transport with `redirect: 'error'`, explicit 3xx rejection, JSON `Content-Type` validation, explicit timeout, explicit auth header adapter, and fail-closed `createLiveRunoClient` factory requiring an injected `Budget`, `accountKey`, non-zero `dailyBudget`, and `maxAttempts=1` default for controlled verification.
2. `server/src/runo/client.ts` — Added optional `maxAttempts` constructor parameter (default `3` for compatibility, clamped `[1, 3]`) and explicit 3xx redirect rejection.
3. `server/src/runo/manual-sync.ts` — `ControlledRunoSynchronizer` supporting bounded `maxPages` (1–10), bounded `maxRequests` (1–20), `dryRun` in-memory validation mode (zero DB reads/writes), transactional lease/checkpoint persistence, duplicate/conflict handling, and explicit `checkpointBlockedByInvalidRecords` reporting.
4. `server/tests/runo-live-transport.test.ts` — 18 mocked unit tests covering transport security, auth header validation, zero-budget/fail-closed checks, budget-before-fetch ordering, HTTP error classification, malformed JSON, and `ControlledRunoSynchronizer` dry-run safety.
5. `vitest.runo.config.ts` — Includes `server/tests/runo-live-transport.test.ts` alongside `server/tests/runo-unit.test.ts`.
